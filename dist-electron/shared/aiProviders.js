"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_AI_MODELS = exports.CURATED_COMPATIBLE_MODELS = exports.CURATED_GEMINI_MODELS = exports.DEFAULT_AI_BASE_URLS = exports.OPENAI_DIALECT_PROVIDERS = exports.AI_PROVIDER_LABELS = exports.AI_BASE_URL_PRESETS = void 0;
exports.canonicalAiProvider = canonicalAiProvider;
exports.normalizeBaseUrl = normalizeBaseUrl;
exports.resolveAiEndpoint = resolveAiEndpoint;
exports.chatCompletionsUrl = chatCompletionsUrl;
exports.geminiGenerateUrl = geminiGenerateUrl;
exports.modelsUrl = modelsUrl;
exports.ollamaTagsUrl = ollamaTagsUrl;
exports.geminiModelsUrl = geminiModelsUrl;
exports.aiProviderNeedsApiKey = aiProviderNeedsApiKey;
exports.isAiProviderConfigured = isAiProviderConfigured;
/** Quick-fill presets for OpenAI-compatible gateways. */
exports.AI_BASE_URL_PRESETS = [
    {
        id: 'openrouter',
        label: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        exampleModel: 'anthropic/claude-sonnet-4',
        hint: 'One key for hundreds of models.',
    },
    {
        id: 'groq',
        label: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        exampleModel: 'llama-3.3-70b-versatile',
        hint: 'Very fast Llama / Mixtral inference.',
    },
    {
        id: 'nvidia',
        label: 'NVIDIA NIM',
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        exampleModel: 'meta/llama-3.1-70b-instruct',
        hint: 'NVIDIA-hosted NIM endpoints.',
    },
    {
        id: 'openai',
        label: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        exampleModel: 'gpt-4o-mini',
        hint: 'First-party OpenAI API.',
    },
    {
        id: 'mistral',
        label: 'Mistral',
        baseUrl: 'https://api.mistral.ai/v1',
        exampleModel: 'mistral-large-latest',
        hint: 'Mistral La Plateforme.',
    },
    {
        id: 'github',
        label: 'GitHub Models',
        baseUrl: 'https://models.inference.ai.azure.com',
        exampleModel: 'gpt-4o-mini',
        hint: 'GitHub Models inference endpoint.',
    },
];
/** Human labels for the provider dropdown (identical wording in the UI and in messages). */
exports.AI_PROVIDER_LABELS = {
    heuristic_offline: 'Deterministic Offline Engine (No API Key)',
    gemini: 'Google Gemini API',
    'openai-compatible': 'OpenAI / Compatible API (OpenRouter, Groq, Custom)',
    ollama: 'Ollama (Local)',
};
/** Providers that speak the OpenAI `/chat/completions` dialect. */
exports.OPENAI_DIALECT_PROVIDERS = ['openai-compatible', 'ollama'];
/** Default base URLs used when the user leaves the Base URL field empty. */
exports.DEFAULT_AI_BASE_URLS = {
    heuristic_offline: '',
    gemini: 'https://generativelanguage.googleapis.com/v1beta',
    'openai-compatible': 'https://openrouter.ai/api/v1',
    ollama: 'http://localhost:11434/v1',
};
/** Curated Gemini models used when no key is stored (or the catalogue call fails). */
exports.CURATED_GEMINI_MODELS = [
    'gemini-3.1-pro-preview',
    'gemini-2.5-pro',
    'gemini-2.5-flash',
];
/** Model suggestions when a gateway cannot be reached. */
exports.CURATED_COMPATIBLE_MODELS = [
    'openrouter/free',
    'cohere/north-mini-code:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'openai/gpt-4o-mini',
    'anthropic/claude-sonnet-4',
];
/** Fallback model per provider when the user has not entered one. */
exports.DEFAULT_AI_MODELS = {
    heuristic_offline: 'deterministic-rule-engine',
    gemini: 'gemini-2.5-flash',
    'openai-compatible': 'openai/gpt-4o-mini',
    ollama: 'llama3.1',
};
/** `openai` was the pre-Base-URL name of the compatible provider — keep it working. */
const LEGACY_PROVIDER_ALIASES = {
    openai: 'openai-compatible',
    compatible: 'openai-compatible',
    openrouter: 'openai-compatible',
    groq: 'openai-compatible',
    'openai_compatible': 'openai-compatible',
};
/** Canonical provider id (legacy values such as `openai` are folded into the compatible one). */
function canonicalAiProvider(provider) {
    const raw = String(provider || '').trim().toLowerCase();
    if (!raw)
        return 'heuristic_offline';
    if (raw in exports.AI_PROVIDER_LABELS)
        return raw;
    return LEGACY_PROVIDER_ALIASES[raw] ?? 'heuristic_offline';
}
/** Strip trailing slashes so `${base}/chat/completions` never becomes `//chat/completions`. */
function normalizeBaseUrl(raw) {
    return String(raw || '').trim().replace(/\/+$/, '');
}
/**
 * Resolve the effective endpoint for the given AI settings.
 * Precedence: `baseUrl` → legacy `endpoint` → provider default.
 */
