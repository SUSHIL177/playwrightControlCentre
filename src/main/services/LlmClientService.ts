import {
  AIProviderId,
  AIProviderSettings,
} from '../../shared/types';
import { canonicalAiProvider, isAiProviderConfigured, resolveAiEndpoint } from '../../shared/aiProviders';
import { chatCompletion } from './AiProviderClient';
import { SettingsService } from './SettingsService';

/**
 * The single LLM entry point for the whole product.
 *
 * Failure Intelligence, self-healing, the Framework Auditor and the AI Agent Hub all call
 * `callConfiguredLlm()`. With no overrides it inherits the global AI settings
 * (`aiProvider` / `aiBaseUrl` / `aiModel`) and the encrypted credential stored for that
 * provider; a caller (e.g. one agent role) may override the provider, Base URL or model
 * without touching the global configuration.
 *
 * Transport, reasoning-model fallbacks (`content || reasoning || reasoning_content`),
 * OpenRouter in-band `{ error }` handling and 128-token probes all live in
 * `AiProviderClient` — this class only resolves *which* provider/model to use.
 */

export type LlmProviderOverride = AIProviderId | 'inherit' | 'default' | string | null | undefined;

export interface CallConfiguredLlmRequest {
  systemPrompt?: string;
  userPrompt: string;
  /** `'inherit'` / `'default'` / omitted → global `settings.ai.provider`. */
  overrideProvider?: LlmProviderOverride;
  /** Omitted / empty → global `settings.ai.baseUrl`. */
  overrideBaseUrl?: string | null;
  /** Omitted / empty / `'inherit'` / `'default'` → global `settings.ai.model`. */
  overrideModel?: string | null;
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  signal?: AbortSignal;
}

/** Where the provider/model for one call came from. */
export type LlmConfigSource = 'global' | 'override';

export interface LlmCallResult {
  text: string;
  provider: AIProviderId;
  /** Model requested (global or overridden). */
  model: string;
  /** Model the gateway reported answering with (OpenRouter rewrites aliases like `openrouter/free`). */
  resolvedModel?: string;
  baseUrl: string;
  latencyMs: number;
  status: number;
  source: LlmConfigSource;
  finishReason?: string;
}

export interface LlmTarget {
  provider: AIProviderId;
  model: string;
  baseUrl: string;
  hasCredential: boolean;
  available: boolean;
  source: LlmConfigSource;
  /** Effective AI settings used for the call (global settings plus any overrides). */
  settings: AIProviderSettings;
  apiKey: string | null;
}

const INHERIT_VALUES = new Set(['', 'inherit', 'default', 'global', 'auto']);

function isInherit(value: LlmProviderOverride | string | null | undefined): boolean {
  return INHERIT_VALUES.has(String(value ?? '').trim().toLowerCase());
}

export class LlmClientService {
  constructor(private readonly settingsService: SettingsService) {}

  /** Resolve the provider/model/credential for a call without making a network request. */
  resolveTarget(request: Partial<Pick<CallConfiguredLlmRequest, 'overrideProvider' | 'overrideBaseUrl' | 'overrideModel'>> = {}): LlmTarget {
    const settings = this.settingsService.getSettings();
    const globalAi = settings.ai;

    const effectiveProvider: AIProviderId = isInherit(request.overrideProvider)
      ? canonicalAiProvider(globalAi.provider)
      : canonicalAiProvider(String(request.overrideProvider));

    const overrideBaseUrl = String(request.overrideBaseUrl ?? '').trim();
    const overrideModel = String(request.overrideModel ?? '').trim();

    const baseUrl = overrideBaseUrl
      ? overrideBaseUrl
      : effectiveProvider === canonicalAiProvider(globalAi.provider)
        ? globalAi.baseUrl || globalAi.endpoint || ''
        : '';

    const model = !isInherit(overrideModel as string) && overrideModel
      ? overrideModel
      : effectiveProvider === canonicalAiProvider(globalAi.provider)
        ? globalAi.model
        : '';

    const resolved = resolveAiEndpoint({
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
      available: isAiProviderConfigured(resolved as unknown as AIProviderSettings, Boolean(apiKey)),
      source:
        resolved.provider !== canonicalAiProvider(globalAi.provider) ||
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
  async callConfiguredLlm(request: CallConfiguredLlmRequest): Promise<LlmCallResult> {
    const target = this.resolveTarget(request);
    const result = await chatCompletion({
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
      provider: canonicalAiProvider(result.provider),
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

export default LlmClientService;
