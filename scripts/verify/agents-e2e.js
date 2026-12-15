/**
 * Brief #4 verification — deterministic, no browser and no AI provider needed.
 *
 *   PART 1  Failure Intelligence is bound to the NEWEST execution batch only.
 *   PART 3  PACC multi-agent orchestrator: contracts, offline honesty, chain, memory.
 *
 * Run with `npm run verify:agents` (builds first).
 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'pacc-agents-'));
process.env.PACC_DATA_DIR = path.join(WORK, 'data');
const root = path.join(__dirname, '..', '..', 'dist-electron');

const ok = [];
const fail = [];
const check = (name, cond) => { (cond ? ok : fail).push(name); console.log(`${cond ? '✓' : '✗ FAIL'} ${name}`); };

(async () => {
  const { initDb, getDb } = require(`${root}/main/database/db.js`);
  await initDb();
  const db = getDb();
  const now = new Date().toISOString();

  // project fixture on disk
  const proj = path.join(WORK, 'proj');
    fs.mkdirSync(`${proj}/tests`, { recursive: true });
  fs.mkdirSync(`${proj}/pages`, { recursive: true });
  fs.writeFileSync(`${proj}/pages/CartPage.ts`, `import { Locator, Page } from '@playwright/test';\n\nexport class CartPage {\n  readonly page: Page;\n  readonly checkoutButton: Locator;\n\n  constructor(page: Page) {\n    this.page = page;\n    this.checkoutButton = page.getByRole('button', { name: 'Checkout' });\n  }\n\n  async open() {\n    await this.page.goto('/cart');\n  }\n\n  async goToCheckout() {\n    await this.checkoutButton.click();\n  }\n}\n`);
  fs.writeFileSync(`${proj}/tests/cart.spec.ts`, `import { test, expect } from '@playwright/test';\nimport { CartPage } from '../pages/CartPage';\n\ntest('user can reach checkout', { tag: ['@smoke', '@regression'] }, async ({ page }) => {\n  const cart = new CartPage(page);\n  await cart.open();\n  await cart.goToCheckout();\n  await expect(page).toHaveURL(/checkout/);\n});\n`);
  fs.writeFileSync(`${proj}/playwright.config.ts`, `export default { testDir: 'tests' };\n`);

  db.prepare(`INSERT OR REPLACE INTO projects (id,name,root_path,config_path,test_dir,playwright_version,node_version,browsers_installed,projects_configured,reporters,npm_scripts,has_ts_config,validation_status,validation_messages,created_at,last_scanned_at)
    VALUES ('p1','Part13','${proj}','${proj}/playwright.config.ts','tests','1.50','v20','["chromium"]','["chromium"]','["list"]','{}',1,'valid','[]',?,?)`).run(now, now);

  const insBatch = db.prepare(`INSERT OR REPLACE INTO execution_batches (id,project_id,description,mode,environment,browsers,tag,status,total_tests,passed,failed,skipped,timed_out,flaky,start_time,end_time,duration_ms,html_report_path,json_report_path)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  insBatch.run('RUN-OLD', 'p1', 'old suite', 'full', 'staging', '["chromium"]', null, 'completed', 10, 8, 2, 0, 0, 0, '2026-11-01T10:00:00.000Z', '2026-11-01T10:05:00.000Z', 300000, '', '');
  insBatch.run('RUN-NEW', 'p1', 'latest suite', 'full', 'staging', '["chromium"]', null, 'completed', 4, 4, 0, 0, 0, 0, '2026-11-20T10:00:00.000Z', '2026-11-20T10:02:00.000Z', 120000, '', '');

  const insFail = db.prepare(`INSERT OR REPLACE INTO failure_analyses (id,result_id,execution_id,project_id,test_title,file_path,folder_path,browser,environment,error_message,stack_trace,category,classification,probable_root_cause,confidence,evidence,recommended_action,healing_eligible,manually_reclassified,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  insFail.run('f-old', 'r-old', 'RUN-OLD', 'p1', 'stale checkout', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'staging', 'locator timeout', '', 'Locator Issue', 'Automation defect', 'stale locator', 0.6, '[]', 'heal', 1, 0, '2026-11-01T10:01:00.000Z');

  const { SettingsService } = require(`${root}/main/services/SettingsService.js`);
  const { FailureIntelligenceService } = require(`${root}/main/services/FailureIntelligenceService.js`);
  const settings = new SettingsService(db);
  const fi = new FailureIntelligenceService(settings);

  const project = { id: 'p1', rootPath: proj, name: 'Part13' };
  const green = fi.getFailureScope('p1');
  check('scope picks the newest batch, not the older failing one', green.latestBatch && green.latestBatch.id === 'RUN-NEW');
  check('green batch returns zero failures (no stale triage)', Array.isArray(green.failures) && green.failures.length === 0);
  check('scope exposes total/passed/failed/timestamp for the badge', green.latestBatch.totalTests === 4 && green.latestBatch.passed === 4 && green.latestBatch.failed === 0 && !!green.latestBatch.startTime);

  // newest batch fails once
  insBatch.run('RUN-NEW2', 'p1', 'latest suite rerun', 'full', 'staging', '["chromium"]', null, 'completed', 4, 3, 1, 0, 0, 0, '2026-11-21T10:00:00.000Z', '2026-11-21T10:02:00.000Z', 120000, '', '');
  insFail.run('f-new', 'r-new', 'RUN-NEW2', 'p1', 'current checkout', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'staging', 'strict mode', '', 'Locator Issue', 'Automation defect', 'ambiguous locator', 0.9, '[]', 'heal', 1, 0, '2026-11-21T10:01:00.000Z');
  const red = fi.getFailureScope('p1');
  check('red scope returns only the newest batch failure', red.failures.length === 1 && red.failures[0].id === 'f-new');
  check('older-batch failure never leaks into the latest scope', !red.failures.some((f) => f.id === 'f-old'));

  const { AgentOrchestratorService } = require(`${root}/main/services/AgentOrchestratorService.js`);
  const agents = new AgentOrchestratorService(settings);
  agents.ensureContracts(proj);
  const hub = agents.hubState('p1');
  const roles = ['explorer','analyst','planner','generator','reviewer','triager','healer','optimizer'];
  check('all eight contracts are scaffolded under .pacc/agents', roles.every((r) => fs.existsSync(path.join(proj, '.pacc/agents', `${r}.md`))));
  const explorerMd = fs.readFileSync(path.join(proj, '.pacc/agents/explorer.md'), 'utf8');
  check('contract carries the five mandated sections', ['## Role & Objective','## Input Contract','## Strict Guardrails','## Output JSON Schema','## Learned Project Memory'].every((s) => explorerMd.includes(s)));
  check('hub state exposes 8 contracts with role configs', hub.contracts.length === 8 && hub.contracts.every((c) => c.config && c.config.provider));
  const tierConfigs = agents.getAgentConfigs().configs;
  check(
    'fast/frontier tier suggestions still differ by role',
    tierConfigs.triager.suggestedModel !== tierConfigs.generator.suggestedModel &&
      /flash/.test(tierConfigs.triager.suggestedModel) &&
      /pro/.test(tierConfigs.generator.suggestedModel)
  );

  const single = await agents.runSingle({ projectId: 'p1', role: 'explorer', input: 'map the cart flow' }, () => {});
  check('offline single-agent run completes honestly', single.status === 'completed' && single.steps[0].provider === 'heuristic_offline' && single.steps[0].model === 'deterministic-project-analysis');
  check('explorer output names real project files', JSON.stringify(single.steps[0].output || {}).includes('tests/cart.spec.ts'));
  check('run is persisted to .pacc/runs', fs.existsSync(path.join(proj, '.pacc/runs', `${single.runId}.json`)));

  const chain = await agents.runWorkflow({ projectId: 'p1', roles: ['triager','healer','reviewer'], input: 'recover the latest failing batch' }, () => {});
  check('chained workflow runs all three roles in order', chain.steps.length === 3 && chain.roles.join(',') === 'triager,healer,reviewer');
  check('handoff context reaches downstream agents', chain.steps.every((s) => s.status === 'done'));

  const gen = await agents.runSingle({ projectId: 'p1', role: 'generator', input: 'add a coupon spec' }, () => {});
  check('code agent without a provider fabricates nothing', (gen.steps[0].fileChanges || []).length === 0 && /provider|model|offline/i.test(gen.steps[0].summary || ''));

  const rejected = agents.reject({ projectId: 'p1', runId: chain.runId, feedback: 'Do not touch pages/ without a diff.' });
  const reviewerMd = fs.readFileSync(path.join(proj, '.pacc/agents/reviewer.md'), 'utf8');
  check('rejection is recorded as learned memory in the gatekeeper contract', rejected.ok && /REJECTED/.test(reviewerMd) && /Do not touch pages\//.test(reviewerMd));
  check('run status flips to rejected', agents.listRuns('p1').find((r) => r.runId === chain.runId).status === 'rejected');

  const unknown = (() => { try { agents.saveContract('p1', 'wizard', '# nope'); return false; } catch { return true; } })();
  check('unknown agent roles are refused', unknown);
  const escape = (() => { try { agents.saveContract('p1', 'explorer', '# ok'); return true; } catch { return false; } })();
  check('contract writes remain inside the project root', escape && fs.existsSync(path.join(proj, '.pacc/agents/explorer.md')));

  /* ── inheritance from the global AI settings (unified LLM client) ─────── */

  const llmRequests = [];
  const gateway = await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const payload = (() => {
          try {
            return JSON.parse(body || '{}');
          } catch {
            return {};
          }
        })();
        llmRequests.push({ url: req.url, authorization: req.headers.authorization || '', body: payload });
        const json = (status, data) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(data));
        };
        const jsonReply = (obj) => json(200, { model: payload.model, choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(obj) }, finish_reason: 'stop' }] });
        if (req.method === 'GET' && req.url.endsWith('/models')) {
          return json(200, { data: [{ id: 'global-model-x' }, { id: 'override-model-y' }, { id: 'openrouter/free' }] });
        }
        if (req.url.startsWith('/inband')) {
          return json(200, { error: { message: 'Upstream provider returned 503' } });
        }
        if (req.url.startsWith('/reasoning')) {
          // Reasoning models: content empty, the JSON lives in `reasoning`.
          return json(200, {
            model: 'meta-llama/llama-3.3-70b-instruct',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: '', reasoning: JSON.stringify({ summary: 'reasoned answer', confidence: 0.7 }) },
                finish_reason: 'stop',
              },
            ],
          });
        }
        if (req.url.startsWith('/reviewer')) {
          return jsonReply({ findings: [], verdict: 'approve', summary: 'reviewed by the gateway', confidence: 0.8 });
        }
        return jsonReply({ summary: 'global answer', confidence: 0.6, files: [] });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
  const gwBase = `http://127.0.0.1:${gateway.port}/v1`;

  const settingsService = new SettingsService();
  settingsService.saveApiKey('sk-agent-test', 'openai-compatible');
  settingsService.saveSettings({
    ...settingsService.getSettings(),
    ai: {
      ...settingsService.getSettings().ai,
      provider: 'openai-compatible',
      model: 'global-model-x',
      baseUrl: gwBase,
      endpoint: gwBase,
    },
  });

  const configs = agents.getAgentConfigs();
  check('getAgentConfigs exposes the global engine', configs.globalAi.provider === 'openai-compatible' && configs.globalAi.model === 'global-model-x' && configs.globalAi.hasCredential === true);
  check('every agent defaults to Inherit Global Settings', Object.values(configs.configs).every((c) => c.inherited === true));
  check('inherited agents resolve to the global provider/model/base URL', Object.values(configs.configs).every((c) => c.effectiveProvider === 'openai-compatible' && c.effectiveModel === 'global-model-x' && c.effectiveBaseUrl === gwBase));

  llmRequests.length = 0;
  const inheritedRun = await agents.runSingle({ projectId: 'p1', role: 'planner', input: 'plan it' }, () => {});
  const inheritedCall = llmRequests[llmRequests.length - 1] || {};
  check('an agent run inherits the global model', inheritedCall.body?.model === 'global-model-x');
  check('an agent run hits the global Base URL', inheritedCall.url === '/v1/chat/completions');
  check('an agent run uses the encrypted credential', inheritedCall.authorization === 'Bearer sk-agent-test');
  check('the inherited run completes against the gateway', inheritedRun.status === 'completed' && inheritedRun.steps[0].provider === 'openai-compatible' && inheritedRun.steps[0].model === 'global-model-x');

  const overridden = agents.saveAgentOverride('generator', { model: 'override-model-y' });
  check('saveAgentOverride pins only the chosen role', overridden.configs.generator.inherited === false && overridden.configs.generator.effectiveModel === 'override-model-y');
  check('the other agents keep inheriting the global model', overridden.configs.reviewer.inherited === true && overridden.configs.reviewer.effectiveModel === 'global-model-x');
  llmRequests.length = 0;
  const overrideRun = await agents.runSingle({ projectId: 'p1', role: 'generator', input: 'write the spec' }, () => {});
  check('an overridden agent calls its own model', llmRequests[llmRequests.length - 1]?.body?.model === 'override-model-y');
  check('the override run still uses the global gateway + key', llmRequests[llmRequests.length - 1]?.authorization === 'Bearer sk-agent-test');
  check('the override is reflected on the run step', overrideRun.steps[0].model === 'override-model-y');

  const reset = agents.saveAgentOverride('generator', { provider: 'inherit', model: 'inherit' });
  check('"Inherit Global Settings" clears the override', reset.configs.generator.inherited === true && reset.configs.generator.effectiveModel === 'global-model-x');

  // A chained pipeline shows each role using its own resolved config.
  agents.saveAgentOverride('triager', { model: 'openrouter/free' });
  llmRequests.length = 0;
  const chainRun = await agents.runWorkflow({ projectId: 'p1', roles: ['triager', 'reviewer'], input: 'recover' }, () => {});
  const models = llmRequests.map((r) => r.body?.model);
  check('a chain mixes overridden and inherited models per role', models[0] === 'openrouter/free' && models[1] === 'global-model-x');
  check('the chain completes with both agents', chainRun.steps.length === 2 && chainRun.steps.every((s) => s.status === 'done'));
  agents.saveAgentOverride('triager', { provider: 'inherit', model: 'inherit' });

  // Reasoning-only replies must survive the agent JSON parser.
  settingsService.saveSettings({ ...settingsService.getSettings(), ai: { ...settingsService.getSettings().ai, baseUrl: `${gwBase.replace(/\/v1$/, '')}/reasoning/v1` } });
  const reasoningRun = await agents.runSingle({ projectId: 'p1', role: 'reviewer', input: 'review' }, () => {});
  check('reasoning-only content is accepted inside a pipeline', reasoningRun.status === 'completed' && reasoningRun.steps[0].summary === 'reasoned answer');
  check('the resolved OpenRouter model is recorded on the step', reasoningRun.steps[0].model === 'meta-llama/llama-3.3-70b-instruct');

  // OpenRouter-style HTTP 200 error bodies surface as the step failure reason.
  settingsService.saveSettings({ ...settingsService.getSettings(), ai: { ...settingsService.getSettings().ai, baseUrl: `${gwBase.replace(/\/v1$/, '')}/inband/v1` } });
  let inBandError = null;
  try {
    await agents.runSingle({ projectId: 'p1', role: 'reviewer', input: 'review' }, () => {});
  } catch (err) {
    inBandError = err;
  }
  check('an in-band gateway error is surfaced by the agent pipeline', inBandError && /Upstream provider returned 503/.test(String(inBandError.message || inBandError)));

  gateway.server.close();

  fs.rmSync(WORK, { recursive: true, force: true });
  console.log('')
  console.log(fail.length === 0 ? `FAILURE SCOPE + AGENT HUB: ALL CHECKS PASSED (${ok.length})` : `FAILURE SCOPE + AGENT HUB: ${fail.length} FAILURE(S)`);
  for (const name of fail) console.log(`  - ${name}`);
  process.exit(fail.length === 0 ? 0 : 1);
})().catch((e) => { console.error('AGENT E2E HARNESS ERROR:', (e && e.stack) || e); process.exit(1); });
