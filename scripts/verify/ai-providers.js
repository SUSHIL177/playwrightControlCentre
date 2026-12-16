/**
 * AI provider / credential / model-discovery verification (no internet, no real API keys).
 *
 * Boots a local OpenAI-compatible gateway and drives the real code from `dist-electron`:
 *   - connection probe: 128-token budget, in-band `{ error }` bodies, reasoning-only replies,
 *     resolved-model reporting, latency
 *   - credentials: per-provider encrypted store (credentials.enc.json), masked hint, isolation,
 *     deletion, and the guarantee that the raw key never reaches the renderer payload
 *   - settings: persisted to control-center.db and flushed to disk synchronously
 *   - models: OpenRouter-style live catalogue (`:free` first), Gemini curated fallback, Ollama
 *     `/api/tags`, and graceful degradation when the gateway is unreachable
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
const retryCounts = new Map();

function startGateway() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = (() => {
          try {
            return JSON.parse(body || '{}');
          } catch {
            return {};
          }
        })();
        requests.push({
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization || '',
          body: parsed,
        });
        const json = (status, payload) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        };

        if (req.url.startsWith('/profile-active/')) {
          const count = (retryCounts.get(req.url) || 0) + 1;
          retryCounts.set(req.url, count);
          return json(429, { error: { message: 'primary profile remains overloaded' } });
        }
        if (req.url.startsWith('/profile-fallback/')) {
          return json(200, { model: 'fallback-served-model', choices: [{ message: { content: `fallback-${parsed.model}` }, finish_reason: 'stop' }] });
        }
        if (/^\/retry-(429|502|503)\//.test(req.url)) {
          const status = Number(req.url.match(/^\/retry-(429|502|503)\//)?.[1]);
          const count = (retryCounts.get(req.url) || 0) + 1;
          retryCounts.set(req.url, count);
          if (count === 1) return json(status, { error: { message: `retryable HTTP ${status}` } });
          return json(200, { model: parsed.model, choices: [{ message: { content: `recovered-${status}` }, finish_reason: 'stop' }] });
        }
        if (req.url.startsWith('/slow-timeout/')) {
          const count = (retryCounts.get(req.url) || 0) + 1;
          retryCounts.set(req.url, count);
          if (count === 1) {
            setTimeout(() => {
              if (!res.destroyed) json(200, { model: parsed.model, choices: [{ message: { content: 'late-first-attempt' }, finish_reason: 'stop' }] });
            }, 1_500);
            return;
          }
          return json(200, { model: parsed.model, choices: [{ message: { content: 'timeout-recovered' }, finish_reason: 'stop' }] });
        }
        if (req.url.startsWith('/stream/')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          res.write(`data: ${JSON.stringify({ model: 'served-stream-model', choices: [{ delta: { content: 'hel' } }] })}\n\n`);
          setTimeout(() => {
            if (res.destroyed) return;
            res.write(`data: ${JSON.stringify({ model: 'served-stream-model', choices: [{ delta: { content: 'lo' } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ model: 'served-stream-model', choices: [], usage: { completion_tokens: 2 } })}\n\n`);
            res.end('data: [DONE]\n\n');
          }, 10);
          return;
        }

        // ── model catalogues ──────────────────────────────────────────────
        if (req.method === 'GET' && /\/v1\/models$/.test(req.url)) {
          return json(200, {
            data: [
              { id: 'openai/gpt-4o-mini', context_length: 128000 },
              { id: 'cohere/north-mini-code:free' },
              { id: 'anthropic/claude-sonnet-4' },
              { id: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
            ],
          });
        }
        if (req.method === 'GET' && /\/api\/tags$/.test(req.url)) {
          return json(200, { models: [{ name: 'llama3.1:8b' }, { name: 'qwen2.5-coder:14b' }] });
        }

        // ── chat completions variants ─────────────────────────────────────
        if (req.method === 'POST' && req.url.startsWith('/unauthorized')) {
          return json(401, { error: { message: 'Invalid API key provided', type: 'invalid_request_error' } });
        }
        if (req.method === 'POST' && req.url.startsWith('/inband')) {
          // OpenRouter-style: HTTP 200 with an error body when the upstream provider fails.
          return json(200, { error: { message: 'Upstream provider returned 503 (model overloaded)' } });
        }
        if (req.method === 'POST' && req.url.startsWith('/reasoning')) {
          return json(200, {
            id: 'chatcmpl-reasoning',
            model: 'meta-llama/llama-3.3-70b-instruct',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: '', reasoning: 'internal chain of thought' },
                finish_reason: 'stop',
              },
            ],
          });
        }
        if (req.method === 'POST' && req.url.startsWith('/empty')) {
          return json(200, {
            id: 'chatcmpl-empty',
            model: 'openrouter/free',
            choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
          });
        }
        if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
          return json(200, {
            id: 'chatcmpl-test',
            model: 'served-model-1',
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

  const { initDb, getDb, DB_FILE_NAME, openUserDatabase, openRawDatabase, closeUserDatabase } = require(`${root}/main/database/db.js`);
  await initDb();
  const db = getDb();
  db.exec('CREATE TABLE IF NOT EXISTS pacc_transaction_probe (value TEXT NOT NULL); DELETE FROM pacc_transaction_probe;');
  const outerTransaction = db.transaction(() => {
    db.prepare('INSERT INTO pacc_transaction_probe(value) VALUES (?)').run('outer-before');
    try {
      db.transaction(() => {
        db.prepare('INSERT INTO pacc_transaction_probe(value) VALUES (?)').run('inner-rolled-back');
        throw new Error('force nested savepoint rollback');
      })();
    } catch { /* outer transaction continues after the nested savepoint is rolled back */ }
    db.prepare('INSERT INTO pacc_transaction_probe(value) VALUES (?)').run('outer-after');
  });
  outerTransaction();
  const nestedRows = db.prepare('SELECT value FROM pacc_transaction_probe ORDER BY rowid').all().map((row) => row.value);
  check('nested SQLite transactions use savepoints without rolling back their outer caller', nestedRows.join(',') === 'outer-before,outer-after');
  const outerRollback = db.transaction(() => {
    db.prepare('INSERT INTO pacc_transaction_probe(value) VALUES (?)').run('outer-rolled-back');
    throw new Error('force outer rollback');
  });
  try { outerRollback(); } catch { /* expected */ }
  check('SQLite outer rollback removes writes atomically', !db.prepare('SELECT value FROM pacc_transaction_probe WHERE value = ?').get('outer-rolled-back'));
  let asyncTransactionRan = false;
  try {
    db.transaction(async () => {
      asyncTransactionRan = true;
      db.prepare('INSERT INTO pacc_transaction_probe(value) VALUES (?)').run('async-should-not-run');
    })();
  } catch (error) {
    check('SQLite rejects async transactions before their callback can execute', !asyncTransactionRan && /must be synchronous/i.test(String(error.message || error)) && !db.prepare('SELECT value FROM pacc_transaction_probe WHERE value = ?').get('async-should-not-run'));
  }

  const tenantRoot = path.join(WORK, 'tenant-concurrency');
  const [tenantDbA, tenantDbB] = await Promise.all([
    openUserDatabase(tenantRoot, 'tenant-same'),
    openUserDatabase(tenantRoot, 'tenant-same'),
  ]);
  check('concurrent opens for one tenant share one in-memory SQLite handle', tenantDbA === tenantDbB);
  const tenantDbAlias = await openUserDatabase(tenantRoot, 'tenant-alias');
  check('canonical-path caching shares a handle across tenant aliases for the same file', tenantDbAlias === tenantDbA);
  tenantDbA.exec('CREATE TABLE IF NOT EXISTS concurrent_probe (value TEXT NOT NULL);');
  tenantDbA.prepare('INSERT INTO concurrent_probe(value) VALUES (?)').run('persisted once');
  closeUserDatabase('tenant-same');
  const stillSharedDb = await openRawDatabase(path.join(tenantRoot, 'data', DB_FILE_NAME));
  check('closing one tenant alias does not evict a database handle still used by another alias', stillSharedDb === tenantDbA);
  closeUserDatabase('tenant-alias');
  const tenantDbReopened = await openUserDatabase(tenantRoot, 'tenant-same');
  check('closing/reopening a tenant database reloads the last atomic disk image', tenantDbReopened !== tenantDbA && tenantDbReopened.prepare('SELECT value FROM concurrent_probe').get()?.value === 'persisted once');
  closeUserDatabase('tenant-same');

  const { SettingsService } = require(`${root}/main/services/SettingsService.js`);
  const { testAiConnection, chatCompletion, AI_CONNECTION_PROBE_MAX_TOKENS } = require(`${root}/main/services/AiProviderClient.js`);
  const { resolveAiEndpoint, chatCompletionsUrl, AI_PROVIDER_LABELS, AI_BASE_URL_PRESETS, CURATED_GEMINI_MODELS, ollamaTagsUrl } =
    require(`${root}/shared/aiProviders.js`);

  const settingsService = new SettingsService();
  const baseSettings = settingsService.getSettings();
  const { LlmClientService } = require(`${root}/main/services/LlmClientService.js`);
  const llm = new LlmClientService(settingsService);
  const withAi = (patch) => ({ ...baseSettings, ai: { ...baseSettings.ai, ...patch } });
  check('new installs default LLM attempts to 180 seconds', baseSettings.aiTimeoutMs === 180_000);

  /* ── 1. catalogue & labels ────────────────────────────────────────────── */
  check('provider dropdown offers Gemini', AI_PROVIDER_LABELS.gemini === 'Google Gemini API');
  check(
    'provider dropdown offers the OpenAI-compatible gateway',
    AI_PROVIDER_LABELS['openai-compatible'] === 'OpenAI / Compatible API (OpenRouter, Groq, Custom)'
  );
  check('provider dropdown offers Ollama', AI_PROVIDER_LABELS.ollama === 'Ollama (Local)');
  check(
    'quick-fill presets cover OpenRouter, Groq, NVIDIA NIM and OpenAI',
    ['OpenRouter', 'Groq', 'NVIDIA NIM', 'OpenAI'].every((label) => AI_BASE_URL_PRESETS.map((p) => p.label).includes(label))
  );

  /* ── 2. URL construction & persistence ────────────────────────────────── */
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

  const saved = settingsService.saveSettings(
    withAi({ provider: 'openai-compatible', model: 'test-model', baseUrl: `${base}/v1///`, analysisEnabled: true, healingEnabled: true })
  );
  check('saveSettings persists the Base URL with trailing slashes removed', saved.ai.baseUrl === `${base}/v1`);
  check('saveSettings mirrors the Base URL into AppSettings.aiBaseUrl', saved.aiBaseUrl === `${base}/v1`);
  check('provider id stays canonical after a round-trip', saved.ai.provider === 'openai-compatible');
  const timeoutSaved = settingsService.saveSettings({ ...saved, aiTimeoutMs: 240_000 });
  check('settings.aiTimeoutMs persists and round-trips', timeoutSaved.aiTimeoutMs === 240_000);

  const dbFile = path.join(WORK, 'data', 'data', DB_FILE_NAME);
  check(`the database file is named ${DB_FILE_NAME}`, DB_FILE_NAME === 'control-center.db' && fs.existsSync(dbFile));
  const dbBytes = fs.readFileSync(dbFile);
  check('settings are flushed to disk synchronously (blob present in the file)', dbBytes.includes(Buffer.from('main_settings')));
  check('non-secret AI settings are mirrored as individual rows', ['ai_provider', 'ai_base_url', 'ai_model'].every((key) => dbBytes.includes(Buffer.from(key))));
  check('the persisted blob contains the resolved provider + Base URL', dbBytes.includes(Buffer.from(`${base}/v1`)));
  check(
    'mirror rows survive a corrupt settings blob',
    (() => {
      db.prepare(`UPDATE app_settings SET value = '{not-json' WHERE key = 'main_settings'`).run();
      const recovered = settingsService.getSettings();
      const ok = recovered.ai.provider === 'openai-compatible' && recovered.ai.baseUrl === `${base}/v1`;
      settingsService.saveSettings(saved); // restore a valid blob
      return ok;
    })()
  );

  /* ── 3. per-provider credential storage ───────────────────────────────── */
  const credentialsPath = path.join(WORK, 'data', 'credentials.enc.json');
  settingsService.saveApiKey('sk-or-v1-0123456789abcdef89ab', 'openai-compatible');
  check('credentials are written to credentials.enc.json', fs.existsSync(credentialsPath));
  const credRaw = fs.readFileSync(credentialsPath, 'utf-8');
  check('the raw key is never written in plaintext', !credRaw.includes('sk-or-v1-0123456789abcdef89ab'));
  check('the credential file is encrypted (cipher + scheme recorded)', /"cipher":/.test(credRaw) && /"scheme":/.test(credRaw));
  check('credential files are owner-only on POSIX hosts', process.platform === 'win32' || (fs.statSync(credentialsPath).mode & 0o777) === 0o600);

  const status = settingsService.getCredentialStatus('openai-compatible');
  check('getCredentialStatus reports a stored key', status.hasKey === true);
  check('the masked hint follows sk-or-••••••••89ab', status.maskedHint === 'sk-or-••••••••89ab');
  check('status exposes the credentials path (no key)', status.storagePath === credentialsPath && status.storagePath.length > 0);
  check('status exposes the userData root', status.userDataPath === path.join(WORK, 'data'));
  check('status never contains the raw key', !JSON.stringify(status).includes('0123456789abcdef'));

  check('credentials are isolated per provider', settingsService.getCredentialStatus('gemini').hasKey === false);
  check('getApiKey is provider-scoped', settingsService.getApiKey('gemini') === null);
  check('getApiKey returns the decrypted key in the main process only', settingsService.getApiKey('openai-compatible') === 'sk-or-v1-0123456789abcdef89ab');
  check('settings reflect the stored credential for the active provider', settingsService.getSettings().ai.apiKeyConfigured === true);

  const removed = settingsService.clearCredential('openai-compatible');
  check('clearCredential removes the stored key', removed.hasKey === false && !fs.readFileSync(credentialsPath, 'utf-8').includes('sk-or-v1-0123456789abcdef89ab'));
  settingsService.saveApiKey('sk-local-test-key', 'openai-compatible'); // restore for the probes below
  const profileBeforeProviderChange = settingsService.getSettings();
  const oldProfileId = profileBeforeProviderChange.activeAiProfileId;
  const geminiSettings = settingsService.saveSettings({
    ...profileBeforeProviderChange,
    aiBaseUrl: '',
    ai: { ...profileBeforeProviderChange.ai, provider: 'gemini', model: 'gemini-2.5-flash', baseUrl: '', endpoint: '' },
  });
  check('global provider changes create a new saved profile without reusing the old provider key', geminiSettings.activeAiProfileId !== oldProfileId && geminiSettings.ai.provider === 'gemini' && geminiSettings.ai.apiKeyConfigured === false && settingsService.getApiKey('gemini') === null);
  const restoredOpenAiSettings = settingsService.saveSettings({
    ...geminiSettings,
    aiBaseUrl: `${base}/v1`,
    ai: { ...geminiSettings.ai, provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/v1`, endpoint: `${base}/v1` },
  });
  check('switching back restores a profile bound to the destination provider only', restoredOpenAiSettings.ai.provider === 'openai-compatible' && restoredOpenAiSettings.activeAiProfileId !== geminiSettings.activeAiProfileId && settingsService.getApiKey('openai-compatible') === 'sk-local-test-key');

  /* ── 4. connection probe against the local gateway ────────────────────── */
  settingsService.saveSettings(withAi({ provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/v1` }));
  requests.length = 0;
  const ok = await testAiConnection(settingsService.getSettings().ai, settingsService.getApiKey());
  check('the probe succeeds against a reachable gateway', ok.ok === true);
  check('the probe reports the latency', Number.isFinite(ok.latencyMs) && /in \d+ ms/.test(ok.message));
  const probeCall = requests[0] || {};
  check('the probe uses a 128-token budget (not 1)', AI_CONNECTION_PROBE_MAX_TOKENS === 128 && probeCall.body?.max_tokens === 128);
  check('the probe sends one user message and the configured model', (probeCall.body?.messages || []).length === 1 && probeCall.body?.model === 'openrouter/free');
  check('the probe sends Authorization: Bearer <key>', probeCall.authorization === 'Bearer sk-local-test-key');
  check('the success message names the model that actually answered', /served-model-1/.test(ok.message) && ok.resolvedModel === 'served-model-1');

  /* ── 5. HTTP 200 with an error body (OpenRouter upstream failure) ─────── */
  settingsService.saveSettings(withAi({ provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/inband/v1` }));
  const inBand = await testAiConnection(settingsService.getSettings().ai, settingsService.getApiKey());
  check('an in-band { error } body is reported as a failure', inBand.ok === false);
  check('the provider’s exact error message is surfaced', /Upstream provider returned 503 \(model overloaded\)/.test(inBand.message));

  /* ── 6. reasoning-only responses ──────────────────────────────────────── */
  settingsService.saveSettings(withAi({ provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/reasoning/v1` }));
  const reasoning = await testAiConnection(settingsService.getSettings().ai, settingsService.getApiKey());
  check('a reasoning-only reply (content empty) counts as connected', reasoning.ok === true);
  check('the resolved OpenRouter model id is shown', reasoning.resolvedModel === 'meta-llama/llama-3.3-70b-instruct' && /meta-llama\/llama-3\.3-70b-instruct/.test(reasoning.message));
  const reasoningChat = await chatCompletion({
    settings: { ...settingsService.getSettings().ai, baseUrl: `${base}/reasoning/v1` },
    apiKey: 'sk-local-test-key',
    user: 'ping',
    maxTokens: 128,
  });
  check('chatCompletion accepts message.reasoning when content is empty', reasoningChat.text === 'internal chain of thought' && reasoningChat.resolvedModel === 'meta-llama/llama-3.3-70b-instruct');

  /* ── 7. configurable attempt timeout, one retry, and SSE deltas ───────── */
  for (const status of [429, 502, 503]) {
    const basePath = `/retry-${status}/v1`;
    const baseUrl = `${base}${basePath}`;
    retryCounts.clear();
    const current = settingsService.getSettings();
    settingsService.saveSettings({ ...current, aiTimeoutMs: 5_000, ai: { ...current.ai, provider: 'openai-compatible', model: 'openrouter/free', baseUrl, endpoint: baseUrl } });
    const retries = [];
    const retried = await llm.callConfiguredLlm({ userPrompt: 'retry me', onRetry: (detail) => retries.push(detail) });
    const key = `${basePath}/chat/completions`;
    check(`HTTP ${status} receives exactly one automatic retry`, retried.text === `recovered-${status}` && retryCounts.get(key) === 2 && retries.length === 1 && retries[0].status === status);
  }

  retryCounts.clear();
  const currentTimeoutSettings = settingsService.getSettings();
  settingsService.saveSettings({ ...currentTimeoutSettings, aiTimeoutMs: 1_000, ai: { ...currentTimeoutSettings.ai, provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/slow-timeout/v1`, endpoint: `${base}/slow-timeout/v1` } });
  const timeoutRetries = [];
  const timedRecovery = await llm.callConfiguredLlm({ userPrompt: 'slow once', onRetry: (detail) => timeoutRetries.push(detail) });
  check('settings.aiTimeoutMs aborts a slow attempt and retries it once', timedRecovery.text === 'timeout-recovered' && retryCounts.get('/slow-timeout/v1/chat/completions') === 2 && timeoutRetries.length === 1 && timeoutRetries[0].timeout);

  const streamSettings = settingsService.getSettings();
  settingsService.saveSettings({ ...streamSettings, aiTimeoutMs: 5_000, ai: { ...streamSettings.ai, provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/stream/v1`, endpoint: `${base}/stream/v1` } });
  const streamedChunks = [];
  const streamed = await llm.callConfiguredLlm({
    userPrompt: 'stream me',
    onTokenChunk: (chunk, meta) => streamedChunks.push({ chunk, attempt: meta.attempt }),
  });
  check('onTokenChunk opts in to SSE and forwards incremental text', streamed.text === 'hello' && streamedChunks.map((item) => item.chunk).join('') === 'hello' && streamedChunks.every((item) => item.attempt === 1));
  check('streamed usage/model metadata is returned', streamed.completionTokens === 2 && streamed.resolvedModel === 'served-stream-model' && requests.some((request) => request.url === '/stream/v1/chat/completions' && request.body.stream === true));

  /* ── 8. token-limit exhaustion is explained ───────────────────────────── */
  const empty = await testAiConnection({ ...settingsService.getSettings().ai, baseUrl: `${base}/empty/v1` }, 'sk-local-test-key');
  check('an empty completion at the token limit is explained', empty.ok === false && /token limit/.test(empty.message));

  /* ── 8. rejection / offline / unreachable ─────────────────────────────── */
  settingsService.saveSettings(withAi({ provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/unauthorized/v1` }));
  const bad = await testAiConnection(settingsService.getSettings().ai, settingsService.getApiKey());
  check('a 401 is reported as a failure with the status', bad.ok === false && bad.status === 401 && /API key rejected/.test(bad.message));

  requests.length = 0;
  const noKey = await testAiConnection({ ...settingsService.getSettings().ai, baseUrl: `${base}/v1` }, null);
  check('missing API key fails fast without a request', noKey.ok === false && requests.length === 0);

  const offline = await testAiConnection({ provider: 'heuristic_offline', model: '', baseUrl: '', endpoint: '' }, null);
  check('the offline engine is reported honestly', offline.ok === false && /Offline Engine/.test(offline.message));

  const dead = await testAiConnection({ provider: 'openai-compatible', model: 'x', baseUrl: 'http://127.0.0.1:1/v1', endpoint: '' }, 'sk-x', 3000);
  check('an unreachable gateway fails with a network message', dead.ok === false && /Could not reach|No response within/.test(dead.message));

  /* ── 9. live model discovery ──────────────────────────────────────────── */
  settingsService.saveSettings(withAi({ provider: 'openai-compatible', model: 'openrouter/free', baseUrl: `${base}/v1` }));
  const live = await settingsService.listProviderModels('openai-compatible', `${base}/v1`);
  check('the compatible catalogue is fetched live', live.source === 'live' && live.models.length === 4);
  check('free variants are sorted to the top', /:free$/.test(live.models[0].id) && /:free$/.test(live.models[1].id));
  check('free models carry the free flag', live.models[0].free === true && live.models[2].free !== true);
  check('the configured model is present in the catalogue', live.models.some((m) => m.id === 'anthropic/claude-sonnet-4'));
  check('the /models request carries the stored key', requests.some((r) => r.method === 'GET' && r.url === '/v1/models' && r.authorization === 'Bearer sk-local-test-key'));

  const gemini = await settingsService.listProviderModels('gemini');
  check('Gemini without a key falls back to the curated catalogue', gemini.fallback === true && gemini.source === 'curated');
  check(
    'the curated Gemini list includes gemini-3.1-pro-preview',
    CURATED_GEMINI_MODELS.includes('gemini-3.1-pro-preview') && gemini.models.some((m) => m.id === 'gemini-3.1-pro-preview')
  );

  const ollama = await settingsService.listProviderModels('ollama', `${base}/v1`);
  check('Ollama /api/tags is queried next to /v1', ollamaTagsUrl(`${base}/v1`) === `${base}/api/tags`);
  check('Ollama models are mapped from models[].name', ollama.source === 'live' && ollama.models.map((m) => m.id).includes('qwen2.5-coder:14b'));

  const unreachable = await settingsService.listProviderModels('openai-compatible', 'http://127.0.0.1:1/v1');
  check('an unreachable gateway degrades to a curated catalogue with a warning', unreachable.fallback === true && Boolean(unreachable.warning) && unreachable.models.length > 0);

  /* ── 10. named encrypted profiles and one-shot provider fallback ──────── */
  const primary = settingsService.saveAiProfile({
    name: 'Primary overloaded', provider: 'openai-compatible', model: 'profile-primary-model',
    baseUrl: `${base}/profile-active/v1`, apiKey: 'sk-primary-profile-secret',
  });
  settingsService.activateAiProfile(primary.id);
  const fallback = settingsService.saveAiProfile({
    name: 'Backup gateway', provider: 'openai-compatible', model: 'profile-backup-model',
    baseUrl: `${base}/profile-fallback/v1`, apiKey: 'sk-fallback-profile-secret', fallback: true,
  });
  const profiles = settingsService.listAiProfiles();
  const profileCredentialFile = fs.readFileSync(credentialsPath, 'utf8');
  check('saved profiles have stable names, active/fallback roles, and masked-only renderer data', profiles.some((profile) => profile.id === primary.id && profile.active && profile.hasApiKey) && profiles.some((profile) => profile.id === fallback.id && profile.fallback && profile.hasApiKey) && !JSON.stringify(profiles).includes('sk-primary-profile-secret') && !JSON.stringify(profiles).includes('sk-fallback-profile-secret'));
  check('profile credentials are encrypted at rest and absent from the profile metadata database', !profileCredentialFile.includes('sk-primary-profile-secret') && !profileCredentialFile.includes('sk-fallback-profile-secret') && !JSON.stringify(db.prepare('SELECT * FROM ai_profiles').all()).includes('sk-primary-profile-secret') && !JSON.stringify(db.prepare('SELECT * FROM ai_profiles').all()).includes('sk-fallback-profile-secret'));
  check('the active profile supplies its own key and the configured fallback is resolved separately', settingsService.getSettings().activeAiProfileId === primary.id && settingsService.getApiKey('openai-compatible') === 'sk-primary-profile-secret' && settingsService.getFallbackAiProfile(primary.id)?.id === fallback.id && settingsService.getFallbackAiProfile(primary.id)?.apiKey === 'sk-fallback-profile-secret');

  retryCounts.clear();
  requests.length = 0;
  const fallbackRetries = [];
  const fallbackResult = await llm.callConfiguredLlm({ userPrompt: 'use the saved fallback', onRetry: (detail) => fallbackRetries.push(detail) });
  const activePath = '/profile-active/v1/chat/completions';
  const fallbackPath = '/profile-fallback/v1/chat/completions';
  const activeCalls = requests.filter((request) => request.url === activePath);
  const fallbackCalls = requests.filter((request) => request.url === fallbackPath);
  check('HTTP 429 retries the active profile once, then calls the saved fallback exactly once', fallbackResult.text === 'fallback-profile-backup-model' && fallbackResult.model === 'profile-backup-model' && retryCounts.get(activePath) === 2 && activeCalls.length === 2 && fallbackCalls.length === 1 && fallbackRetries.length === 2);
  check('fallback routing uses the independent encrypted key and records the fallback model', activeCalls.every((request) => request.authorization === 'Bearer sk-primary-profile-secret') && fallbackCalls[0]?.authorization === 'Bearer sk-fallback-profile-secret' && fallbackResult.resolvedModel === 'fallback-served-model');

  const changedProvider = settingsService.saveAiProfile({
    id: fallback.id, name: fallback.name, provider: 'gemini', model: 'gemini-2.5-flash', baseUrl: '', fallback: true,
  });
  check('editing a profile to a different provider never reuses that profile’s old API key', changedProvider.hasApiKey === false && settingsService.getFallbackAiProfile(primary.id)?.apiKey === null);
  const afterActiveDelete = settingsService.deleteAiProfile(primary.id);
  check('deleting the active saved profile activates the configured fallback', afterActiveDelete.some((profile) => profile.id === fallback.id && profile.active));
  for (const profile of afterActiveDelete.filter((item) => item.id !== fallback.id)) settingsService.deleteAiProfile(profile.id);
  const onlyFallback = settingsService.listAiProfiles();
  check('the final-profile deletion fixture contains one saved profile', onlyFallback.length === 1 && onlyFallback[0].id === fallback.id && onlyFallback[0].active);
  const afterLastDelete = settingsService.deleteAiProfile(fallback.id);
  const activeProfileRows = db.prepare('SELECT id FROM ai_profiles WHERE is_active = 1').all();
  check('deleting the last saved profile creates exactly one active replacement', afterLastDelete.length === 1 && activeProfileRows.length === 1 && afterLastDelete[0].id === activeProfileRows[0].id);

  /* ── 11. storage info ─────────────────────────────────────────────────── */
  const info = settingsService.getStorageInfo();
  check('storage info reports the control-center.db path', info.databaseFile === 'control-center.db' && info.databasePath.endsWith(DB_FILE_NAME));
  check('storage info reports the credentials file', info.credentialsPath.endsWith('credentials.enc.json'));
  check('storage info reports the userData root', info.userDataPath === path.join(WORK, 'data'));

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
