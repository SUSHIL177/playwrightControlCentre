import {
  AIProviderSettings,
  AiConnectionTest,
} from '../../shared/types';
import {
  AI_PROVIDER_LABELS,
  aiProviderNeedsApiKey,
  chatCompletionsUrl,
  geminiGenerateUrl,
  normalizeBaseUrl,
  resolveAiEndpoint,
} from '../../shared/aiProviders';

/**
 * The one place PACC talks to an LLM.
 *
 * Failure Intelligence, self-healing, the Framework Auditor and the multi-agent hub all
 * delegate here so the provider rules (custom Base URL, Bearer auth, Gemini key-in-query,
 * Ollama with no key) are implemented exactly once.
 */

export interface ChatCompletionRequest {
  settings: AIProviderSettings | null | undefined;
  apiKey: string | null;
  system?: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask for a strict JSON object when the provider supports it. */
  json?: boolean;
  signal?: AbortSignal;
}

export interface ChatCompletionResult {
  text: string;
  provider: string;
  model: string;
  baseUrl: string;
  status: number;
  latencyMs: number;
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly provider?: string
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

function shorten(raw: string, max = 300): string {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Best-effort extraction of a provider error message from an OpenAI/Gemini error body. */
function providerErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body);
    return (
      parsed?.error?.message ||
      parsed?.error?.type ||
      parsed?.message ||
      parsed?.detail ||
      shorten(body)
    );
  } catch {
    return shorten(body);
  }
}

/** Read a fetch body as text, tolerating test doubles that only expose `.json()`. */
async function readBody(resp: Response): Promise<string> {
  const anyResp = resp as any;
  if (typeof anyResp.text === 'function') return anyResp.text();
  if (typeof anyResp.json === 'function') return JSON.stringify(await anyResp.json());
  return '';
}

function authHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

/**
 * Send one chat completion to the configured provider.
 * Throws `AiProviderError` with a human-readable message on non-2xx responses.
 */
export async function chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResult> {
  const { settings, apiKey, system, user, temperature = 0.1, maxTokens, json = false } = request;
  const endpoint = resolveAiEndpoint(settings);
  const startedAt = Date.now();

  if (!endpoint.networkProvider) {
    throw new AiProviderError(
      'The Deterministic Offline Engine is selected — pick Gemini, an OpenAI-compatible provider, or Ollama to call a model.'
    );
  }
  if (aiProviderNeedsApiKey(endpoint.provider) && !apiKey) {
    throw new AiProviderError(
      `${AI_PROVIDER_LABELS[endpoint.provider]} needs an API key — store one under Settings → AI Provider.`
    );
  }

  if (endpoint.provider === 'gemini') {
    const url = `${geminiGenerateUrl(endpoint.model)}?key=${encodeURIComponent(apiKey || '')}`;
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
    let data: any = null;
    try {
      data = JSON.parse(body);
    } catch {
      throw new AiProviderError('Gemini returned a response that is not JSON.', resp.status, endpoint.provider);
    }
    const text = (data?.candidates?.[0]?.content?.parts ?? [])
      .map((part: any) => part?.text)
      .filter(Boolean)
      .join('');
    if (!text) throw new AiProviderError('Gemini returned an empty response.', resp.status, endpoint.provider);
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
  const url = chatCompletionsUrl(endpoint.baseUrl);
  const messages: Array<{ role: string; content: string }> = [];
  if (system) messages.push({ role: 'system', content: system });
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
    const label =
      endpoint.provider === 'ollama' ? 'Ollama' : `AI gateway (${normalizeBaseUrl(endpoint.baseUrl)})`;
    throw new AiProviderError(`${label} HTTP ${resp.status}: ${providerErrorMessage(body)}`, resp.status, endpoint.provider);
  }
  let data: any = null;
  try {
    data = JSON.parse(body);
  } catch {
    throw new AiProviderError(
      `${normalizeBaseUrl(endpoint.baseUrl)} did not return JSON — is the Base URL pointing at an OpenAI-compatible /v1 endpoint?`,
      resp.status,
      endpoint.provider
    );
  }
  const text = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? '';
  if (!text) {
    throw new AiProviderError(
      `${normalizeBaseUrl(endpoint.baseUrl)} responded but returned no message content.`,
      resp.status,
      endpoint.provider
    );
  }
  return {
    text,
    provider: endpoint.provider,
    model: endpoint.model,
    baseUrl: normalizeBaseUrl(endpoint.baseUrl),
    status: resp.status,
    latencyMs: Date.now() - startedAt,
  };
}

