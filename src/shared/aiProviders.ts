import type { AIProviderId, AIProviderSettings } from './types';

/**
 * Single source of truth for AI provider routing.
 *
 * Every LLM call in PACC (failure intelligence, self-healing, framework audit and the
 * multi-agent hub) goes through `resolveAiEndpoint()` so a custom Base URL always wins,
 * no matter which feature issued the request.
 */

export interface AiBaseUrlPreset {
  id: string;
  label: string;
  baseUrl: string;
  /** Example model name shown as a hint next to the preset. */
  exampleModel: string;
  hint: string;
}

/** Quick-fill presets for OpenAI-compatible gateways. */
export const AI_BASE_URL_PRESETS: AiBaseUrlPreset[] = [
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
export const AI_PROVIDER_LABELS: Record<AIProviderId, string> = {
  heuristic_offline: 'Deterministic Offline Engine (No API Key)',
  gemini: 'Google Gemini API',
  'openai-compatible': 'OpenAI / Compatible API (OpenRouter, Groq, Custom)',
  ollama: 'Ollama (Local)',
};

/** Providers that speak the OpenAI `/chat/completions` dialect. */
export const OPENAI_DIALECT_PROVIDERS: AIProviderId[] = ['openai-compatible', 'ollama'];

/** Default base URLs used when the user leaves the Base URL field empty. */
export const DEFAULT_AI_BASE_URLS: Record<AIProviderId, string> = {
  heuristic_offline: '',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  'openai-compatible': 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1',
};

/** Curated Gemini models used when no key is stored (or the catalogue call fails). */
export const CURATED_GEMINI_MODELS: string[] = [
  'gemini-3.1-pro-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
];

/** Model suggestions when a gateway cannot be reached. */
export const CURATED_COMPATIBLE_MODELS: string[] = [
  'openrouter/free',
  'cohere/north-mini-code:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'openai/gpt-4o-mini',
  'anthropic/claude-sonnet-4',
];

/** Fallback model per provider when the user has not entered one. */
export const DEFAULT_AI_MODELS: Record<AIProviderId, string> = {
  heuristic_offline: 'deterministic-rule-engine',
  gemini: 'gemini-2.5-flash',
  'openai-compatible': 'openai/gpt-4o-mini',
  ollama: 'llama3.1',
};

/** `openai` was the pre-Base-URL name of the compatible provider — keep it working. */
const LEGACY_PROVIDER_ALIASES: Record<string, AIProviderId> = {
  openai: 'openai-compatible',
  compatible: 'openai-compatible',
  openrouter: 'openai-compatible',
  groq: 'openai-compatible',
  'openai_compatible': 'openai-compatible',
};

/** Canonical provider id (legacy values such as `openai` are folded into the compatible one). */
export function canonicalAiProvider(provider: string | undefined | null): AIProviderId {
  const raw = String(provider || '').trim().toLowerCase();
  if (!raw) return 'heuristic_offline';
  if (raw in AI_PROVIDER_LABELS) return raw as AIProviderId;
  return LEGACY_PROVIDER_ALIASES[raw] ?? 'heuristic_offline';
}

/** Strip trailing slashes so `${base}/chat/completions` never becomes `//chat/completions`. */
export function normalizeBaseUrl(raw: string | undefined | null): string {
  return String(raw || '').trim().replace(/\/+$/, '');
}

export interface ResolvedAiEndpoint {
  provider: AIProviderId;
  /** Base URL actually used for calls (never empty for a networked provider). */
  baseUrl: string;
  model: string;
  /** False for the offline engine and for compatible/ollama when nothing is reachable. */
  networkProvider: boolean;
  /** Explicit flag: the base URL came from the user, not from a default. */
  customBaseUrl: boolean;
}

/**
 * Resolve the effective endpoint for the given AI settings.
 * Precedence: `baseUrl` → legacy `endpoint` → provider default.
 */
export function resolveAiEndpoint(settings: Partial<AIProviderSettings> | undefined | null): ResolvedAiEndpoint {
  const rawProvider = String(settings?.provider ?? '').trim().toLowerCase();
  const provider = canonicalAiProvider(rawProvider);
  const explicit = normalizeBaseUrl(settings?.baseUrl) || normalizeBaseUrl(settings?.endpoint);
  // A settings record saved as the legacy `openai` provider must keep talking to api.openai.com
  // even when no Base URL was ever stored — only an explicit `openai-compatible` defaults to
  // the OpenRouter gateway.
  const fallback =
    rawProvider === 'openai' ? 'https://api.openai.com/v1' : DEFAULT_AI_BASE_URLS[provider];
  const baseUrl = explicit || fallback;
  const model = String(settings?.model || '').trim() || DEFAULT_AI_MODELS[provider];
  return {
    provider,
    baseUrl,
    model,
    networkProvider: provider !== 'heuristic_offline',
    customBaseUrl: Boolean(explicit),
  };
}

/** `${base}/chat/completions` with the base normalised (trailing slashes removed). */
export function chatCompletionsUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl) || normalizeBaseUrl(DEFAULT_AI_BASE_URLS['openai-compatible'])}/chat/completions`;
}

/** Gemini's `generateContent` URL for a model. */
export function geminiGenerateUrl(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model || DEFAULT_AI_MODELS.gemini}:generateContent`;
}

/** `GET ${base}/models` for any OpenAI-compatible gateway (OpenRouter lists publicly). */
export function modelsUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl) || DEFAULT_AI_BASE_URLS['openai-compatible']}/models`;
}

/** Ollama exposes `/api/tags` next to (not under) its OpenAI-compatible `/v1` prefix. */
export function ollamaTagsUrl(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl) || DEFAULT_AI_BASE_URLS.ollama;
  return `${base.replace(/\/v1$/i, '')}/api/tags`;
}

/** Gemini model catalogue (API keys are optional for this endpoint's failure modes). */
export function geminiModelsUrl(apiKey: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
}

/** A provider needs a key unless it is local (Ollama) or offline. */
export function aiProviderNeedsApiKey(provider: AIProviderId): boolean {
  return provider === 'gemini' || provider === 'openai-compatible';
}

/** Readiness for real model calls (mirrors what every service previously hand-rolled). */
export function isAiProviderConfigured(
  settings: Partial<AIProviderSettings> | undefined | null,
  hasApiKey: boolean
): boolean {
  const { provider } = resolveAiEndpoint(settings);
  if (provider === 'heuristic_offline') return false;
  return hasApiKey || provider === 'ollama';
}
