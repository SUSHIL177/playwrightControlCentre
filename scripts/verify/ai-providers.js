/**
 * AI provider routing verification (no internet, no real API keys).
 *
 * Boots a local OpenAI-compatible gateway and drives the real `SettingsService` /
 * `AiProviderClient` code from `dist-electron` against it:
 *   - Base URL → `${base}/chat/completions` with trailing slashes stripped
 *   - `Authorization: Bearer <key>` + model + 1-token test payload
 *   - 401 → ok:false with an actionable message, status surfaced
 *   - Ollama → no key required, no Authorization header
 *   - offline engine → never touches the network
 *   - persistence: baseUrl normalised + `aiBaseUrl` mirror, legacy `openai` keeps api.openai.com
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'pacc-ai-'));
process.env.PACC_DATA_DIR = path.join(WORK, 'data');
const root = path.join(__dirname, '..', '..', 'dist-electron');

let passed = 0;
const failures = [];
const check = (name, cond) => {
  if (cond) {
    passed += 1;
    console.log(`✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`✗ FAIL ${name}`);
  }
};

const requests = [];

function startGateway() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        requests.push({
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization || '',
          body: (() => {
            try {
              return JSON.parse(body || '{}');
            } catch {
              return {};
            }
          })(),
        });
        const json = (status, payload) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        if (req.url.endsWith('/chat/completions') && req.url.startsWith('/unauthorized')) {
          return json(401, { error: { message: 'Invalid API key provided', type: 'invalid_request_error' } });
        }
        if (req.url.endsWith('/chat/completions')) {
          return json(200, {
            id: 'chatcmpl-test',
            model: 'test-model',
            choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          });
        }
        return json(404, { error: { message: `unknown path ${req.url}` } });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

(async () => {
  const { server, port } = await startGateway();
  const base = `http://127.0.0.1:${port}`;

  const { initDb } = require(`${root}/main/database/db.js`);
  await initDb();
  const { SettingsService } = require(`${root}/main/services/SettingsService.js`);
  const { testAiConnection } = require(`${root}/main/services/AiProviderClient.js`);
  const { resolveAiEndpoint, chatCompletionsUrl, AI_PROVIDER_LABELS, AI_BASE_URL_PRESETS } = require(`${root}/shared/aiProviders.js`);

  const settingsService = new SettingsService();
  const baseSettings = settingsService.getSettings();

  const withAi = (patch) => ({
    ...baseSettings,
    ai: { ...baseSettings.ai, ...patch },
  });

  /* ── 1. catalogue ─────────────────────────────────────────────────────── */
  check('provider dropdown offers Gemini', AI_PROVIDER_LABELS.gemini === 'Google Gemini API');
  check(
    'provider dropdown offers the OpenAI-compatible gateway',
    AI_PROVIDER_LABELS['openai-compatible'] === 'OpenAI / Compatible API (OpenRouter, Groq, Custom)'
  );
  check('provider dropdown offers Ollama', AI_PROVIDER_LABELS.ollama === 'Ollama (Local)');
  const presetIds = AI_BASE_URL_PRESETS.map((p) => p.label);
  check(
    'quick-fill presets cover OpenRouter, Groq, NVIDIA NIM and OpenAI',
    ['OpenRouter', 'Groq', 'NVIDIA NIM', 'OpenAI'].every((label) => presetIds.includes(label)) && presetIds.length >= 4
  );

  /* ── 2. URL construction ──────────────────────────────────────────────── */
  check('trailing slashes are stripped from the Base URL', chatCompletionsUrl(`${base}/v1///`) === `${base}/v1/chat/completions`);
  check(
    'OpenRouter is the default Base URL for a compatible provider',
    resolveAiEndpoint({ provider: 'openai-compatible', model: 'x', baseUrl: '', endpoint: '' }).baseUrl ===
      'https://openrouter.ai/api/v1'
  );
  check(
    'legacy `openai` settings keep the api.openai.com endpoint',
    resolveAiEndpoint({ provider: 'openai', model: 'x', baseUrl: '', endpoint: '' }).baseUrl === 'https://api.openai.com/v1'
  );

  /* ── 3. persistence ───────────────────────────────────────────────────── */
  const saved = settingsService.saveSettings(
    withAi({
      provider: 'openai-compatible',
      model: 'test-model',
      baseUrl: `${base}/v1///`,
      analysisEnabled: true,
      healingEnabled: true,
    })
  );
  check('saveSettings persists the Base URL with trailing slashes removed', saved.ai.baseUrl === `${base}/v1`);
  check('saveSettings mirrors the Base URL into AppSettings.aiBaseUrl', saved.aiBaseUrl === `${base}/v1`);
  check('legacy `endpoint` mirror tracks the Base URL', saved.ai.endpoint === `${base}/v1`);
  check('provider id stays canonical after a round-trip', saved.ai.provider === 'openai-compatible');

  const legacy = settingsService.saveSettings(withAi({ provider: 'openai', baseUrl: '', model: 'gpt-4o-mini' }));
  check('a legacy `openai` provider is migrated to `openai-compatible`', legacy.ai.provider === 'openai-compatible');
  check('migrated legacy settings fall back to api.openai.com', legacy.ai.baseUrl === 'https://api.openai.com/v1');

  /* ── 4. successful test against the local gateway ─────────────────────── */
  settingsService.saveSettings(
    withAi({ provider: 'openai-compatible', model: 'test-model', baseUrl: `${base}/v1/`, analysisEnabled: true })
  );
  settingsService.saveApiKey('sk-local-test-key');

  requests.length = 0;
  const ok = await testAiConnection(settingsService.getSettings().ai, settingsService.getApiKey());
  check('testAiConnection succeeds against a reachable gateway', ok.ok === true);
  check('success message reports the measured latency', /responded in \d+ ms/.test(ok.message));
  check('success payload carries latencyMs', Number.isFinite(ok.latencyMs) && ok.latencyMs >= 0);
  check('success payload carries provider/model/baseUrl/status', ok.provider === 'openai-compatible' && ok.model === 'test-model' && ok.baseUrl === `${base}/v1` && ok.status === 200);

  const call = requests[0] || {};
  check(`request goes to ${base}/v1/chat/completions`, call.url === '/v1/chat/completions' && call.method === 'POST');
  check('request sends Authorization: Bearer <key>', call.authorization === 'Bearer sk-local-test-key');
  check('request uses the configured model name', call.body?.model === 'test-model');
  check('test request is minimal (1 token, single ping message)', call.body?.max_tokens === 1 && (call.body?.messages || []).length === 1);
  check('exactly one network round-trip is made', requests.length === 1);

  /* ── 5. rejected key ──────────────────────────────────────────────────── */
  settingsService.saveSettings(
    withAi({ provider: 'openai-compatible', model: 'test-model', baseUrl: `${base}/unauthorized/v1`, analysisEnabled: true })
  );
  const bad = await testAiConnection(settingsService.getSettings().ai, settingsService.getApiKey());
  check('a 401 is reported as a failure', bad.ok === false);
  check('401 message is actionable (mentions the key)', /API key rejected \(HTTP 401\)/.test(bad.message));
  check('401 status is surfaced', bad.status === 401);

  /* ── 6. missing key never hits the network ────────────────────────────── */
  requests.length = 0;
  const noKey = await testAiConnection(
    settingsService.getSettings().ai,
    null
  );
  check('missing API key fails fast without a request', noKey.ok === false && requests.length === 0);
  check('missing key message points at the credential field', /needs an API key/.test(noKey.message));

  /* ── 7. Ollama is key-free ────────────────────────────────────────────── */
  const ollamaSettings = { ...settingsService.getSettings().ai, provider: 'ollama', model: 'llama3.1', baseUrl: `${base}/v1` };
  requests.length = 0;
  const ollama = await testAiConnection(ollamaSettings, null);
  check('Ollama needs no key', ollama.ok === true && requests[0]?.url === '/v1/chat/completions');
  check('Ollama sends no Authorization header', (requests[0]?.authorization || '') === '');

  /* ── 8. offline engine ────────────────────────────────────────────────── */
  requests.length = 0;
  const offline = await testAiConnection({ ...ollamaSettings, provider: 'heuristic_offline', baseUrl: '' }, null);
  check('offline engine is reported honestly (no fake success)', offline.ok === false && /Offline Engine/.test(offline.message));
  check('offline engine makes no network request', requests.length === 0);

  /* ── 9. unreachable host ──────────────────────────────────────────────── */
  const dead = await testAiConnection(
    { ...ollamaSettings, provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1' },
    'sk-local-test-key',
    3000
  );
  check('an unreachable gateway fails with a network message', dead.ok === false && /Could not reach|No response within/.test(dead.message));

  server.close();
  fs.rmSync(WORK, { recursive: true, force: true });

  console.log('');
  console.log(
    failures.length === 0 ? `AI PROVIDER CHECKS: ALL PASSED (${passed})` : `AI PROVIDER CHECKS: ${failures.length} FAILURE(S)`
  );
  for (const name of failures) console.log(`  - ${name}`);
  process.exit(failures.length === 0 ? 0 : 1);
})().catch((err) => {
  console.error('AI PROVIDER HARNESS ERROR:', (err && err.stack) || err);
  process.exit(1);
});
