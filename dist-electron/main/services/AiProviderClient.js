"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MODEL_CATALOGUE_TIMEOUT_MS = exports.AI_CONNECTION_PROBE_MAX_TOKENS = exports.AI_CONNECTION_TIMEOUT_MS = exports.AiProviderError = void 0;
exports.chatCompletion = chatCompletion;
exports.testAiConnection = testAiConnection;
exports.listProviderModels = listProviderModels;
const aiProviders_1 = require("../../shared/aiProviders");
class AiProviderError extends Error {
    status;
    provider;
    constructor(message, status, provider) {
        super(message);
        this.status = status;
        this.provider = provider;
        this.name = 'AiProviderError';
    }
}
exports.AiProviderError = AiProviderError;
function shorten(raw, max = 300) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max)}…` : text;
}
/** Best-effort extraction of a provider error message from an OpenAI/Gemini error body. */
function providerErrorMessage(body) {
    try {
        const parsed = JSON.parse(body);
        return (parsed?.error?.message ||
            parsed?.error?.type ||
            parsed?.message ||
            parsed?.detail ||
            shorten(body));
    }
    catch {
        return shorten(body);
    }
}
/** Read a fetch body as text, tolerating test doubles that only expose `.json()`. */
async function readBody(resp) {
    const anyResp = resp;
    if (typeof anyResp.text === 'function')
        return anyResp.text();
    if (typeof anyResp.json === 'function')
        return JSON.stringify(await anyResp.json());
    return '';
}
/** Consume SSE frames with a reset-on-every-byte idle watchdog for all streamed providers. */
async function forEachSseData(resp, onData, watchdog = {}) {
    const reader = resp.body?.getReader();
    const dispatchFrame = (frame) => {
        const data = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n');
        if (!data)
            return true;
        return onData(data) !== false;
    };
    if (!reader) {
        const body = await readBody(resp);
        if (!body)
            return;
        // Streaming-capable providers should return SSE, but tolerate gateways/test doubles that
        // reply with one regular JSON completion despite the `stream: true` request.
        const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (normalized.includes('data:')) {
            for (const frame of normalized.split('\n\n'))
                if (!dispatchFrame(frame))
                    break;
        }
        else {
            onData(body);
        }
        return;
    }
    const decoder = new TextDecoder();
    const idleTimeoutMs = Math.max(1, watchdog.idleTimeoutMs ?? 30_000);
    let buffer = '';
    let keepReading = true;
    const readWithIdleWatchdog = () => new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled)
                return;
            settled = true;
            try {
                watchdog.onIdleTimeout?.();
            }
            catch { /* cancellation is best effort */ }
            const error = new Error(`AI stream received no bytes for ${idleTimeoutMs} ms.`);
            error.name = 'TimeoutError';
            error.code = 'AI_STREAM_IDLE_TIMEOUT';
            reject(error);
        }, idleTimeoutMs);
        reader.read().then((result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        }, (error) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        });
    });
    try {
        while (keepReading) {
            const { value, done } = await readWithIdleWatchdog();
            buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
            const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const frames = normalized.split('\n\n');
            buffer = frames.pop() || '';
            for (const frame of frames) {
                if (!dispatchFrame(frame)) {
                    keepReading = false;
                    break;
                }
            }
            if (done) {
                if (buffer.trim())
                    dispatchFrame(buffer);
                break;
            }
        }
    }
    finally {
        try {
            reader.releaseLock();
        }
        catch { /* stream already released */ }
    }
}
function authHeaders(apiKey) {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey)
        headers.Authorization = `Bearer ${apiKey}`;
    return headers;
}
/**
 * Send one chat completion to the configured provider.
 * Throws `AiProviderError` with a human-readable message on non-2xx responses.
 */
async function chatCompletion(request) {
    const { settings, apiKey, system, user, temperature = 0.1, maxTokens, json = false } = request;
    const endpoint = (0, aiProviders_1.resolveAiEndpoint)(settings);
    const startedAt = Date.now();
    if (!endpoint.networkProvider) {
        throw new AiProviderError('The Deterministic Offline Engine is selected — pick Gemini, an OpenAI-compatible provider, or Ollama to call a model.');
    }
    if ((0, aiProviders_1.aiProviderNeedsApiKey)(endpoint.provider) && !apiKey) {
        throw new AiProviderError(`${aiProviders_1.AI_PROVIDER_LABELS[endpoint.provider]} needs an API key — store one under Settings → AI Provider.`);
    }
    if (endpoint.provider === 'gemini') {
        const streaming = typeof request.onTokenChunk === 'function';
        const baseUrl = (0, aiProviders_1.geminiGenerateUrl)(endpoint.model);
        const url = streaming
            ? `${baseUrl.replace(/:generateContent$/, ':streamGenerateContent')}?alt=sse&key=${encodeURIComponent(apiKey || '')}`
            : `${baseUrl}?key=${encodeURIComponent(apiKey || '')}`;
        const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(streaming ? { Accept: 'text/event-stream' } : {}) },
            signal: request.signal,
            body: JSON.stringify({
                ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
                contents: [{ role: 'user', parts: [{ text: user }] }],
                generationConfig: {
                    temperature,
                    ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
                    ...(json ? { responseMimeType: 'application/json' } : {}),
                },
            }),
        });
        if (!resp.ok) {
            const body = await readBody(resp);
            throw new AiProviderError(`Gemini HTTP ${resp.status}: ${providerErrorMessage(body)}`, resp.status, endpoint.provider);
        }
        let text = '';
        let finishReason;
        if (streaming) {
            await forEachSseData(resp, (frame) => {
                if (frame.trim() === '[DONE]')
                    return false;
                let data;
                try {
                    data = JSON.parse(frame);
                }
                catch {
                    return;
                }
                const chunk = (data?.candidates?.[0]?.content?.parts ?? [])
                    .map((part) => part?.text)
                    .filter(Boolean)
                    .join('');
                if (chunk) {
                    text += chunk;
                    request.onTokenChunk?.(chunk);
                }
                if (typeof data?.candidates?.[0]?.finishReason === 'string')
                    finishReason = data.candidates[0].finishReason;
            }, { idleTimeoutMs: request.streamIdleTimeoutMs, onIdleTimeout: request.onStreamIdleTimeout });
        }
        else {
            const body = await readBody(resp);
            let data = null;
            try {
                data = JSON.parse(body);
            }
            catch {
                throw new AiProviderError('Gemini returned a response that is not JSON.', resp.status, endpoint.provider);
            }
            text = (data?.candidates?.[0]?.content?.parts ?? [])
                .map((part) => part?.text)
                .filter(Boolean)
                .join('');
            finishReason = typeof data?.candidates?.[0]?.finishReason === 'string' ? data.candidates[0].finishReason : undefined;
        }
        if (!text.trim())
            throw new AiProviderError('Gemini returned an empty response.', resp.status, endpoint.provider);
        return {
            text: text.trim(),
            provider: endpoint.provider,
            model: endpoint.model,
            baseUrl: endpoint.baseUrl,
            status: resp.status,
            latencyMs: Date.now() - startedAt,
            ...(finishReason ? { finishReason } : {}),
        };
    }
    // OpenAI dialect: OpenRouter, Groq, NVIDIA NIM, Mistral, GitHub Models, custom gateways, Ollama.
    const url = (0, aiProviders_1.chatCompletionsUrl)(endpoint.baseUrl);
    const messages = [];
    if (system)
        messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: user });
    const streaming = typeof request.onTokenChunk === 'function';
    const resp = await fetch(url, {
        method: 'POST',
        headers: { ...authHeaders(apiKey), ...(streaming ? { Accept: 'text/event-stream' } : {}) },
        signal: request.signal,
        body: JSON.stringify({
            model: endpoint.model,
            temperature,
            messages,
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
            ...(json ? { response_format: { type: 'json_object' } } : {}),
            ...(streaming ? { stream: true, stream_options: { include_usage: true } } : {}),
        }),
    });
    if (!resp.ok) {
        const body = await readBody(resp);
        const label = endpoint.provider === 'ollama' ? 'Ollama' : `AI gateway (${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)})`;
        throw new AiProviderError(`${label} HTTP ${resp.status}: ${providerErrorMessage(body)}`, resp.status, endpoint.provider);
    }
    if (streaming && /application\/json/i.test(resp.headers?.get?.('content-type') || '')) {
        const body = await readBody(resp);
        let data;
        try {
            data = JSON.parse(body);
        }
        catch {
            throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} returned invalid JSON for a non-SSE streaming request.`, resp.status, endpoint.provider);
        }
        const inBandError = data?.error?.message || data?.error?.type || data?.message;
        if (inBandError && !data?.choices?.length) {
            throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} returned HTTP ${resp.status} with an error body: ${shorten(String(inBandError), 400)}`, resp.status, endpoint.provider);
        }
        const choice = data?.choices?.[0];
        const message = choice?.message ?? {};
        const text = String(message?.content || message?.reasoning || message?.reasoning_content || choice?.text || '').trim();
        if (!text)
            throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} returned an empty non-SSE completion.`, resp.status, endpoint.provider);
        request.onTokenChunk?.(text);
        const resolvedModel = typeof data?.model === 'string' && data.model ? data.model : endpoint.model;
        const completionTokens = Number(data?.usage?.completion_tokens);
        return {
            text,
            provider: endpoint.provider,
            model: resolvedModel,
            resolvedModel,
            baseUrl: (0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl),
            status: resp.status,
            latencyMs: Date.now() - startedAt,
            ...(Number.isFinite(completionTokens) ? { completionTokens } : {}),
            ...(typeof choice?.finish_reason === 'string' ? { finishReason: choice.finish_reason } : {}),
        };
    }
    if (streaming) {
        let text = '';
        let resolvedModel = endpoint.model;
        let finishReason;
        let completionTokens;
        await forEachSseData(resp, (frame) => {
            if (frame.trim() === '[DONE]')
                return false;
            let data;
            try {
                data = JSON.parse(frame);
            }
            catch {
                return;
            }
            const inBandError = data?.error?.message || data?.error?.type;
            if (inBandError) {
                throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} returned an error in its SSE stream: ${shorten(String(inBandError), 400)}`, Number(data?.error?.status) || undefined, endpoint.provider);
            }
            if (typeof data?.model === 'string' && data.model)
                resolvedModel = data.model;
            const choice = data?.choices?.[0];
            const delta = choice?.delta ?? {};
            const content = delta?.content;
            const chunk = typeof content === 'string'
                ? content
                : Array.isArray(content)
                    ? content.map((part) => typeof part?.text === 'string' ? part.text : '').join('')
                    : String(delta?.reasoning || delta?.reasoning_content || choice?.text || '');
            if (chunk) {
                text += chunk;
                request.onTokenChunk?.(chunk);
            }
            if (typeof choice?.finish_reason === 'string')
                finishReason = choice.finish_reason;
            const usage = Number(data?.usage?.completion_tokens);
            if (Number.isFinite(usage) && usage >= 0)
                completionTokens = usage;
        }, { idleTimeoutMs: request.streamIdleTimeoutMs, onIdleTimeout: request.onStreamIdleTimeout });
        if (!text.trim()) {
            throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} answered HTTP ${resp.status} for ${resolvedModel} but the SSE stream contained no text.`, resp.status, endpoint.provider);
        }
        return {
            text: text.trim(),
            provider: endpoint.provider,
            model: resolvedModel,
            resolvedModel,
            baseUrl: (0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl),
            status: resp.status,
            latencyMs: Date.now() - startedAt,
            ...(completionTokens !== undefined ? { completionTokens } : {}),
            ...(finishReason ? { finishReason } : {}),
        };
    }
    const body = await readBody(resp);
    let data = null;
    try {
        data = JSON.parse(body);
    }
    catch {
        throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} did not return JSON — is the Base URL pointing at an OpenAI-compatible /v1 endpoint?`, resp.status, endpoint.provider);
    }
    // OpenRouter (and several OpenAI-compatible gateways) can answer HTTP 200 while failing
    // upstream — the real reason only exists inside the body. Surface it verbatim.
    const inBandError = data?.error?.message || data?.error?.type || data?.message;
    if (inBandError && !data?.choices?.length) {
        throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} returned HTTP ${resp.status} with an error body: ${shorten(String(inBandError), 400)}`, resp.status, endpoint.provider);
    }
    const choice = data?.choices?.[0];
    const message = choice?.message ?? {};
    // Reasoning models routed through OpenRouter may put the whole completion in `reasoning`
    // (or `reasoning_content`) and leave `content` empty — accept every variant.
    const text = String(message?.content || message?.reasoning || message?.reasoning_content || choice?.text || '').trim();
    const resolvedModel = typeof data?.model === 'string' && data.model ? data.model : endpoint.model;
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined;
    if (!text) {
        const detail = finishReason === 'length'
            ? 'the provider stopped at the token limit before emitting any text (reasoning models need a larger budget)'
            : 'the response contained no content, reasoning or text field';
        throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} answered HTTP ${resp.status} for ${resolvedModel} but ${detail}.`, resp.status, endpoint.provider);
    }
    return {
        text,
        provider: endpoint.provider,
        model: resolvedModel,
        resolvedModel,
        baseUrl: (0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl),
        status: resp.status,
        latencyMs: Date.now() - startedAt,
        ...(finishReason ? { finishReason } : {}),
    };
}
exports.AI_CONNECTION_TIMEOUT_MS = 20_000;
/**
 * Connection probe used by Settings → "Test Connection".
 *
 * The budget is 128 tokens (not 1): OpenRouter's router — and any reasoning model it picks —
 * spends tokens on internal thinking first, so a 1-token budget returns HTTP 200 with an
 * empty completion. Never throws: always resolves to an `AiConnectionTest` verdict.
 */
exports.AI_CONNECTION_PROBE_MAX_TOKENS = 128;
async function testAiConnection(settings, apiKey, timeoutMs = exports.AI_CONNECTION_TIMEOUT_MS) {
    const endpoint = (0, aiProviders_1.resolveAiEndpoint)(settings);
    const testedAt = new Date().toISOString();
    if (!endpoint.networkProvider) {
        return {
            ok: false,
            message: 'No remote provider selected — the Deterministic Offline Engine is active (no API key required, no network calls).',
            latencyMs: 0,
            provider: endpoint.provider,
            model: endpoint.model,
            baseUrl: '',
            testedAt,
        };
    }
    if ((0, aiProviders_1.aiProviderNeedsApiKey)(endpoint.provider) && !apiKey) {
        return {
            ok: false,
            message: `${aiProviders_1.AI_PROVIDER_LABELS[endpoint.provider]} needs an API key — paste one above and press “Store Credential” first.`,
            latencyMs: 0,
            provider: endpoint.provider,
            model: endpoint.model,
            baseUrl: endpoint.baseUrl,
            testedAt,
        };
    }
    const startedAt = Date.now();
    try {
        const result = await chatCompletion({
            settings,
            apiKey,
            user: 'ping',
            maxTokens: exports.AI_CONNECTION_PROBE_MAX_TOKENS,
            temperature: 0,
            signal: AbortSignal.timeout(timeoutMs),
        });
        const latencyMs = Date.now() - startedAt;
        // Prefer the model the gateway reports (OpenRouter rewrites `openrouter/free` to the
        // upstream model that actually answered, e.g. `meta-llama/llama-3.3-70b-instruct`).
        const answeredBy = result.resolvedModel || result.model || endpoint.model;
        const routed = answeredBy !== endpoint.model ? ` (requested ${endpoint.model})` : '';
        return {
            ok: true,
            message: `Connected to ${(0, aiProviders_1.normalizeBaseUrl)(result.baseUrl)} · answered by ${answeredBy}${routed} in ${latencyMs} ms (HTTP ${result.status}).`,
            latencyMs,
            provider: endpoint.provider,
            model: endpoint.model,
            resolvedModel: answeredBy,
            baseUrl: (0, aiProviders_1.normalizeBaseUrl)(result.baseUrl),
            status: result.status,
            testedAt,
        };
    }
    catch (err) {
        const latencyMs = Date.now() - startedAt;
        const status = err instanceof AiProviderError ? err.status : undefined;
        const raw = err?.message || String(err);
        let message = raw;
        if (status === 401 || /HTTP 401/.test(raw)) {
            message = `API key rejected (HTTP 401) by ${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl) || aiProviders_1.AI_PROVIDER_LABELS[endpoint.provider]} — check the key and its provider scope.`;
        }
        else if (status === 403 || /HTTP 403/.test(raw)) {
            message = `Access denied (HTTP 403) — the key is valid but this model/endpoint is not allowed.`;
        }
        else if (status === 404 || /HTTP 404/.test(raw)) {
            message = `Endpoint not found (HTTP 404) — check the Base URL (it must end at the API root, e.g. https://openrouter.ai/api/v1).`;
        }
        else if (status === 429 || /HTTP 429/.test(raw)) {
            message = `Rate limited (HTTP 429) — the connection works, retry in a moment or check your quota.`;
        }
        else if (/abort|timeout|aborted/i.test(raw)) {
            message = `No response within ${Math.round(timeoutMs / 1000)} s — is ${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl) || 'the provider'} reachable from this machine?`;
        }
        else if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|CERT/i.test(raw)) {
            message = `Could not reach ${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} — ${shorten(raw, 180)}`;
        }
        return {
            ok: false,
            message,
            latencyMs,
            provider: endpoint.provider,
            model: endpoint.model,
            baseUrl: (0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl),
            ...(status ? { status } : {}),
            testedAt,
        };
    }
}
/* ── live model discovery ─────────────────────────────────────────────────── */
exports.MODEL_CATALOGUE_TIMEOUT_MS = 12_000;
const isFreeModel = (id) => /:free$/i.test(id);
/**
 * Fetch the live model catalogue for a provider.
 *
 * - `openai-compatible`: `GET ${base}/models` (OpenRouter serves this publicly; a stored key is
 *   sent when available). OpenRouter `:free` variants are sorted to the top.
 * - `gemini`: `GET /v1beta/models?key=…`, keeping only models that support `generateContent`;
 *   the curated list (incl. `gemini-3.1-pro-preview`) is used when no key is stored yet.
 * - `ollama`: `GET <origin>/api/tags` → `models[].name`.
 *
 * Never throws — the UI always receives a catalogue plus an optional warning so the manual
 * model entry stays usable when discovery fails.
 */