function resolveAiEndpoint(settings) {
    const rawProvider = String(settings?.provider ?? '').trim().toLowerCase();
    const provider = canonicalAiProvider(rawProvider);
    const explicit = normalizeBaseUrl(settings?.baseUrl) || normalizeBaseUrl(settings?.endpoint);
    // A settings record saved as the legacy `openai` provider must keep talking to api.openai.com
    // even when no Base URL was ever stored — only an explicit `openai-compatible` defaults to
    // the OpenRouter gateway.
    const fallback = rawProvider === 'openai' ? 'https://api.openai.com/v1' : exports.DEFAULT_AI_BASE_URLS[provider];
    const baseUrl = explicit || fallback;
    const model = String(settings?.model || '').trim() || exports.DEFAULT_AI_MODELS[provider];
    return {
        provider,
        baseUrl,
        model,
        networkProvider: provider !== 'heuristic_offline',
        customBaseUrl: Boolean(explicit),
    };
}
/** `${base}/chat/completions` with the base normalised (trailing slashes removed). */
function chatCompletionsUrl(baseUrl) {
    return `${normalizeBaseUrl(baseUrl) || normalizeBaseUrl(exports.DEFAULT_AI_BASE_URLS['openai-compatible'])}/chat/completions`;
}
/** Gemini's `generateContent` URL for a model. */
function geminiGenerateUrl(model) {
    return `https://generativelanguage.googleapis.com/v1beta/models/${model || exports.DEFAULT_AI_MODELS.gemini}:generateContent`;
}
/** `GET ${base}/models` for any OpenAI-compatible gateway (OpenRouter lists publicly). */
function modelsUrl(baseUrl) {
    return `${normalizeBaseUrl(baseUrl) || exports.DEFAULT_AI_BASE_URLS['openai-compatible']}/models`;
}
/** Ollama exposes `/api/tags` next to (not under) its OpenAI-compatible `/v1` prefix. */
function ollamaTagsUrl(baseUrl) {
    const base = normalizeBaseUrl(baseUrl) || exports.DEFAULT_AI_BASE_URLS.ollama;
    return `${base.replace(/\/v1$/i, '')}/api/tags`;
}
/** Gemini model catalogue (API keys are optional for this endpoint's failure modes). */
function geminiModelsUrl(apiKey) {
    return `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
}
/** A provider needs a key unless it is local (Ollama) or offline. */
function aiProviderNeedsApiKey(provider) {
    return provider === 'gemini' || provider === 'openai-compatible';
}
/** Readiness for real model calls (mirrors what every service previously hand-rolled). */
function isAiProviderConfigured(settings, hasApiKey) {
    const { provider } = resolveAiEndpoint(settings);
    if (provider === 'heuristic_offline')
        return false;
    return hasApiKey || provider === 'ollama';
}
