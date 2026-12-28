/**
 * Agent pipeline verification — deterministic mocks, no browser or third-party provider required.
 *
 *   Failure Intelligence remains scoped to the NEWEST execution batch.
 *   Agent Hub contracts, provider inheritance, grounded healer patches and report exports.
 *   Patch backup/validation/rollback, application-defect handling, and local download routes.
 *
 * Run with `npm run verify:agents` (builds first).
 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'pacc-agents-'));
process.env.PACC_DATA_DIR = path.join(WORK, 'data');
const root = path.join(__dirname, '..', '..', 'dist-electron');

const ok = [];
const fail = [];
const agentQueueAcks = [];
const check = (name, cond) => { (cond ? ok : fail).push(name); console.log(`${cond ? '✓' : '✗ FAIL'} ${name}`); };
const terminalRunStatuses = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'awaiting_approval', 'applied', 'rejected']);
const waitForAgentRun = async (agents, accepted, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  let latest = accepted;
  while (Date.now() < deadline) {
    latest = agents.getRun(accepted.projectId, accepted.runId);
    if (terminalRunStatuses.has(latest.status)) return latest;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Agent run ${accepted.runId} did not finish within ${timeoutMs} ms (last status: ${latest.status}).`);
};
const runAgentToCompletion = async (agents, start) => {
  const started = process.hrtime.bigint();
  const accepted = start();
  const ackMs = Number(process.hrtime.bigint() - started) / 1e6;
  agentQueueAcks.push({ runId: accepted.runId, status: accepted.status, ackMs });
  if (accepted.status !== 'queued') throw new Error(`Agent run ${accepted.runId} acknowledged as ${accepted.status}, expected queued.`);
  const completed = await waitForAgentRun(agents, accepted);
  return { ...completed, queueAckMs: ackMs, queueStatus: accepted.status };
};
const listZipEntries = (filePath) => {
  const archive = fs.readFileSync(filePath);
  const names = [];
  let offset = 0;
  while (offset + 30 <= archive.length && archive.readUInt32LE(offset) === 0x04034b50) {
    const flags = archive.readUInt16LE(offset + 6);
    const method = archive.readUInt16LE(offset + 8);
    const compressedSize = archive.readUInt32LE(offset + 18);
    const uncompressedSize = archive.readUInt32LE(offset + 22);
    const nameLength = archive.readUInt16LE(offset + 26);
    const extraLength = archive.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (flags & 0x0008 || dataEnd > archive.length) throw new Error('Malformed healer ZIP local-file entry.');
    const name = archive.subarray(nameStart, nameStart + nameLength).toString('utf8');
    const compressed = archive.subarray(dataStart, dataEnd);
    const contents = method === 8 ? zlib.inflateRawSync(compressed) : compressed;
    if (![0, 8].includes(method) || contents.length !== uncompressedSize) throw new Error(`Invalid healer ZIP entry: ${name}`);
    names.push(name);
    offset = dataEnd;
  }
  if (!names.length) throw new Error('Healing report bundle is not a readable ZIP archive.');
  return names;
};
const readZipEntry = (filePath, wantedName) => {
  const archive = fs.readFileSync(filePath);
  let offset = 0;
  while (offset + 30 <= archive.length && archive.readUInt32LE(offset) === 0x04034b50) {
    const method = archive.readUInt16LE(offset + 8);
    const compressedSize = archive.readUInt32LE(offset + 18);
    const nameLength = archive.readUInt16LE(offset + 26);
    const extraLength = archive.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    const name = archive.subarray(nameStart, nameStart + nameLength).toString('utf8');
    if (name === wantedName) {
      const data = archive.subarray(dataStart, dataEnd);
      return method === 8 ? zlib.inflateRawSync(data) : data;
    }
    offset = dataEnd;
  }
  return null;
};

(async () => {
  const { initDb, getDb } = require(`${root}/main/database/db.js`);
  await initDb();
  const db = getDb();
  const now = new Date().toISOString();

  // project fixture on disk
  const proj = path.join(WORK, 'proj');
    fs.mkdirSync(`${proj}/tests`, { recursive: true });
  fs.mkdirSync(`${proj}/pages`, { recursive: true });
  fs.mkdirSync(`${proj}/helpers`, { recursive: true });
  fs.writeFileSync(`${proj}/helpers/cartActions.ts`, `import { CHECKOUT_LABEL } from './labels';\nexport const CART_CHECKOUT_LABEL = CHECKOUT_LABEL;\n`);
  fs.writeFileSync(`${proj}/helpers/labels.ts`, `export const CHECKOUT_LABEL = 'Checkout';\nexport const TRANSITIVE_HELPER_EVIDENCE = 'transitive helper source was loaded';\n`);
  fs.writeFileSync(`${proj}/pages/CartPage.ts`, `import { Locator, Page } from '@playwright/test';\nimport { CART_CHECKOUT_LABEL } from '../helpers/cartActions';\n\nexport class CartPage {\n  readonly page: Page;\n  readonly checkoutButton: Locator;\n\n  constructor(page: Page) {\n    this.page = page;\n    this.checkoutButton = page.getByRole('button', { name: CART_CHECKOUT_LABEL });\n  }\n\n  async open() {\n    await this.page.goto('/cart');\n  }\n\n  async goToCheckout() {\n    await this.checkoutButton.click();\n  }\n}\n`);
  fs.writeFileSync(`${proj}/tests/cart.spec.ts`, `import { test, expect } from '@playwright/test';\nimport { CartPage } from '../pages/CartPage';\n\ntest('user can reach checkout', { tag: ['@smoke', '@regression'] }, async ({ page, cartPage }: any) => {\n  await cartPage.open();\n  await cartPage.goToCheckout();\n  await expect(page).toHaveURL(/checkout/);\n});\n`);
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


  const { AgentOrchestratorService } = require(`${root}/main/services/AgentOrchestratorService.js`);
  const agents = new AgentOrchestratorService(settings);
  agents.ensureContracts(proj);
  const hub = agents.hubState('p1');
  const roles = ['explorer','analyst','planner','generator','reviewer','triager','healer','optimizer'];
  check('all eight contracts are scaffolded under .pacc/agents', roles.every((r) => fs.existsSync(path.join(proj, '.pacc/agents', `${r}.md`))));
  const explorerMd = fs.readFileSync(path.join(proj, '.pacc/agents/explorer.md'), 'utf8');
  check('contract carries the five mandated sections', ['## Role & Objective','## Input Contract','## Strict Guardrails','## Output JSON Schema','## Learned Project Memory'].every((s) => explorerMd.includes(s)));
  check('hub state exposes contract metadata without Markdown bodies or absolute paths', hub.contracts.length === 8 && hub.contracts.every((c) => c.role && c.title && c.relativePath && !Object.hasOwn(c, 'markdown') && !Object.hasOwn(c, 'absolutePath')));
  check('hub state exposes resolved agent configs separately', Object.keys(hub.configs).length === 8 && hub.configs.explorer.provider);
  const staleStartedAt = new Date().toISOString();
  const staleRun = { runId: 'AGENT-STALE-RECOVERY', projectId: 'p1', kind: 'single', roles: ['planner'], steps: [{ index: 0, role: 'planner', title: 'Planner', status: 'running', summary: '' }], status: 'running', startedAt: staleStartedAt, input: 'stale run fixture', pipelineStages: [{ id: 'grounding', status: 'running', startedAt: staleStartedAt }] };
  db.prepare(`INSERT OR REPLACE INTO agent_runs (id, project_id, kind, roles, status, input, started_at, finished_at, result_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(staleRun.runId, 'p1', staleRun.kind, JSON.stringify(staleRun.roles), staleRun.status, staleRun.input, staleStartedAt, null, JSON.stringify(staleRun), staleStartedAt);
  const interruptedCount = agents.interruptStaleRuns();
  const recoveredRun = agents.getRun('p1', staleRun.runId);
  check('startup stale-run recovery marks queued/running work interrupted and terminalizes stages', interruptedCount === 1 && recoveredRun.status === 'interrupted' && recoveredRun.steps[0].status === 'cancelled' && recoveredRun.pipelineStages[0].status === 'cancelled');
  const openedExplorerContract = agents.getContract('p1', 'explorer');
  check('opening one contract returns its Markdown on demand', openedExplorerContract.markdown.includes('## Role & Objective') && openedExplorerContract.role === 'explorer');
  const healerContractPath = path.join(proj, '.pacc/agents/healer.md');
  const healerContract = fs.readFileSync(healerContractPath, 'utf8');
  check('Elite v3 healer contract includes its forensic decision matrix and safe patch rules', ['## Elite v3 Specialist Mandate', '## Forensic Decision Matrix (Elite v3)', 'application_defect', 'stale_locator', 'strict_mode_collision', 'timing_sync', 'navigation_state', 'waitForTimeout', '{ force: true }'].every((term) => healerContract.includes(term)));
  fs.writeFileSync(healerContractPath, '# Legacy healer contract\nCustom rules that need replacement.\n');
  const resetHealerContract = agents.resetContract('p1', 'healer');
  check('reset contract restores the Elite v3 healer baseline for an existing project', resetHealerContract.markdown.includes('## Forensic Decision Matrix (Elite v3)') && resetHealerContract.markdown.includes('strict_mode_collision') && !resetHealerContract.markdown.includes('Legacy healer contract') && fs.readFileSync(healerContractPath, 'utf8') === resetHealerContract.markdown);
  const explorerContractPath = path.join(proj, '.pacc/agents/explorer.md');
  fs.writeFileSync(explorerContractPath, explorerMd.replace('## Learned Project Memory', '## Learned Project Memory\n\n- Keep checkout fixture storage isolated.'));
  const contractUpgrade = await agents.upgradeAllContracts('p1');
  check('Upgrade All Contracts writes Elite v3 baselines for all eight roles', contractUpgrade.upgraded === 8 && roles.every((role) => fs.readFileSync(path.join(proj, '.pacc/agents', `${role}.md`), 'utf8').includes('## Elite v3 Specialist Mandate')));
  check('bulk contract upgrade preserves learned project memory', fs.readFileSync(explorerContractPath, 'utf8').includes('- Keep checkout fixture storage isolated.'));
  const tierConfigs = agents.getAgentConfigs().configs;
  check(
    'fast/frontier tier suggestions still differ by role',
    tierConfigs.triager.suggestedModel !== tierConfigs.generator.suggestedModel &&
      /flash/.test(tierConfigs.triager.suggestedModel) &&
      /pro/.test(tierConfigs.generator.suggestedModel)
  );

  const noFailureHeal = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'healer', input: 'heal latest batch' }, () => {}));
  const noFailureOutput = noFailureHeal.steps[0].output || {};
  const noFailureQueueAck = agentQueueAcks.find((ack) => ack.runId === noFailureHeal.runId);
  check('runAgent acknowledges a persisted queued run in under 50 ms', noFailureHeal.queueStatus === 'queued' && noFailureHeal.queueAckMs < 50 && noFailureQueueAck?.status === 'queued' && noFailureQueueAck.ackMs < 50);
  check('healer short-circuits on the latest passed batch with the required summary', noFailureHeal.status === 'completed' && noFailureOutput.summary === 'Latest execution passed (0 failures to heal)' && (noFailureOutput.cases || []).length === 0);
  check('no-failure healer still reports a passing structured selfCritique', noFailureOutput.selfCritique?.passed === true && noFailureOutput.selfCritique.checks.length > 0);
  check('no-failure healer run still writes its audit PDF and report bundle', !!noFailureOutput.reportArtifacts && fs.existsSync(path.join(process.env.PACC_DATA_DIR, 'healing-reports', noFailureHeal.runId, noFailureOutput.reportArtifacts.pdfFileName)) && fs.existsSync(path.join(process.env.PACC_DATA_DIR, 'healing-reports', noFailureHeal.runId, noFailureOutput.reportArtifacts.bundleFileName)));

  // newest batch fails once
  insBatch.run('RUN-NEW2', 'p1', 'latest suite rerun', 'full', 'staging', '["chromium"]', null, 'completed', 4, 3, 1, 0, 0, 0, '2026-11-21T10:00:00.000Z', '2026-11-21T10:02:00.000Z', 120000, '', '');
  insFail.run('f-new', 'r-new', 'RUN-NEW2', 'p1', 'current checkout', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'staging', 'strict mode', '', 'Locator Issue', 'Automation defect', 'ambiguous locator', 0.9, '[]', 'heal', 1, 0, '2026-11-21T10:01:00.000Z');
  const insTestResult = db.prepare(`INSERT OR REPLACE INTO test_results (
    id,execution_id,project_id,test_id,test_title,full_title,file_path,folder_path,browser,status,duration_ms,retry,error_message,stack_trace,screenshot_path,video_path,trace_path,timestamp
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const forensicStack = ['Error: Timeout waiting for the Checkout button.', '    at CartPage.goToCheckout (pages/CartPage.ts:18:9)', ...Array.from({ length: 30 }, (_, index) => `    at Spec.frame${index} (tests/cart.spec.ts:${index + 1}:1)`), '    at node_modules/playwright/internal.js:1:1'].join('\n');
  insTestResult.run('tr-new', 'RUN-NEW2', 'p1', 'cart-checkout', 'current checkout', 'Cart > current checkout', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'failed', 1620, 0, 'Timeout waiting for the Checkout button.', forensicStack, null, null, null, '2026-11-21T10:01:00.000Z');
  const htmlReportDir = path.join(process.env.PACC_DATA_DIR, 'executions', 'RUN-NEW2', 'html-report');
  fs.mkdirSync(path.join(htmlReportDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(htmlReportDir, 'index.html'), '<!doctype html><title>Playwright report</title>');
  fs.writeFileSync(path.join(htmlReportDir, 'data', 'report.js'), 'window.reportData = true;');
  const red = fi.getFailureScope('p1');
  check('red scope returns only the newest batch failure', red.failures.length === 1 && red.failures[0].id === 'f-new');
  check('older-batch failure never leaks into the latest scope', !red.failures.some((f) => f.id === 'f-old'));

  const single = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'explorer', input: 'map the cart flow' }, () => {}));
  check('offline single-agent run completes honestly', single.status === 'completed' && single.steps[0].provider === 'heuristic_offline' && single.steps[0].model === 'deterministic-project-analysis');
  check('all offline role outputs include a passing structured selfCritique', single.steps[0].output?.selfCritique?.passed === true && single.steps[0].output.selfCritique.checks.length > 0);
  check('offline pipeline records Grounding → Reasoning → Self-Critique → Verification → Report', ['grounding', 'reasoning', 'self_critique', 'verification', 'report'].every((id) => single.pipelineStages?.find((stage) => stage.id === id)?.status === 'completed'));
  check('explorer output names real project files', JSON.stringify(single.steps[0].output || {}).includes('tests/cart.spec.ts'));
  check('run is persisted to .pacc/runs', fs.existsSync(path.join(proj, '.pacc/runs', `${single.runId}.json`)));

  const chain = await runAgentToCompletion(agents, () => agents.runWorkflow({ projectId: 'p1', roles: ['triager','healer','reviewer'], input: 'recover the latest failing batch' }, () => {}));
  check('chained workflow runs all three roles in order', chain.steps.length === 3 && chain.roles.join(',') === 'triager,healer,reviewer');
  check('handoff context reaches downstream agents', chain.steps.every((s) => s.status === 'done'));
  const triagedTitles = (chain.steps[0].output?.groups || []).flatMap((group) => group.testTitles || []);
  check('triager uses latest-batch test_results rather than stale failure-analysis rows', String(chain.steps[0].output?.summary || '').includes('RUN-NEW2') && triagedTitles.includes('current checkout') && !triagedTitles.includes('stale checkout'));

  const gen = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'generator', input: 'add a coupon spec' }, () => {}));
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
  let signalAbortRequestStarted;
  const abortRequestStarted = new Promise((resolve) => { signalAbortRequestStarted = resolve; });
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
        const streamReply = (obj) => {
          const text = JSON.stringify(obj);
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          for (let offset = 0; offset < text.length; offset += 37) {
            const chunk = text.slice(offset, offset + 37);
            res.write(`data: ${JSON.stringify({ model: payload.model, choices: [{ index: 0, delta: { content: chunk } }] })}\n\n`);
          }
          res.write(`data: ${JSON.stringify({ model: payload.model, choices: [], usage: { completion_tokens: Math.ceil(text.length / 4) } })}\n\n`);
          res.end('data: [DONE]\n\n');
        };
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
                message: { role: 'assistant', content: '', reasoning: JSON.stringify({ findings: [], verdict: 'approve', summary: 'reasoned answer', confidence: 0.7, selfCritique: { passed: true, checks: ['evidence reviewed'], issuesFound: [], correctionsMade: [] } }) },
                finish_reason: 'stop',
              },
            ],
          });
        }
        const allMessages = (payload.messages || []).map((message) => String(message.content || '')).join('\n');
        const userMessage = (payload.messages || []).find((message) => message.role === 'user')?.content || '';
        if (userMessage.includes('SELF-CRITIQUE PASS')) {
          const candidateMarker = '## Candidate JSON to audit\n';
          const candidateStart = userMessage.indexOf(candidateMarker) + candidateMarker.length;
          const candidateEnd = userMessage.indexOf('\n\n## Required output schema', candidateStart);
          if (candidateStart < candidateMarker.length || candidateEnd < 0) throw new Error('Self-critique fixture could not locate its candidate JSON.');
          const candidate = JSON.parse(userMessage.slice(candidateStart, candidateEnd));
          candidate.selfCritique = { passed: true, checks: ['grounded evidence reviewed', 'role guardrails audited'], issuesFound: [], correctionsMade: [] };
          return streamReply(candidate);
        }
        if (allMessages.includes('abort this mission now')) {
          signalAbortRequestStarted?.();
          setTimeout(() => { if (!res.destroyed) jsonReply({ summary: 'This response should be aborted.', confidence: 0.5 }); }, 500);
          return;
        }
        if (allMessages.includes('Principal Autonomous Self-Healing Architect')) {
          const marker = '## Grounded latest-batch failure evidence (JSON)\n';
          const begin = userMessage.indexOf(marker);
          const end = userMessage.indexOf('\n## Project context', begin + marker.length);
          const evidence = JSON.parse(userMessage.slice(begin + marker.length, end));
          const cases = evidence.failedTests.map((failed) => {
            const source = evidence.specFileContents.find((file) => file.specFilePath === failed.specFilePath);
            const isApplicationDefect = /application defect/i.test(failed.title);
            const originalSnippet = source?.contents.includes('await cart.goToCheckout();')
              ? 'await cart.goToCheckout();'
              : source?.contents.split('\n').find((line) => line.includes('goToCheckout'))?.trim() || '';
            const proposedOriginalSnippet = evidence.batchMetadata.id === 'RUN-NEW3'
              ? originalSnippet.replace('await ', 'await   ')
              : originalSnippet;
            return {
              testTitle: failed.title,
              specFile: failed.specFilePath,
              classification: isApplicationDefect ? 'application_defect' : 'automation_script_issue',
              issueType: isApplicationDefect ? null : 'stale_locator',
              rootCause: isApplicationDefect ? 'The payment service returned a product-side 503.' : 'The checkout action uses a stale automation step.',
              applicationDefectDetails: isApplicationDefect ? 'The application returned HTTP 503 for checkout.' : null,
              // Simulate a model that violates the report-only rule. The server must discard these
              // edit fields for product defects before they can reach the patch/validation pipeline.
              targetFile: failed.specFilePath,
              originalSnippet: proposedOriginalSnippet,
              replacementSnippet: `${proposedOriginalSnippet} // ${isApplicationDefect ? 'model-suggested unsafe edit' : 'healer-validated'}`,
              explanation: isApplicationDefect ? 'Escalate the application failure; test code remains unchanged.' : 'Updated the failing automation action without removing assertions.',
            };
          });
          const hasApplicationDefect = cases.some((entry) => entry.classification === 'application_defect');
          const hasAutomationIssue = cases.some((entry) => entry.classification === 'automation_script_issue');
          return streamReply({
            batchId: evidence.batchMetadata.id,
            overallVerdict: hasApplicationDefect && hasAutomationIssue ? 'mixed' : hasApplicationDefect ? 'application_defect' : 'automation_healed',
            summary: hasApplicationDefect ? 'The latest batch includes a product defect requiring product follow-up.' : 'Replaced the grounded checkout action and validated the affected spec.',
            confidence: 0.95,
            cases,
          });
        }
        if (userMessage.includes('DETERMINISTIC COMPILER CORRECTION')) {
          return jsonReply({
            files: [{ path: 'tests/generated.spec.ts', content: 'export const generated: string = "syntax fixed";\n', explanation: 'Corrected the deterministic TypeScript syntax diagnostic.' }],
            summary: 'Compiler-corrected generated spec.', confidence: 0.9,
            selfCritique: { passed: true, checks: ['compiler diagnostic fixed', 'role guardrails retained'], issuesFound: [], correctionsMade: ['replaced the invalid initializer'] },
          });
        }
        if (userMessage.includes('PACC transpile syntax fixture')) {
          return jsonReply({
            files: [{ path: 'tests/generated.spec.ts', content: 'export const generated = ;\n', explanation: 'Synthetic syntax-error fixture.' }],
            summary: 'Generated fixture for compiler correction.', confidence: 0.8,
            selfCritique: { passed: true, checks: ['grounded test output shape checked'], issuesFound: [], correctionsMade: [] },
          });
        }
        if (req.url.startsWith('/reviewer')) {
          return jsonReply({ findings: [], verdict: 'approve', summary: 'reviewed by the gateway', confidence: 0.8, selfCritique: { passed: true, checks: ['diff reviewed'], issuesFound: [], correctionsMade: [] } });
        }
        return jsonReply({ summary: 'global answer', confidence: 0.6, files: [], selfCritique: { passed: true, checks: ['grounded evidence checked'], issuesFound: [], correctionsMade: [] } });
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
  const inheritedRun = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'planner', input: 'plan it' }, () => {}));
  const inheritedCall = llmRequests[llmRequests.length - 1] || {};
  check('an agent run inherits the global model', inheritedCall.body?.model === 'global-model-x');
  check('an agent run hits the global Base URL', inheritedCall.url === '/v1/chat/completions');
  check('an agent run uses the encrypted credential', inheritedCall.authorization === 'Bearer sk-agent-test');
  check('the inherited run completes against the gateway', inheritedRun.status === 'completed' && inheritedRun.steps[0].provider === 'openai-compatible' && inheritedRun.steps[0].model === 'global-model-x');

  const overridden = agents.saveAgentOverride('generator', { model: 'override-model-y' });
  check('saveAgentOverride pins only the chosen role', overridden.configs.generator.inherited === false && overridden.configs.generator.effectiveModel === 'override-model-y');
  check('the other agents keep inheriting the global model', overridden.configs.reviewer.inherited === true && overridden.configs.reviewer.effectiveModel === 'global-model-x');
  llmRequests.length = 0;
  const overrideRun = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'generator', input: 'write the spec' }, () => {}));
  check('an overridden agent calls its own model', llmRequests[llmRequests.length - 1]?.body?.model === 'override-model-y');
  check('the override run still uses the global gateway + key', llmRequests[llmRequests.length - 1]?.authorization === 'Bearer sk-agent-test');
  check('the override is reflected on the run step', overrideRun.steps[0].model === 'override-model-y');

  llmRequests.length = 0;
  const compilerRun = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'generator', input: 'PACC transpile syntax fixture' }, () => {}));
  const correctionRequests = llmRequests.filter((request) => (request.body?.messages || []).some((message) => String(message.content || '').includes('DETERMINISTIC COMPILER CORRECTION')));
  check('generator TypeScript is checked with ts.transpileModule and gets exactly one diagnostic-driven correction pass', compilerRun.status === 'awaiting_approval' && correctionRequests.length === 1 && compilerRun.steps[0].fileChanges?.[0]?.proposedCode.includes('syntax fixed') && compilerRun.pipelineStages?.find((stage) => stage.id === 'verification')?.status === 'completed');
  check('compiler correction prompt includes TypeScript diagnostics and preserves selfCritique', /TS\d+/.test(String(correctionRequests[0]?.body?.messages?.find((message) => message.role === 'user')?.content || '')) && compilerRun.steps[0].output?.selfCritique?.passed === true);

  const reset = agents.saveAgentOverride('generator', { provider: 'inherit', model: 'inherit' });
  check('"Inherit Global Settings" clears the override', reset.configs.generator.inherited === true && reset.configs.generator.effectiveModel === 'global-model-x');

  // A chained pipeline shows each role using its own resolved config.
  agents.saveAgentOverride('triager', { model: 'openrouter/free' });
  llmRequests.length = 0;
  const chainRun = await runAgentToCompletion(agents, () => agents.runWorkflow({ projectId: 'p1', roles: ['triager', 'reviewer'], input: 'recover' }, () => {}));
  const models = llmRequests.map((r) => r.body?.model);
  check('a chain mixes overridden and inherited models per role across reasoning and critique passes', models[0] === 'openrouter/free' && models[1] === 'openrouter/free' && models[2] === 'global-model-x' && models[3] === 'global-model-x');
  check('the chain completes with both agents', chainRun.steps.length === 2 && chainRun.steps.every((s) => s.status === 'done'));
  agents.saveAgentOverride('triager', { provider: 'inherit', model: 'inherit' });

  let cancelledRunId = '';
  const abortingRun = agents.runSingle({ projectId: 'p1', role: 'planner', input: 'abort this mission now' }, (channel, payload) => {
    if (channel === 'agent:progress-event' && payload.phase === 'queued') cancelledRunId = payload.runId;
  });
  await abortRequestStarted;
  const abortResult = agents.cancelAgentRun('p1', cancelledRunId);
  const cancelledRun = await waitForAgentRun(agents, abortingRun);
  check('active agent runs can be cancelled during a provider request', abortingRun.status === 'queued' && abortResult.ok && cancelledRun.status === 'cancelled' && cancelledRun.steps[0].status === 'cancelled');

  // Targeted validation is isolated behind a deterministic npx shim; the LLM is a local mock gateway.
  const fakeBin = path.join(WORK, 'fake-bin');
  fs.mkdirSync(fakeBin, { recursive: true });
  const fakeNpx = path.join(fakeBin, process.platform === 'win32' ? 'npx.cmd' : 'npx');
  fs.writeFileSync(fakeNpx, process.platform === 'win32'
    ? '@echo off\r\necho Synthetic Playwright validation output\r\necho %*>>%PACC_NPX_ARGS_FILE%\r\nexit /b %PACC_FAKE_NPX_EXIT_CODE%\r\n'
    : '#!/usr/bin/env node\nconst fs = require("fs");\nfs.appendFileSync(process.env.PACC_NPX_ARGS_FILE, process.argv.slice(2).join(" ") + "\\n");\nconsole.log("Synthetic Playwright validation output");\nif (process.env.PACC_FAKE_NPX_EXIT_CODE === "1") console.error("Synthetic Playwright failure log");\nprocess.exit(Number(process.env.PACC_FAKE_NPX_EXIT_CODE || 0));\n');
  fs.chmodSync(fakeNpx, 0o755);
  process.env.PATH = `${fakeBin}${path.delimiter}${process.env.PATH || ''}`;
  process.env.PACC_NPX_ARGS_FILE = path.join(WORK, 'npx-args.log');
  process.env.PACC_FAKE_NPX_EXIT_CODE = '0';

  llmRequests.length = 0;
  const successfulAgentEvents = [];
  const successfulHeal = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'healer', input: 'heal latest checkout failure' }, (channel, payload) => successfulAgentEvents.push({ channel, payload })));
  const successfulHealingOutput = successfulHeal.steps[0].output || {};
  const successfulCase = successfulHealingOutput.cases?.[0] || {};
  const successfulHealerRequest = llmRequests.find((request) => (request.body?.messages || []).some((message) => String(message.content || '').includes('Grounded latest-batch failure evidence')));
  const healerPrompt = successfulHealerRequest?.body?.messages?.find((message) => message.role === 'user')?.content || '';
  const healerEvidenceMarker = '## Grounded latest-batch failure evidence (JSON)\n';
  const healerEvidenceStart = healerPrompt.indexOf(healerEvidenceMarker) + healerEvidenceMarker.length;
  const healerEvidenceEnd = healerPrompt.indexOf('\n## Project context', healerEvidenceStart);
  let parsedHealerEvidence = null;
  try {
    if (healerEvidenceStart >= healerEvidenceMarker.length && healerEvidenceEnd > healerEvidenceStart) {
      parsedHealerEvidence = JSON.parse(healerPrompt.slice(healerEvidenceStart, healerEvidenceEnd));
    }
  } catch { /* the assertion below reports a malformed/truncated JSON evidence block */ }
  const firstHealerFailure = parsedHealerEvidence?.failedTests?.[0];
  check('healer LLM prompt includes complete structured latest-batch error, stack and test metadata', healerPrompt.length <= 12_000 && parsedHealerEvidence?.batchMetadata?.id === 'RUN-NEW2' && firstHealerFailure?.error?.startsWith('Timeout waiting for the Checkout button') && firstHealerFailure?.stack?.includes('at CartPage.goToCheckout') && firstHealerFailure?.duration === 1620);
  check('healer prompt is compact: failing test block plus only referenced Page Object methods', /"specFileContents"/.test(healerPrompt) && /"pageObjectContents"/.test(healerPrompt) && /export class CartPage/.test(healerPrompt) && /async goToCheckout/.test(healerPrompt) && /async open/.test(healerPrompt) && !/transitive helper source was loaded/.test(healerPrompt));
  check('healer keeps at most the top 25 relevant stack frames and filters node_modules', (healerPrompt.match(/at (?:CartPage|Spec\.frame)/g) || []).length === 25 && !/node_modules\/playwright\/internal/.test(healerPrompt));
  const completedStages = ['inspect', 'diagnose', 'patch', 'validate', 'report'];
  check('healer mission records all five granular stages with completion and duration', completedStages.every((id) => successfulHeal.missionStages?.find((stage) => stage.id === id)?.status === 'completed' && Number.isFinite(successfulHeal.missionStages?.find((stage) => stage.id === id)?.durationMs)));
  const stageEvents = successfulAgentEvents.filter((event) => event.channel === 'agent:progress-event' && event.payload?.stageId);
  check('five-stage status and timing updates travel over the agent progress event pathway', completedStages.every((id) => stageEvents.some((event) => event.payload.stageId === id && event.payload.stageStatus === 'completed' && Number.isFinite(event.payload.stageDurationMs))));
  const healerStreamEvents = successfulAgentEvents.filter((event) => event.channel === 'agent:stream-event').map((event) => event.payload);
  check('streamed healer output is emitted with chunk, token count, elapsed time, provider, model and attempt', healerStreamEvents.length > 1 && healerStreamEvents.every((event) => typeof event.chunk === 'string' && event.tokenCount > 0 && Number.isFinite(event.elapsedMs) && event.provider === 'openai-compatible' && event.model === 'global-model-x' && event.attempt === 1) && healerStreamEvents.map((event) => event.chunk).join('').includes('"overallVerdict"'));
  check('healer applies a grounded exact-snippet patch and targeted validation passes', successfulHeal.status === 'completed' && successfulCase.codeUpdatedInProject === true && successfulCase.validationStatus === 'PASSED' && fs.readFileSync(`${proj}/tests/cart.spec.ts`, 'utf8').includes('// healer-validated'));
  check('healer preserves spec assertions and keeps Page Object assertions out of the POM', /expect\(page\)\.toHaveURL/.test(fs.readFileSync(`${proj}/tests/cart.spec.ts`, 'utf8')) && !/\b(?:expect|assert)\s*\(/.test(fs.readFileSync(`${proj}/pages/CartPage.ts`, 'utf8')));
  check('healer creates a timestamped .bak before writing the project file', successfulCase.backupFilePath && successfulCase.backupFilePath.startsWith(path.join(proj, '.pw-control-center-backups')) && fs.existsSync(successfulCase.backupFilePath));
  check('targeted validation invokes npx playwright test with the failing spec', /playwright test tests\/cart\.spec\.ts/.test(fs.readFileSync(process.env.PACC_NPX_ARGS_FILE, 'utf8')));
  const pdfPath = path.join(process.env.PACC_DATA_DIR, 'healing-reports', successfulHeal.runId, successfulHealingOutput.reportArtifacts.pdfFileName);
  const healingPdf = fs.readFileSync(pdfPath);
  const healingPdfText = healingPdf.toString('latin1');
  check('healer report PDF includes the failed-test evidence and interactive HTML report link', !!successfulHealingOutput.reportArtifacts?.htmlReportAvailable && healingPdf.subarray(0, 5).toString() === '%PDF-' && healingPdfText.includes('Timeout waiting for the Checkout button') && healingPdfText.includes('current checkout') && healingPdfText.includes('Interactive Playwright HTML report:'));
  const bundlePath = path.join(process.env.PACC_DATA_DIR, 'healing-reports', successfulHeal.runId, successfulHealingOutput.reportArtifacts.bundleFileName);
  const bundleEntries = listZipEntries(bundlePath);
  check('healing ZIP contains a valid PDF, index.html, data directory and report assets', bundleEntries.includes('healing-analysis-RUN-NEW2.pdf') && bundleEntries.includes('html-report/index.html') && bundleEntries.includes('html-report/data/') && bundleEntries.includes('html-report/data/report.js'));

  const { LocalBridgeServer } = require(`${root}/main/server/LocalBridgeServer.js`);
  const bridge = new LocalBridgeServer(null, null, null, null, null, null, null, null, null, agents, () => null);
  bridge.start(0);
  await new Promise((resolve) => bridge.server.once('listening', resolve));
  const bridgePort = bridge.server.address().port;
  const pdfResponse = await fetch(`http://127.0.0.1:${bridgePort}/api/healing-reports/${successfulHeal.runId}/pdf`);
  const zipResponse = await fetch(`http://127.0.0.1:${bridgePort}/api/healing-reports/${successfulHeal.runId}/bundle.zip`);
  const htmlResponse = await fetch(`http://127.0.0.1:${bridgePort}/reports/RUN-NEW2/index.html`);
  check('LocalBridgeServer serves the authenticated-run PDF/ZIP endpoints and archived HTML report', pdfResponse.status === 200 && pdfResponse.headers.get('content-type') === 'application/pdf' && zipResponse.status === 200 && zipResponse.headers.get('content-type') === 'application/zip' && htmlResponse.status === 200);
  const bridgeEvents = await new Promise((resolve, reject) => {
    const request = http.get(`http://127.0.0.1:${bridgePort}/api/events`, (response) => resolve({ request, response }));
    request.on('error', reject);
  });
  let bridgeEventText = '';
  let resolveBridgeEvents;
  const bridgeEventsReceived = new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), 10_000);
    resolveBridgeEvents = () => { clearTimeout(timeout); resolve(true); };
    bridgeEvents.response.on('data', (chunk) => {
      bridgeEventText += chunk.toString('utf8');
      if (bridgeEventText.includes('"channel":"agent:progress-event"') && bridgeEventText.includes('"channel":"agent:stream-event"') && bridgeEventText.includes('"tokenCount"') && bridgeEventText.includes('"elapsedMs"')) {
        resolveBridgeEvents();
      }
    });
  });
  const bridgeRunResponse = await fetch(`http://127.0.0.1:${bridgePort}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'runAgent', args: [{ projectId: 'p1', role: 'planner', input: 'verify remote live event transport' }] }),
  });
  const bridgeRun = await bridgeRunResponse.json();
  const receivedAgentSse = await bridgeEventsReceived;
  bridgeEvents.request.destroy();
  check('remote LocalBridge SSE delivers agent progress and live token events to browser clients', bridgeRun.ok === true && receivedAgentSse && bridgeEventText.includes('"channel":"agent:progress-event"') && bridgeEventText.includes('"channel":"agent:stream-event"') && bridgeEventText.includes('"tokenCount"') && bridgeEventText.includes('"elapsedMs"'));
  await new Promise((resolve) => bridge.server.close(resolve));

  // A second newest batch makes validation fail; every applied source change must roll back.
  insBatch.run('RUN-NEW3', 'p1', 'latest timeout suite', 'full', 'staging', '["chromium"]', null, 'failed', 1, 0, 0, 0, 1, 0, '2026-11-22T10:00:00.000Z', '2026-11-22T10:02:00.000Z', 120000, '', '');
  insTestResult.run('tr-new3', 'RUN-NEW3', 'p1', 'cart-checkout-timeout', 'checkout timed out', 'Cart > checkout timed out', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'timedOut', 120000, 0, 'Test timed out after 120000ms.', 'at CartPage.goToCheckout (pages/CartPage.ts:18:9)', null, null, null, '2026-11-22T10:01:00.000Z');
  const sourceBeforeRollback = fs.readFileSync(`${proj}/tests/cart.spec.ts`, 'utf8');
  process.env.PACC_FAKE_NPX_EXIT_CODE = '1';
  const rolledBackEvents = [];
  const rolledBackHeal = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'healer', input: 'heal latest checkout timeout' }, (channel, payload) => rolledBackEvents.push({ channel, payload })));
  const rolledBackCase = rolledBackHeal.steps[0].output?.cases?.[0] || {};
  check('timedOut rows are included in latest-batch healing', rolledBackHeal.steps[0].output?.failedTests?.some((test) => test.title === 'checkout timed out' && test.duration === 120000));
  check('whitespace-normalized source snippets are uniquely matched before patching', /await {3}cartPage\.goToCheckout/.test(rolledBackCase.originalSnippet || '') && rolledBackCase.validationStatus === 'FAILED_ROLLED_BACK' && rolledBackEvents.some((event) => event.channel === 'agent:progress-event' && /whitespace-normalized grounded patch/.test(event.payload?.message || '')));
  check('failed targeted validation restores the file and marks FAILED_ROLLED_BACK', rolledBackCase.codeUpdatedInProject === false && rolledBackCase.validationStatus === 'FAILED_ROLLED_BACK' && fs.readFileSync(`${proj}/tests/cart.spec.ts`, 'utf8') === sourceBeforeRollback);
  check('validation failure log is surfaced with the automatic rollback', /Synthetic Playwright failure log/.test(rolledBackCase.validationLog || '') && rolledBackCase.backupFilePath && fs.existsSync(rolledBackCase.backupFilePath));
  check('isolated Playwright stdout and stderr are emitted live with the validate stage tag', successfulAgentEvents.some((event) => event.channel === 'agent:progress-event' && event.payload?.stageId === 'validate' && event.payload?.outputStream === 'stdout' && /Synthetic Playwright validation output/.test(event.payload.message || '')) && rolledBackEvents.some((event) => event.channel === 'agent:progress-event' && event.payload?.stageId === 'validate' && event.payload?.outputStream === 'stderr' && /Synthetic Playwright failure log/.test(event.payload.message || '')));

  // Product defects are highlighted as findings and must never trigger source writes or validation.
  insBatch.run('RUN-NEW4', 'p1', 'latest application outage', 'full', 'staging', '["chromium"]', null, 'failed', 1, 0, 1, 0, 0, 0, '2026-11-23T10:00:00.000Z', '2026-11-23T10:02:00.000Z', 120000, '', '');
  insTestResult.run('tr-new4', 'RUN-NEW4', 'p1', 'payment-api-down', 'application defect: checkout API outage', 'Cart > payment API outage', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'failed', 2100, 0, 'Checkout API returned 503.', 'at CartPage.open (pages/CartPage.ts:12:5)', null, null, null, '2026-11-23T10:01:00.000Z');
  const sourceBeforeApplicationDefect = fs.readFileSync(`${proj}/tests/cart.spec.ts`, 'utf8');
  const validationCountBeforeDefect = fs.readFileSync(process.env.PACC_NPX_ARGS_FILE, 'utf8').trim().split(/\r?\n/).filter(Boolean).length;
  const applicationDefectHeal = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'healer', input: 'classify the latest checkout outage' }, () => {}));
  const applicationDefectCase = applicationDefectHeal.steps[0].output?.cases?.[0] || {};
  const validationCountAfterDefect = fs.readFileSync(process.env.PACC_NPX_ARGS_FILE, 'utf8').trim().split(/\r?\n/).filter(Boolean).length;
  check('application defects remain prominent and never edit or validate test code', applicationDefectCase.classification === 'application_defect' && applicationDefectCase.validationStatus === 'NOT_RUN' && applicationDefectCase.codeUpdatedInProject === false && /HTTP 503/.test(applicationDefectCase.applicationDefectDetails || '') && applicationDefectCase.targetFile === '' && applicationDefectCase.originalSnippet === '' && applicationDefectCase.replacementSnippet === '' && applicationDefectHeal.steps[0].output?.overallVerdict === 'application_defect' && fs.readFileSync(`${proj}/tests/cart.spec.ts`, 'utf8') === sourceBeforeApplicationDefect && validationCountAfterDefect === validationCountBeforeDefect);
  check('application defect output includes Jira-ready subtype, exact run evidence, and expected/actual behavior', /API \/ service availability/i.test(applicationDefectCase.subtype || '') && /Checkout API returned 503/.test(applicationDefectCase.exactEvidence || '') && /expects the product to satisfy|toHaveURL/.test(applicationDefectCase.expectedBehavior || '') && /HTTP 503/.test(applicationDefectCase.actualBehavior || ''));
  const applicationDefectPdfPath = path.join(process.env.PACC_DATA_DIR, 'healing-reports', applicationDefectHeal.runId, applicationDefectHeal.steps[0].output.reportArtifacts.pdfFileName);
  const applicationDefectPdfText = fs.readFileSync(applicationDefectPdfPath).toString('latin1');
  check('application-defect PDF exports a Jira-ready defect summary', applicationDefectPdfText.includes('JIRA-READY DEFECT SUMMARY') && applicationDefectPdfText.includes('API / service availability') && applicationDefectPdfText.includes('Exact evidence from latest run:') && applicationDefectPdfText.includes('Expected behavior:') && applicationDefectPdfText.includes('Actual behavior:'));
  const applicationDefectBundlePath = path.join(process.env.PACC_DATA_DIR, 'healing-reports', applicationDefectHeal.runId, applicationDefectHeal.steps[0].output.reportArtifacts.bundleFileName);
  const jiraMarkdown = readZipEntry(applicationDefectBundlePath, 'jira-ready-defects.md')?.toString('utf8') || '';
  check('healer ZIP contains copy/paste Jira Markdown with latest-run evidence and no test-code patch', jiraMarkdown.includes('# Jira-ready application defect summary') && jiraMarkdown.includes('API / service availability') && jiraMarkdown.includes('Checkout API returned 503') && jiraMarkdown.includes('Expected behavior') && jiraMarkdown.includes('Actual behavior') && jiraMarkdown.includes('Application Defect (Test Code Preserved)'));

  // Oversized diagnostics must be clipped before they are sent to a provider, without dropping
  // the failing case identity or the latest-batch error excerpt.
  const hugeError = `Checkout API returned 503. ${'gateway error detail '.repeat(7000)}`;
  const hugeStack = ['Error: checkout response unavailable', ...Array.from({ length: 2_000 }, (_, index) => `    at CartPage.frame${index} (pages/CartPage.ts:${index + 1}:1)`)].join('\n');
  insBatch.run('RUN-NEW5', 'p1', 'latest oversized diagnostics', 'full', 'staging', '["chromium"]', null, 'failed', 1, 0, 1, 0, 0, 0, '2026-11-24T10:00:00.000Z', '2026-11-24T10:02:00.000Z', 120000, '', '');
  insTestResult.run('tr-new5', 'RUN-NEW5', 'p1', 'giant-error', 'application defect: oversized checkout evidence', 'Cart > oversized checkout evidence', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'failed', 2100, 0, hugeError, hugeStack, null, null, null, '2026-11-24T10:01:00.000Z');
  llmRequests.length = 0;
  const boundedEvidenceHeal = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'healer', input: 'classify the latest large checkout failure' }, () => {}));
  const boundedRequest = llmRequests.find((request) => (request.body?.messages || []).some((message) => String(message.content || '').includes('Grounded latest-batch failure evidence')));
  const boundedPrompt = boundedRequest?.body?.messages?.find((message) => message.role === 'user')?.content || '';
  check('healer prompt token budget bounds oversized error/stack payloads while retaining the latest case', boundedPrompt.length > 0 && boundedPrompt.length < 30_000 && boundedPrompt.includes('application defect: oversized checkout evidence') && boundedPrompt.includes('Checkout API returned 503') && boundedEvidenceHeal.steps[0].output?.batchId === 'RUN-NEW5');

  // A mixed batch must patch/validate only its automation case and keep product cases report-only.
  process.env.PACC_FAKE_NPX_EXIT_CODE = '0';
  insBatch.run('RUN-NEW6', 'p1', 'latest mixed checkout failures', 'full', 'staging', '["chromium"]', null, 'failed', 2, 0, 2, 0, 0, 0, '2026-11-25T10:00:00.000Z', '2026-11-25T10:02:00.000Z', 120000, '', '');
  insTestResult.run('tr-new6-auto', 'RUN-NEW6', 'p1', 'cart-auto', 'current checkout', 'Cart > current checkout', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'failed', 1620, 0, 'Timeout waiting for the Checkout button.', forensicStack, null, null, null, '2026-11-25T10:01:00.000Z');
  insTestResult.run('tr-new6-app', 'RUN-NEW6', 'p1', 'payment-outage', 'application defect: payment outage', 'Cart > payment outage', `${proj}/tests/cart.spec.ts`, `${proj}/tests`, 'chromium', 'failed', 2100, 0, 'Checkout API returned 503.', 'at CartPage.open (pages/CartPage.ts:12:5)', null, null, null, '2026-11-25T10:01:01.000Z');
  const validationCountBeforeMixed = fs.readFileSync(process.env.PACC_NPX_ARGS_FILE, 'utf8').trim().split(/\r?\n/).filter(Boolean).length;
  const mixedHeal = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'healer', input: 'heal the latest mixed checkout failures' }, () => {}));
  const mixedOutput = mixedHeal.steps[0].output || {};
  const mixedAppCase = mixedOutput.cases?.find((entry) => entry.classification === 'application_defect') || {};
  const mixedAutomationCase = mixedOutput.cases?.find((entry) => entry.classification === 'automation_script_issue') || {};
  const validationCountAfterMixed = fs.readFileSync(process.env.PACC_NPX_ARGS_FILE, 'utf8').trim().split(/\r?\n/).filter(Boolean).length;
  check('mixed healer verdict is derived from both classifications', mixedOutput.overallVerdict === 'mixed' && mixedOutput.cases?.length === 2);
  check('mixed application-defect case remains report-only while automation is validated', mixedAppCase.validationStatus === 'NOT_RUN' && mixedAppCase.codeUpdatedInProject === false && mixedAppCase.targetFile === '' && mixedAutomationCase.validationStatus === 'PASSED' && mixedAutomationCase.codeUpdatedInProject === true && validationCountAfterMixed === validationCountBeforeMixed + 1);

  // Reasoning-only replies must survive the agent JSON parser.
  settingsService.saveSettings({ ...settingsService.getSettings(), ai: { ...settingsService.getSettings().ai, baseUrl: `${gwBase.replace(/\/v1$/, '')}/reasoning/v1` } });
  const reasoningRun = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'reviewer', input: 'review' }, () => {}));
  check('reasoning-only content is accepted inside a pipeline', reasoningRun.status === 'completed' && reasoningRun.steps[0].summary === 'reasoned answer');
  check('the resolved OpenRouter model is recorded on the step', reasoningRun.steps[0].model === 'meta-llama/llama-3.3-70b-instruct');

  // OpenRouter-style HTTP 200 error bodies surface as the step failure reason.
  settingsService.saveSettings({ ...settingsService.getSettings(), ai: { ...settingsService.getSettings().ai, baseUrl: `${gwBase.replace(/\/v1$/, '')}/inband/v1` } });
  const inBandRun = await runAgentToCompletion(agents, () => agents.runSingle({ projectId: 'p1', role: 'reviewer', input: 'review' }, () => {}));
  const inBandError = inBandRun.steps[0]?.error || '';
  check('an in-band gateway error is persisted on the failed background run', inBandRun.status === 'failed' && /Upstream provider returned 503/.test(inBandError));

  gateway.server.close();

  fs.rmSync(WORK, { recursive: true, force: true });
  console.log('')
  console.log(fail.length === 0 ? `FAILURE SCOPE + AGENT HUB: ALL CHECKS PASSED (${ok.length})` : `FAILURE SCOPE + AGENT HUB: ${fail.length} FAILURE(S)`);
  for (const name of fail) console.log(`  - ${name}`);
  process.exit(fail.length === 0 ? 0 : 1);
})().catch((e) => { console.error('AGENT E2E HARNESS ERROR:', (e && e.stack) || e); process.exit(1); });
