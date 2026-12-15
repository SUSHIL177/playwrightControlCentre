"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AI_CONNECTION_TIMEOUT_MS = exports.AiProviderError = void 0;
exports.chatCompletion = chatCompletion;
exports.testAiConnection = testAiConnection;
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
        const url = `${(0, aiProviders_1.geminiGenerateUrl)(endpoint.model)}?key=${encodeURIComponent(apiKey || '')}`;
        const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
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
        const body = await readBody(resp);
        if (!resp.ok) {
            throw new AiProviderError(`Gemini HTTP ${resp.status}: ${providerErrorMessage(body)}`, resp.status, endpoint.provider);
        }
        let data = null;
        try {
            data = JSON.parse(body);
        }
        catch {
            throw new AiProviderError('Gemini returned a response that is not JSON.', resp.status, endpoint.provider);
        }
        const text = (data?.candidates?.[0]?.content?.parts ?? [])
            .map((part) => part?.text)
            .filter(Boolean)
            .join('');
        if (!text)
            throw new AiProviderError('Gemini returned an empty response.', resp.status, endpoint.provider);
        return {
            text,
            provider: endpoint.provider,
            model: endpoint.model,
            baseUrl: endpoint.baseUrl,
            status: resp.status,
            latencyMs: Date.now() - startedAt,
        };
    }
    // OpenAI dialect: OpenRouter, Groq, NVIDIA NIM, Mistral, GitHub Models, custom gateways, Ollama.
    const url = (0, aiProviders_1.chatCompletionsUrl)(endpoint.baseUrl);
    const messages = [];
    if (system)
        messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: user });
    const resp = await fetch(url, {
        method: 'POST',
        headers: authHeaders(apiKey),
        signal: request.signal,
        body: JSON.stringify({
            model: endpoint.model,
            temperature,
            messages,
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
            ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
    });
    const body = await readBody(resp);
    if (!resp.ok) {
        const label = endpoint.provider === 'ollama' ? 'Ollama' : `AI gateway (${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)})`;
        throw new AiProviderError(`${label} HTTP ${resp.status}: ${providerErrorMessage(body)}`, resp.status, endpoint.provider);
    }
    let data = null;
    try {
        data = JSON.parse(body);
    }
    catch {
        throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} did not return JSON — is the Base URL pointing at an OpenAI-compatible /v1 endpoint?`, resp.status, endpoint.provider);
    }
    const text = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? '';
    if (!text) {
        throw new AiProviderError(`${(0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl)} responded but returned no message content.`, resp.status, endpoint.provider);
    }
    return {
        text,
        provider: endpoint.provider,
        model: endpoint.model,
        baseUrl: (0, aiProviders_1.normalizeBaseUrl)(endpoint.baseUrl),
        status: resp.status,
        latencyMs: Date.now() - startedAt,
    };
}
exports.AI_CONNECTION_TIMEOUT_MS = 20_000;
/**
 * Minimal 1-token round-trip used by the Settings → "Test Connection" button.
 * Never throws: always resolves to a `{ ok, message, latencyMs }` verdict.
 */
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
            maxTokens: 1,
            temperature: 0,
            signal: AbortSignal.timeout(timeoutMs),
        });
        const latencyMs = Date.now() - startedAt;
        return {
            ok: true,
            message: `Connected to ${(0, aiProviders_1.normalizeBaseUrl)(result.baseUrl)} · ${result.model} responded in ${latencyMs} ms (HTTP ${result.status}).`,
            latencyMs,
            provider: endpoint.provider,
            model: endpoint.model,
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
