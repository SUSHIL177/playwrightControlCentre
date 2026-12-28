"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LlmClientService = void 0;
const aiProviders_1 = require("../../shared/aiProviders");
const AiProviderClient_1 = require("./AiProviderClient");
const INHERIT_VALUES = new Set(['', 'inherit', 'default', 'global', 'auto']);
const HARD_REQUEST_DEADLINE_MS = 120_000;
const STREAM_IDLE_TIMEOUT_MS = 30_000;
function createAttemptSignal(parent, timeoutMs, idleTimeoutMs) {
    const controller = new AbortController();
    let expired = false;
    let idleExpired = false;
    const abortFromParent = () => controller.abort(parent?.reason);
    if (parent?.aborted)
        abortFromParent();
    else
        parent?.addEventListener('abort', abortFromParent, { once: true });
    const timer = setTimeout(() => {
        expired = true;
        controller.abort(new Error(`AI request exceeded the ${timeoutMs} ms hard deadline.`));
    }, timeoutMs);
    return {
        signal: controller.signal,
        timedOut: () => expired,
        idleTimedOut: () => idleExpired,
        abortForIdle: () => {
            idleExpired = true;
            controller.abort(new Error(`AI stream received no bytes for ${idleTimeoutMs} ms.`));
        },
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
    /** One cooperative cancellation controller per active agent run. */
    activeRunControllers = new Map();
    constructor(settingsService) {
        this.settingsService = settingsService;
    }
    registerAgentRun(runId, controller) {
        this.activeRunControllers.set(runId, controller);
    }
    cancelAgentRun(runId) {
        const controller = this.activeRunControllers.get(runId);
        if (!controller || controller.signal.aborted)
            return false;
        controller.abort(new Error('Agent run cancelled by user.'));
        return true;
    }
    releaseAgentRun(runId) {
        this.activeRunControllers.delete(runId);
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
    targetFromFallback(profile) {
        if (!profile)
            return null;
        const resolved = (0, aiProviders_1.resolveAiEndpoint)({
            provider: profile.provider,
            model: profile.model,
            baseUrl: profile.baseUrl,
            endpoint: profile.baseUrl,
        });
        const globalAi = this.settingsService.getSettings().ai;
        const settings = {
            ...globalAi,
            provider: resolved.provider,
            model: resolved.model,
            baseUrl: resolved.baseUrl,
            endpoint: resolved.baseUrl,
            apiKeyConfigured: Boolean(profile.apiKey),
        };
        return {
            provider: resolved.provider,
            model: resolved.model,
            baseUrl: resolved.baseUrl,
            hasCredential: Boolean(profile.apiKey),
            available: (0, aiProviders_1.isAiProviderConfigured)(settings, Boolean(profile.apiKey)),
            source: 'override',
            settings,
            apiKey: profile.apiKey,
        };
    }
    /**
     * Call the configured LLM with optional per-call overrides.
     * The active profile receives one same-profile retry for overload/rate limiting/timeouts.
     * After that retry, HTTP 429/503 can fail over once to a separately saved fallback profile.
     */
    async callConfiguredLlm(request) {
        let target = this.resolveTarget(request);
        const configuredTimeout = request.timeoutMs ?? this.settingsService.getSettings().aiTimeoutMs ?? HARD_REQUEST_DEADLINE_MS;
        const timeoutMs = Number.isFinite(configuredTimeout)
            ? Math.max(1_000, Math.min(HARD_REQUEST_DEADLINE_MS, Math.floor(configuredTimeout)))
            : HARD_REQUEST_DEADLINE_MS;
        const idleTimeoutMs = Number.isFinite(request.streamIdleTimeoutMs)
            ? Math.max(1, Math.min(STREAM_IDLE_TIMEOUT_MS, Math.floor(request.streamIdleTimeoutMs)))
            : STREAM_IDLE_TIMEOUT_MS;
        const parentSignal = request.signal ?? (request.runId ? this.activeRunControllers.get(request.runId)?.signal : undefined);
        let sameTargetAttempt = 0;
        let attemptNumber = 0;
        let fallbackUsed = false;
        let compactRetry = false;
        while (true) {
            attemptNumber += 1;
            const attempt = attemptNumber;
            const timed = createAttemptSignal(parentSignal, timeoutMs, idleTimeoutMs);
            try {
                const result = await (0, AiProviderClient_1.chatCompletion)({
                    settings: target.settings,
                    apiKey: target.apiKey,
                    system: compactRetry ? String(request.systemPrompt || '').slice(0, 4_000) : request.systemPrompt,
                    user: compactRetry ? String(request.userPrompt || '').slice(0, 8_000) : request.userPrompt,
                    json: request.json,
                    temperature: request.temperature,
                    maxTokens: compactRetry ? Math.min(request.maxTokens ?? 1_024, 1_024) : request.maxTokens,
                    signal: timed.signal,
                    streamIdleTimeoutMs: idleTimeoutMs,
                    onStreamIdleTimeout: timed.abortForIdle,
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
                const callerAborted = Boolean(parentSignal?.aborted);
                const idleTimeout = timed.idleTimedOut();
                const timeout = !callerAborted && (timed.timedOut() || idleTimeout || isAbortError(error));
                const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : undefined;
                const retryable = timeout || isRetryableStatus(status);
                if (callerAborted)
                    throw error;
                const fallbackProfile = this.settingsService.getFallbackAiProfile(this.settingsService.getSettings().activeAiProfileId);
                const fallback = this.targetFromFallback(fallbackProfile);
                // A stream that stopped sending bytes fails over immediately rather than burning a
                // second 30-second idle window on the same free/cloud gateway.
                if (idleTimeout && !fallbackUsed && fallback?.available) {
                    target = fallback;
                    fallbackUsed = true;
                    sameTargetAttempt = 0;
                    const message = `AI stream was idle for ${idleTimeoutMs} ms; switching immediately to saved fallback profile “${fallbackProfile?.name || 'fallback'}”.`;
                    try {
                        request.onRetry?.({ attempt: attemptNumber + 1, timeout: true, message });
                    }
                    catch { /* telemetry must not affect the call */ }
                    continue;
                }
                // One active-profile retry remains for transient overload/deadline errors. Idle streams
                // without a configured fallback receive a compact retry with a smaller context/output.
                if (!fallbackUsed && sameTargetAttempt === 0 && retryable) {
                    sameTargetAttempt = 1;
                    compactRetry = timeout;
                    const message = idleTimeout
                        ? `Stream idle watchdog fired after ${idleTimeoutMs} ms; retrying once with a compact request.`
                        : timeout
                            ? `LLM request exceeded ${timeoutMs} ms; retrying the active profile once.`
                            : error?.message || `AI gateway returned HTTP ${status}; retrying the active profile once.`;
                    try {
                        request.onRetry?.({ attempt: attemptNumber + 1, timeout, status, message });
                    }
                    catch { /* telemetry must not affect the call */ }
                    await new Promise((resolve) => setTimeout(resolve, 250));
                    continue;
                }
                if (!fallbackUsed && (status === 429 || status === 503) && fallback?.available) {
                    target = fallback;
                    fallbackUsed = true;
                    sameTargetAttempt = 0;
                    const message = `Active AI profile remained overloaded (HTTP ${status}) after one retry; switching once to saved fallback profile “${fallbackProfile?.name || 'fallback'}”.`;
                    try {
                        request.onRetry?.({ attempt: attemptNumber + 1, timeout: false, status, message });
                    }
                    catch { /* telemetry must not affect the call */ }
                    await new Promise((resolve) => setTimeout(resolve, 100));
                    continue;
                }
                if (timeout) {
                    const finalError = new Error(idleTimeout
                        ? `AI stream remained idle for ${idleTimeoutMs} ms across ${attemptNumber} attempt(s).`
                        : `LLM request exceeded ${timeoutMs} ms across ${attemptNumber} attempt(s).`);
                    finalError.name = 'TimeoutError';
                    finalError.code = idleTimeout ? 'AI_STREAM_IDLE_TIMEOUT' : 'AI_REQUEST_TIMEOUT';
                    throw finalError;
                }
                throw error;
            }
            finally {
                timed.cleanup();
            }
        }
    }
}
exports.LlmClientService = LlmClientService;
exports.default = LlmClientService;
