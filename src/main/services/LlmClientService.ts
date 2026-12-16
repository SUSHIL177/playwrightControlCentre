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
  /** Override the global `settings.aiTimeoutMs` for this request. */
  timeoutMs?: number;
  /** Receives provider text deltas and the one-based attempt number. */
  onTokenChunk?: (chunk: string, meta: { attempt: number }) => void;
  /** Observability hook for the single automatic retry. */
  onRetry?: (detail: { attempt: number; timeout: boolean; status?: number; message: string }) => void;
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
  completionTokens?: number;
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

interface AttemptSignal {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
}

function createAttemptSignal(parent: AbortSignal | undefined, timeoutMs: number): AttemptSignal {
  const controller = new AbortController();
  let expired = false;
  const abortFromParent = () => controller.abort(parent?.reason);
  if (parent?.aborted) abortFromParent();
  else parent?.addEventListener('abort', abortFromParent, { once: true });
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

function isRetryableStatus(status: unknown): boolean {
  return status === 429 || status === 502 || status === 503;
}

function isAbortError(error: any): boolean {
  return error?.name === 'AbortError' || error?.name === 'TimeoutError';
}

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

  private targetFromFallback(profile: ReturnType<SettingsService['getFallbackAiProfile']>): LlmTarget | null {
    if (!profile) return null;
    const resolved = resolveAiEndpoint({
      provider: profile.provider,
      model: profile.model,
      baseUrl: profile.baseUrl,
      endpoint: profile.baseUrl,
    });
    const globalAi = this.settingsService.getSettings().ai;
    const settings: AIProviderSettings = {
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
      available: isAiProviderConfigured(settings, Boolean(profile.apiKey)),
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
  async callConfiguredLlm(request: CallConfiguredLlmRequest): Promise<LlmCallResult> {
    let target = this.resolveTarget(request);
    const configuredTimeout = request.timeoutMs ?? this.settingsService.getSettings().aiTimeoutMs ?? 180_000;
    const timeoutMs = Number.isFinite(configuredTimeout) ? Math.max(1_000, Math.min(600_000, Math.floor(configuredTimeout))) : 180_000;
    let sameTargetAttempt = 0;
    let attemptNumber = 0;
    let fallbackUsed = false;

    while (true) {
      attemptNumber += 1;
      const attempt = attemptNumber;
      const timed = createAttemptSignal(request.signal, timeoutMs);
      try {
        const result = await chatCompletion({
          settings: target.settings,
          apiKey: target.apiKey,
          system: request.systemPrompt,
          user: request.userPrompt,
          json: request.json,
          temperature: request.temperature,
          maxTokens: request.maxTokens,
          signal: timed.signal,
          ...(request.onTokenChunk
            ? { onTokenChunk: (chunk: string) => request.onTokenChunk?.(chunk, { attempt }) }
            : {}),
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
          ...(result.completionTokens !== undefined ? { completionTokens: result.completionTokens } : {}),
          ...(result.finishReason ? { finishReason: result.finishReason } : {}),
        };
      } catch (error: any) {
        const callerAborted = Boolean(request.signal?.aborted);
        const timeout = !callerAborted && (timed.timedOut() || isAbortError(error));
        const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : undefined;
        const retryable = timeout || isRetryableStatus(status);
        if (callerAborted) throw error;

        // Keep the existing single retry for 429/502/503 and request timeouts. A fallback is
        // deliberately attempted only after that retry and only for the requested 429/503 cases.
        if (!fallbackUsed && sameTargetAttempt === 0 && retryable) {
          sameTargetAttempt = 1;
          const message = timeout
            ? `LLM request timed out after ${timeoutMs} ms; retrying the active profile once.`
            : error?.message || `AI gateway returned HTTP ${status}; retrying the active profile once.`;
          try { request.onRetry?.({ attempt: attemptNumber + 1, timeout, status, message }); } catch { /* telemetry must not affect the call */ }
          await new Promise<void>((resolve) => setTimeout(resolve, 250));
          continue;
        }

        if (!fallbackUsed && (status === 429 || status === 503)) {
          const profile = this.settingsService.getFallbackAiProfile(this.settingsService.getSettings().activeAiProfileId);
          const fallback = this.targetFromFallback(profile);
          if (fallback?.available) {
            target = fallback;
            fallbackUsed = true;
            sameTargetAttempt = 0;
            const message = `Active AI profile remained overloaded (HTTP ${status}) after one retry; switching once to saved fallback profile “${profile?.name || 'fallback'}”.`;
            try { request.onRetry?.({ attempt: attemptNumber + 1, timeout: false, status, message }); } catch { /* telemetry must not affect the call */ }
            await new Promise<void>((resolve) => setTimeout(resolve, 100));
            continue;
          }
        }

        if (timeout) {
          const finalError: any = new Error(`LLM request timed out after ${timeoutMs} ms across ${attemptNumber} attempt(s).`);
          finalError.name = 'TimeoutError';
          finalError.code = 'AI_REQUEST_TIMEOUT';
          throw finalError;
        }
        throw error;
      } finally {
        timed.cleanup();
      }
    }
  }
}

export default LlmClientService;
