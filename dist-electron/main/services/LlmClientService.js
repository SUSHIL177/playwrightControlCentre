"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LlmClientService = void 0;
const aiProviders_1 = require("../../shared/aiProviders");
const AiProviderClient_1 = require("./AiProviderClient");
const INHERIT_VALUES = new Set(['', 'inherit', 'default', 'global', 'auto']);
function createAttemptSignal(parent, timeoutMs) {
    const controller = new AbortController();
    let expired = false;
    const abortFromParent = () => controller.abort(parent?.reason);
    if (parent?.aborted)
        abortFromParent();
    else
        parent?.addEventListener('abort', abortFromParent, { once: true });
    const timer = setTimeout(() => {
        expired = true;
        controller.abort(new Error(`AI request timed out after ${timeoutMs} ms.`));
    }, timeoutMs);
    return {
        signal: controller.signal,
        timedOut: () => expired,
        cleanup: () => {
            clearTimeout(timer);
            parent?.removeEventListener('abort', abortFromParent);
        },
    };
}
function isRetryableStatus(status) {
    return status === 429 || status === 502 || status === 503;
}
function isAbortError(error) {
    return error?.name === 'AbortError' || error?.name === 'TimeoutError';
}
function isInherit(value) {
    return INHERIT_VALUES.has(String(value ?? '').trim().toLowerCase());
}
class LlmClientService {
    settingsService;
    constructor(settingsService) {
        this.settingsService = settingsService;
    }
    /** Resolve the provider/model/credential for a call without making a network request. */
    resolveTarget(request = {}) {
        const settings = this.settingsService.getSettings();
        const globalAi = settings.ai;
        const effectiveProvider = isInherit(request.overrideProvider)
            ? (0, aiProviders_1.canonicalAiProvider)(globalAi.provider)
            : (0, aiProviders_1.canonicalAiProvider)(String(request.overrideProvider));
        const overrideBaseUrl = String(request.overrideBaseUrl ?? '').trim();
        const overrideModel = String(request.overrideModel ?? '').trim();
        const baseUrl = overrideBaseUrl
            ? overrideBaseUrl
            : effectiveProvider === (0, aiProviders_1.canonicalAiProvider)(globalAi.provider)
                ? globalAi.baseUrl || globalAi.endpoint || ''
                : '';
        const model = !isInherit(overrideModel) && overrideModel
            ? overrideModel
            : effectiveProvider === (0, aiProviders_1.canonicalAiProvider)(globalAi.provider)
                ? globalAi.model
                : '';
        const resolved = (0, aiProviders_1.resolveAiEndpoint)({
            provider: effectiveProvider,
            model,
            baseUrl,
            endpoint: baseUrl,
        });
        const apiKey = this.settingsService.getApiKey(resolved.provider);
        return {
            provider: resolved.provider,
            model: resolved.model,
            baseUrl: resolved.baseUrl,
            hasCredential: Boolean(apiKey),
            available: (0, aiProviders_1.isAiProviderConfigured)(resolved, Boolean(apiKey)),
            source: resolved.provider !== (0, aiProviders_1.canonicalAiProvider)(globalAi.provider) ||
                resolved.model !== globalAi.model ||
                (!!baseUrl && baseUrl !== (globalAi.baseUrl || globalAi.endpoint))
                ? 'override'
                : 'global',
            settings: {
                ...globalAi,
                provider: resolved.provider,
                model: resolved.model,
                baseUrl: resolved.baseUrl,
                endpoint: resolved.baseUrl,
                apiKeyConfigured: Boolean(apiKey),
            },
            apiKey,
        };
    }
    /**
     * Call the configured LLM with optional per-call overrides.
     * Throws `AiProviderError` (from `AiProviderClient`) when the provider rejects the call.
     */
    async callConfiguredLlm(request) {
        const target = this.resolveTarget(request);
        const configuredTimeout = request.timeoutMs ?? this.settingsService.getSettings().aiTimeoutMs ?? 180_000;
        const timeoutMs = Number.isFinite(configuredTimeout) ? Math.max(1_000, Math.min(600_000, Math.floor(configuredTimeout))) : 180_000;
        // One retry is deliberately narrow: provider overload/rate limiting and request timeouts.
        // A caller abort is never retried, and validation/format errors are surfaced immediately.
        for (let attemptIndex = 0; attemptIndex < 2; attemptIndex += 1) {
            const attempt = attemptIndex + 1;
            const timed = createAttemptSignal(request.signal, timeoutMs);
            try {
                const result = await (0, AiProviderClient_1.chatCompletion)({
                    settings: target.settings,
                    apiKey: target.apiKey,
                    system: request.systemPrompt,
                    user: request.userPrompt,
                    json: request.json,
                    temperature: request.temperature,
                    maxTokens: request.maxTokens,
                    signal: timed.signal,
                    ...(request.onTokenChunk
                        ? { onTokenChunk: (chunk) => request.onTokenChunk?.(chunk, { attempt }) }
                        : {}),
                });
                return {
                    text: result.text,
                    provider: (0, aiProviders_1.canonicalAiProvider)(result.provider),
                    model: target.model,
                    resolvedModel: result.resolvedModel ?? result.model,
                    baseUrl: result.baseUrl,
                    latencyMs: result.latencyMs,
                    status: result.status,
                    source: target.source,
                    ...(result.completionTokens !== undefined ? { completionTokens: result.completionTokens } : {}),
                    ...(result.finishReason ? { finishReason: result.finishReason } : {}),
                };
            }
            catch (error) {
                const callerAborted = Boolean(request.signal?.aborted);
                const timeout = !callerAborted && (timed.timedOut() || isAbortError(error));
                const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : undefined;
                const retryable = timeout || isRetryableStatus(status);
                if (callerAborted)
                    throw error;
                if (attemptIndex === 0 && retryable) {
                    const message = timeout
                        ? `LLM request timed out after ${timeoutMs} ms.`
                        : error?.message || `AI gateway returned HTTP ${status}.`;
                    try {
                        request.onRetry?.({ attempt: 2, timeout, status, message });
                    }
                    catch { /* telemetry must not affect the call */ }
                    await new Promise((resolve) => setTimeout(resolve, 250));
                    continue;
                }
                if (timeout) {
                    const finalError = new Error(`LLM request timed out after ${timeoutMs} ms (including one retry).`);
                    finalError.name = 'TimeoutError';
                    finalError.code = 'AI_REQUEST_TIMEOUT';
                    throw finalError;
                }
                throw error;
            }
            finally {
                timed.cleanup();
            }
        }
        throw new Error('The configured AI call ended without a response.');
    }
}
exports.LlmClientService = LlmClientService;
exports.default = LlmClientService;
