"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LlmClientService = void 0;
const aiProviders_1 = require("../../shared/aiProviders");
const AiProviderClient_1 = require("./AiProviderClient");
const INHERIT_VALUES = new Set(['', 'inherit', 'default', 'global', 'auto']);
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
        const result = await (0, AiProviderClient_1.chatCompletion)({
            settings: target.settings,
            apiKey: target.apiKey,
            system: request.systemPrompt,
            user: request.userPrompt,
            json: request.json,
            temperature: request.temperature,
            maxTokens: request.maxTokens,
            signal: request.signal,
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
            ...(result.finishReason ? { finishReason: result.finishReason } : {}),
        };
    }
}
exports.LlmClientService = LlmClientService;
exports.default = LlmClientService;
