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
  /** Agent run id used to bind cancellation to the active run controller. */
  runId?: string;
  /** Override the global `settings.aiTimeoutMs` for this request (never exceeds 120 seconds). */
  timeoutMs?: number;
  /** Test hook; production defaults to the required 30-second idle-byte watchdog. */
  streamIdleTimeoutMs?: number;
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
  idleTimedOut: () => boolean;
  abortForIdle: () => void;
  cleanup: () => void;
}

const HARD_REQUEST_DEADLINE_MS = 120_000;
const STREAM_IDLE_TIMEOUT_MS = 30_000;

function createAttemptSignal(parent: AbortSignal | undefined, timeoutMs: number, idleTimeoutMs: number): AttemptSignal {
  const controller = new AbortController();
  let expired = false;
  let idleExpired = false;
  const abortFromParent = () => controller.abort(parent?.reason);
  if (parent?.aborted) abortFromParent();
  else parent?.addEventListener('abort', abortFromParent, { once: true });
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
  /** One cooperative cancellation controller per active agent run. */
  private readonly activeRunControllers = new Map<string, AbortController>();

  constructor(private readonly settingsService: SettingsService) {}

  registerAgentRun(runId: string, controller: AbortController): void {
    this.activeRunControllers.set(runId, controller);
  }

  cancelAgentRun(runId: string): boolean {
    const controller = this.activeRunControllers.get(runId);
    if (!controller || controller.signal.aborted) return false;
    controller.abort(new Error('Agent run cancelled by user.'));
    return true;
  }

  releaseAgentRun(runId: string): void {
    this.activeRunControllers.delete(runId);
  }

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
    const configuredTimeout = request.timeoutMs ?? this.settingsService.getSettings().aiTimeoutMs ?? HARD_REQUEST_DEADLINE_MS;
    const timeoutMs = Number.isFinite(configuredTimeout)
      ? Math.max(1_000, Math.min(HARD_REQUEST_DEADLINE_MS, Math.floor(configuredTimeout)))
      : HARD_REQUEST_DEADLINE_MS;
    const idleTimeoutMs = Number.isFinite(request.streamIdleTimeoutMs)
      ? Math.max(1, Math.min(STREAM_IDLE_TIMEOUT_MS, Math.floor(request.streamIdleTimeoutMs!)))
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
        const result = await chatCompletion({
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
        const callerAborted = Boolean(parentSignal?.aborted);
        const idleTimeout = timed.idleTimedOut();
        const timeout = !callerAborted && (timed.timedOut() || idleTimeout || isAbortError(error));
        const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : undefined;
        const retryable = timeout || isRetryableStatus(status);
        if (callerAborted) throw error;

        const fallbackProfile = this.settingsService.getFallbackAiProfile(this.settingsService.getSettings().activeAiProfileId);
        const fallback = this.targetFromFallback(fallbackProfile);
        // A stream that stopped sending bytes fails over immediately rather than burning a
        // second 30-second idle window on the same free/cloud gateway.
        if (idleTimeout && !fallbackUsed && fallback?.available) {
          target = fallback;
          fallbackUsed = true;
          sameTargetAttempt = 0;
          const message = `AI stream was idle for ${idleTimeoutMs} ms; switching immediately to saved fallback profile “${fallbackProfile?.name || 'fallback'}”.`;
          try { request.onRetry?.({ attempt: attemptNumber + 1, timeout: true, message }); } catch { /* telemetry must not affect the call */ }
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
          try { request.onRetry?.({ attempt: attemptNumber + 1, timeout, status, message }); } catch { /* telemetry must not affect the call */ }
          await new Promise<void>((resolve) => setTimeout(resolve, 250));
          continue;
        }

        if (!fallbackUsed && (status === 429 || status === 503) && fallback?.available) {
          target = fallback;
          fallbackUsed = true;
          sameTargetAttempt = 0;
          const message = `Active AI profile remained overloaded (HTTP ${status}) after one retry; switching once to saved fallback profile “${fallbackProfile?.name || 'fallback'}”.`;
          try { request.onRetry?.({ attempt: attemptNumber + 1, timeout: false, status, message }); } catch { /* telemetry must not affect the call */ }
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          continue;
        }

        if (timeout) {
          const finalError: any = new Error(idleTimeout
            ? `AI stream remained idle for ${idleTimeoutMs} ms across ${attemptNumber} attempt(s).`
            : `LLM request exceeded ${timeoutMs} ms across ${attemptNumber} attempt(s).`);
          finalError.name = 'TimeoutError';
          finalError.code = idleTimeout ? 'AI_STREAM_IDLE_TIMEOUT' : 'AI_REQUEST_TIMEOUT';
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