async function listProviderModels(providerOrSettings, baseUrlOverride, apiKey, timeoutMs = exports.MODEL_CATALOGUE_TIMEOUT_MS) {
    const settings = typeof providerOrSettings === 'string' || providerOrSettings == null
        ? {
            provider: (0, aiProviders_1.canonicalAiProvider)(typeof providerOrSettings === 'string' ? providerOrSettings : undefined),
            model: '',
            baseUrl: baseUrlOverride || '',
            endpoint: baseUrlOverride || '',
            apiKeyConfigured: false,
            analysisEnabled: true,
            healingEnabled: true,
        }
        : { ...providerOrSettings, ...(baseUrlOverride ? { baseUrl: baseUrlOverride, endpoint: baseUrlOverride } : {}) };
    const endpoint = (0, aiProviders_1.resolveAiEndpoint)(settings);
    const fetchedAt = new Date().toISOString();
    const base = {
        provider: endpoint.provider,
        baseUrl: (0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl),
        fetchedAt,
    };
    const curated = (warning) => {
        if (endpoint.provider === 'gemini') {
            return {
                ...base,
                models: aiProviders_1.CURATED_GEMINI_MODELS.map((id) => ({ id, label: id })),
                fallback: true,
                warning,
                source: 'curated',
            };
        }
        if (endpoint.provider === 'openai-compatible') {
            return {
                ...base,
                models: aiProviders_1.CURATED_COMPATIBLE_MODELS.map((id) => ({ id, label: id, free: isFreeModel(id) })),
                fallback: true,
                warning,
                source: 'curated',
            };
        }
        return { ...base, models: [], warning, source: 'unavailable' };
    };
    if (!endpoint.networkProvider) {
        return { ...base, models: [], warning: 'The Deterministic Offline Engine has no model catalogue.', source: 'unavailable' };
    }
    try {
        if (endpoint.provider === 'ollama') {
            const resp = await fetch((0, aiProviders_1.ollamaTagsUrl)(endpoint.baseUrl), { signal: AbortSignal.timeout(timeoutMs) });
            const body = await readBody(resp);
            if (!resp.ok)
                return curated(`Ollama /api/tags returned HTTP ${resp.status}: ${providerErrorMessage(body)}`);
            const data = JSON.parse(body);
            const models = (data?.models || [])
                .map((m) => String(m?.name || m?.model || '').trim())
                .filter(Boolean)
                .map((id) => ({ id, label: id }));
            if (!models.length)
                return curated('Ollama is reachable but has no models pulled yet (`ollama pull <model>`).');
            return { ...base, models, source: 'live' };
        }
        if (endpoint.provider === 'gemini') {
            if (!apiKey) {
                return curated('No Gemini API key stored yet — showing the curated Gemini catalogue.');
            }
            const resp = await fetch((0, aiProviders_1.geminiModelsUrl)(apiKey), { signal: AbortSignal.timeout(timeoutMs) });
            const body = await readBody(resp);
            if (!resp.ok) {
                return curated(`Gemini model catalogue returned HTTP ${resp.status}: ${providerErrorMessage(body)}`);
            }
            const data = JSON.parse(body);
            const models = (data?.models || [])
                .filter((m) => !m?.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
                .map((m) => String(m?.name || '').replace(/^models\//, ''))
                .filter(Boolean)
                .map((id) => ({ id, label: id }));
            if (!models.length)
                return curated('Gemini returned an empty model catalogue.');
            return { ...base, models, source: 'live' };
        }
        // OpenAI-compatible gateways (OpenRouter / Groq / NVIDIA NIM / Mistral / GitHub Models / custom).
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey)
            headers.Authorization = `Bearer ${apiKey}`;
        const resp = await fetch((0, aiProviders_1.modelsUrl)(endpoint.baseUrl), { headers, signal: AbortSignal.timeout(timeoutMs) });
        const body = await readBody(resp);
        if (!resp.ok) {
            return curated(`Model catalogue returned HTTP ${resp.status}: ${providerErrorMessage(body)}`);
        }
        let data = null;
        try {
            data = JSON.parse(body);
        }
        catch {
            return curated('The gateway did not return JSON for /models — check the Base URL.');
        }
        const inBandError = data?.error?.message;
        if (inBandError)
            return curated(`Gateway error: ${shorten(String(inBandError), 240)}`);
        const raw = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
        const models = raw
            .map((m) => {
            const id = String(typeof m === 'string' ? m : m?.id || m?.name || '').trim();
            if (!id)
                return null;
            const option = { id, label: id, free: isFreeModel(id) };
            const context = Number(m?.context_length ?? m?.context_window ?? m?.top_provider?.context_length);
            if (Number.isFinite(context) && context > 0)
                option.contextLength = context;
            return option;
        })
            .filter((m) => Boolean(m));
        if (!models.length)
            return curated('The gateway returned an empty model list.');
        // OpenRouter (and any gateway that exposes `:free` variants): free models first so
        // `openrouter/free` / `…:free` are one click away, then alphabetical.
        const hasFreeVariants = models.some((model) => model.free);
        const isOpenRouter = /openrouter\.ai/i.test(endpoint.baseUrl);
        if (isOpenRouter || hasFreeVariants) {
            models.sort((a, b) => {
                if (Boolean(a.free) !== Boolean(b.free))
                    return a.free ? -1 : 1;
                return a.id.localeCompare(b.id);
            });
        }
        else {
            models.sort((a, b) => a.id.localeCompare(b.id));
        }
        return { ...base, models, source: 'live' };
    }
    catch (err) {
        const raw = err?.message || String(err);
        const reason = /abort|timeout/i.test(raw)
            ? `No response within ${Math.round(timeoutMs / 1000)} s from ${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl) || endpoint.provider}.`
            : `Could not reach ${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl) || endpoint.provider} — ${shorten(raw, 200)}`;
        return curated(reason);
    }
}