export const AI_CONNECTION_TIMEOUT_MS = 20_000;

/**
 * Minimal 1-token round-trip used by the Settings → "Test Connection" button.
 * Never throws: always resolves to a `{ ok, message, latencyMs }` verdict.
 */
export async function testAiConnection(
  settings: AIProviderSettings | null | undefined,
  apiKey: string | null,
  timeoutMs = AI_CONNECTION_TIMEOUT_MS
): Promise<AiConnectionTest> {
  const endpoint = resolveAiEndpoint(settings);
  const testedAt = new Date().toISOString();

  if (!endpoint.networkProvider) {
    return {
      ok: false,
      message:
        'No remote provider selected — the Deterministic Offline Engine is active (no API key required, no network calls).',
      latencyMs: 0,
      provider: endpoint.provider,
      model: endpoint.model,
      baseUrl: '',
      testedAt,
    };
  }

  if (aiProviderNeedsApiKey(endpoint.provider) && !apiKey) {
    return {
      ok: false,
      message: `${AI_PROVIDER_LABELS[endpoint.provider]} needs an API key — paste one above and press “Store Credential” first.`,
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
      message: `Connected to ${normalizeBaseUrl(result.baseUrl)} · ${result.model} responded in ${latencyMs} ms (HTTP ${result.status}).`,
      latencyMs,
      provider: endpoint.provider,
      model: endpoint.model,
      baseUrl: normalizeBaseUrl(result.baseUrl),
      status: result.status,
      testedAt,
    };
  } catch (err: any) {
    const latencyMs = Date.now() - startedAt;
    const status: number | undefined = err instanceof AiProviderError ? err.status : undefined;
    const raw = err?.message || String(err);
    let message = raw;
    if (status === 401 || /HTTP 401/.test(raw)) {
      message = `API key rejected (HTTP 401) by ${normalizeBaseUrl(endpoint.baseUrl) || AI_PROVIDER_LABELS[endpoint.provider]} — check the key and its provider scope.`;
    } else if (status === 403 || /HTTP 403/.test(raw)) {
      message = `Access denied (HTTP 403) — the key is valid but this model/endpoint is not allowed.`;
    } else if (status === 404 || /HTTP 404/.test(raw)) {
      message = `Endpoint not found (HTTP 404) — check the Base URL (it must end at the API root, e.g. https://openrouter.ai/api/v1).`;
    } else if (status === 429 || /HTTP 429/.test(raw)) {
      message = `Rate limited (HTTP 429) — the connection works, retry in a moment or check your quota.`;
    } else if (/abort|timeout|aborted/i.test(raw)) {
      message = `No response within ${Math.round(timeoutMs / 1000)} s — is ${normalizeBaseUrl(endpoint.baseUrl) || 'the provider'} reachable from this machine?`;
    } else if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|CERT/i.test(raw)) {
      message = `Could not reach ${normalizeBaseUrl(endpoint.baseUrl)} — ${shorten(raw, 180)}`;
    }
    return {
      ok: false,
      message,
      latencyMs,
      provider: endpoint.provider,
      model: endpoint.model,
      baseUrl: normalizeBaseUrl(endpoint.baseUrl),
      ...(status ? { status } : {}),
      testedAt,
    };
  }
}
