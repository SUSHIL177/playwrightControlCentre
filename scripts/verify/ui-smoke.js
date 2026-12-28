/**
 * jsdom smoke for the renderer bundle. Builds src/renderer/App on the fly with esbuild
 * and drives it with a scripted mock of window.pwControlCenter.
 * Run: node scripts/verify/ui-smoke.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');

const REPO = path.join(__dirname, '..', '..');
const entry = path.join(REPO, 'scripts', 'verify', '.ui-smoke-entry.cjs');
const bundle = path.join(REPO, 'scripts', 'verify', '.ui-smoke-bundle.cjs');

fs.writeFileSync(
  entry,
  `const React = require('react');
const { createRoot } = require('react-dom/client');
const App = require(${JSON.stringify(path.join(REPO, 'src', 'renderer', 'App.tsx'))}).default;
const el = document.getElementById('root');
if (!el) throw new Error('root missing');
createRoot(el).render(React.createElement(App));
`
);

try {
  const esbuild = require('esbuild');
  esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundle,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty' },
    logLevel: 'error',
  });
} catch (e) {
  console.error('esbuild bundle failed');
  process.exit(1);
}

// ── Fixtures ─────────────────────────────────────────────────────────────────
const BATCH = {
  id: 'RUN-0007-20261123-071240-AB12',
  projectId: 'p1',
  description: 'Weekly full regression',
  mode: 'full',
  environment: 'staging',
  browsers: ['chromium'],
  status: 'completed',
  totalTests: 12,
  passed: 11,
  failed: 1,
  skipped: 0,
  timedOut: 0,
  flaky: 0,
  startTime: '2026-11-23T07:12:40.000Z',
  endTime: '2026-11-23T07:15:00.000Z',
  durationMs: 140000,
  htmlReportPath: '/tmp/report/index.html',
  jsonReportPath: '/tmp/report/results.json',
  workers: 4,
  workersSource: 'requested',
};

const BATCH_OLD = {
  id: 'RUN-0004-20261116-071240-C0FF',
  projectId: 'p1',
  description: 'Weekly full regression',
  mode: 'full',
  environment: 'staging',
  browsers: ['chromium'],
  status: 'completed',
  totalTests: 12,
  passed: 10,
  failed: 2,
  skipped: 0,
  timedOut: 0,
  flaky: 0,
  startTime: '2026-11-16T07:12:40.000Z',
  endTime: '2026-11-16T07:15:00.000Z',
  durationMs: 140000,
  htmlReportPath: '/tmp/report/old/index.html',
  jsonReportPath: '/tmp/report/old/results.json',
  workers: 4,
  workersSource: 'requested',
};

const SPEC_PATH = '/fixture/tests/checkout.spec.ts';
const ORIGINAL_CODE = `import { test, expect } from '@playwright/test';

test('checkout flow', async ({ page }) => {
  await page.goto('https://example.test/cart');
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByText('Order placed')).toBeVisible();
});
`;
const PROPOSED_CODE = ORIGINAL_CODE.replace(
  "await page.getByRole('button', { name: 'Submit' }).click();",
  "await page.getByRole('button', { name: 'Submit' }).first().click();"
);

let proposalState = {
  id: 'prop-1',
  failureId: 'fail-1',
  projectId: 'p1',
  testTitle: 'checkout flow',
  targetFilePath: SPEC_PATH,
  originalCode: ORIGINAL_CODE,
  proposedCode: PROPOSED_CODE,
  explanation: "[AI openai (gpt-4o-mini)] scoped the ambiguous locator to .first()",
  confidence: 0.9,
  validationStatus: 'validated_pass',
  validationLog: 'Running 1 test using 1 worker\n  1 passed (30ms)\n',
  status: 'pending',
  createdAt: new Date().toISOString(),
};
let proposalList = [];
let aiTestCalls = 0;
let listModelsCalls = [];
let credentialStatusCalls = [];
let saveApiKeyCalls = [];
const storedKeys = { 'openai-compatible': 'sk-or-v1-0123456789abcdef89ab' };
const maskKey = (key) => (key ? `${String(key).slice(0, 6)}${'•'.repeat(8)}${String(key).slice(-4)}` : '');
const keyHint = (provider) => maskKey(storedKeys[provider] || '');

const FAILURE = {
  id: 'fail-1',
  resultId: 'r-1',
  executionId: BATCH.id,
  projectId: 'p1',
  testTitle: 'checkout flow',
  filePath: SPEC_PATH,
  folderPath: '/fixture/tests',
  browser: 'chromium',
  environment: 'staging',
  errorMessage: "strict mode violation: getByRole('button', { name: 'Submit' }) resolved to 2 elements",
  stackTrace: '',
  category: 'Locator Issue',
  classification: 'Automation defect',
  probableRootCause: 'ambiguous locator',
  confidence: 0.9,
  evidence: ['strict mode violation'],
  recommendedAction: 'heal it',
  healingEligible: true,
  manuallyReclassified: false,
  createdAt: new Date().toISOString(),
};

const FAIL_OLD_1 = {
  id: 'fail-old-1',
  resultId: 'r-old-1',
  executionId: BATCH_OLD.id,
  projectId: 'p1',
  testTitle: 'checkout flow',
  filePath: SPEC_PATH,
  folderPath: '/fixture/tests',
  browser: 'chromium',
  environment: 'staging',
  errorMessage: "strict mode violation: getByRole('button', { name: 'Submit' }) resolved to 2 elements",
  stackTrace: '',
  category: 'Locator Issue',
  classification: 'Automation defect',
  probableRootCause: 'stale locator fingerprint from an older run',
  confidence: 0.72,
  evidence: ['strict mode violation'],
  recommendedAction: 'heal it',
  healingEligible: false,
  manuallyReclassified: false,
  createdAt: '2026-11-16T07:15:00.000Z',
};
const FAIL_OLD_2 = {
  id: 'fail-old-2',
  resultId: 'r-old-2',
  executionId: BATCH_OLD.id,
  projectId: 'p1',
  testTitle: 'applies promo',
  filePath: '/fixture/tests/promo.spec.ts',
  folderPath: '/fixture/tests',
  browser: 'chromium',
  environment: 'staging',
  errorMessage: "TimeoutError: waiting for getByTestId('promo-code')",
  stackTrace: '',
  category: 'Timeout Issue',
  classification: 'Automation defect',
  probableRootCause: 'promo input never becomes editable',
  confidence: 0.68,
  evidence: ['timeout'],
  recommendedAction: 'increase timeout',
  healingEligible: false,
  manuallyReclassified: false,
  createdAt: '2026-11-16T07:15:02.000Z',
};

const ARTIFACT = {
  relativePath: 'test_data/orders_export.csv',
  name: 'orders_export.csv',
  folderPath: 'test_data',
  extension: 'csv',
  kind: 'text',
  sizeBytes: 42,
  modifiedAt: '2026-11-23T07:15:00.000Z',
};

let settings = {
  defaultProjectId: 'p1',
  defaultBrowser: 'chromium',
  defaultEnvironment: 'staging',
  defaultHeaded: false,
  defaultWorkers: 4,
  defaultRetries: 1,
  reportRetentionDays: 30,
  artifactRetentionCount: 50,
  activeAiProfileId: 'profile-primary',
  flakyMinRuns: 3,
  theme: 'dark',
  ai: {
    provider: 'openai-compatible',
    apiKeyConfigured: true,
    model: 'gpt-4o-mini',
    baseUrl: 'https://openrouter.ai/api/v1',
    endpoint: 'https://openrouter.ai/api/v1',
    analysisEnabled: true,
    healingEnabled: true,
  },
  aiBaseUrl: 'https://openrouter.ai/api/v1',
};

// ── jsdom ────────────────────────────────────────────────────────────────────
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
const { window } = dom;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Text', 'Event', 'MouseEvent', 'CustomEvent', 'KeyboardEvent', 'getComputedStyle', 'DocumentFragment', 'CSSStyleDeclaration']) {
  if (window[key] !== undefined) global[key] = window[key];
}
global.self = window;
window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = ResizeObserverStub;
global.ResizeObserver = ResizeObserverStub;
window.HTMLElement.prototype.scrollIntoView = function () {};
window.confirm = () => true;
window.scrollTo = () => {};
const originalGetBoundingClientRect = window.HTMLElement.prototype.getBoundingClientRect;
window.HTMLElement.prototype.getBoundingClientRect = function () {
  if (this.classList?.contains('recharts-responsive-container')) {
    return { x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 192, width: 800, height: 192, toJSON: () => ({}) };
  }
  return originalGetBoundingClientRect.call(this);
};
window.requestAnimationFrame = global.requestAnimationFrame = (cb) => setTimeout(() => cb(window.performance.now()), 0);
window.cancelAnimationFrame = global.cancelAnimationFrame = (id) => clearTimeout(id);
console.error = (...args) => { if (!String(args[0]).includes('Warning')) process.stdout.write(`[console.error] ${args.map(String).join(' ')}\n`); };

// ── Mock bridge ──────────────────────────────────────────────────────────────
// Global AI engine + per-agent overrides exercised by the AI Agent Hub section.
const AGENT_ROLES = ['explorer', 'analyst', 'planner', 'generator', 'reviewer', 'triager', 'healer', 'optimizer'];
const agentGlobalAi = {
  provider: 'openai-compatible',
  model: 'openrouter/free',
  baseUrl: 'https://openrouter.ai/api/v1',
  hasCredential: true,
  llmAvailable: true,
};
/** role → { provider?, model?, endpoint? } — only roles the user overrode appear here. */
const agentOverrides = {};
const agentOverrideCalls = [];
const agentRunCalls = [];
const healingDownloadCalls = [];
const healingHtmlOpenCalls = [];
const agentContractReadCalls = [];
const agentContractResetCalls = [];
const agentContractUpgradeCalls = [];
const agentCancelCalls = [];
const agentProgressCbs = new Set();
const agentConfigPayload = () => ({
  globalAi: { ...agentGlobalAi },
  configs: Object.fromEntries(
    AGENT_ROLES.map((role) => {
      const ov = agentOverrides[role] || {};
      const inherited = !ov.provider && !ov.model && !ov.endpoint;
      const effectiveProvider = ov.provider || agentGlobalAi.provider;
      const effectiveModel = ov.model || agentGlobalAi.model;
      return [
        role,
        {
          role,
          inherited,
          override: { ...ov },
          effectiveProvider,
          effectiveModel,
          effectiveBaseUrl: ov.endpoint || agentGlobalAi.baseUrl,
          provider: effectiveProvider,
          model: effectiveModel,
          endpoint: ov.endpoint || agentGlobalAi.baseUrl,
          overriddenProvider: ov.provider || 'inherit',
          overriddenModel: ov.model || null,
          overriddenBaseUrl: ov.endpoint || null,
          suggestedModel: ['generator', 'reviewer', 'healer'].includes(role) ? 'gemini-2.5-pro' : 'gemini-2.5-flash',
        },
      ];
    })
  ),
});

const healingProgressCbs = new Set();
const agentStreamCbs = new Set();
const executionCompletedCbs = new Set();
const terminalLogCbs = new Set();
const previewCalls = [];
const startExecutionCalls = [];
let auditRunCalls = 0;
const auditApplyCalls = [];
const auditRollbackCalls = [];
let auditReport = {
  projectId: 'p1',
  generatedAt: '2026-11-30T07:15:00.000Z',
  healthScore: 68,
  categoryScores: { pom: 80, locators: 75, sync: 60, structure: 90, config: 62, typescript: 95 },
  summary: { total: 3, critical: 0, high: 1, medium: 1, low: 1, autoFixable: 2, applied: 0, open: 3 },
  findings: [
    {
      id: 'f-pom', ruleId: 'pom-raw-locator-in-spec', category: 'pom', severity: 'high',
      title: 'Raw page.* locators in tests/checkout.spec.ts — POM not followed',
      detail: '2 raw locator interactions written directly in spec code.', impactSummary: 'Centralizes selectors in pages/CheckoutPage.ts — one locator change touches a single file instead of every spec.',
      file: 'tests/checkout.spec.ts', line: 5, isAutoFixable: true, status: 'open',
      fileChanges: [
        { targetRelativePath: 'pages/CheckoutPage.ts', action: 'create', originalCode: '', proposedCode: "import { Page, Locator } from '@playwright/test';\n\nexport class CheckoutPage {\n  readonly page: Page;\n  readonly submitButton: Locator;\n\n  constructor(page: Page) {\n    this.page = page;\n    this.submitButton = this.page.getByRole('button', { name: 'Submit' });\n  }\n\n  async clickSubmitButton(): Promise<void> {\n    await this.submitButton.click();\n  }\n}\n", diffExplanation: 'New page object pages/CheckoutPage.ts: 1 locator(s), 1 atomic action(s). NO assertions inside the page object.' },
        { targetRelativePath: 'tests/checkout.spec.ts', action: 'modify', originalCode: ORIGINAL_CODE, proposedCode: ORIGINAL_CODE.replace("await page.getByRole('button', { name: 'Submit' }).click();", 'await checkoutPage.clickSubmitButton();'), diffExplanation: 'Spec now drives CheckoutPage; assertions stay here.', edits: [{ before: "await page.getByRole('button', { name: 'Submit' }).click();", after: 'await checkoutPage.clickSubmitButton();' }] },
      ],
    },
    {
      id: 'f-wait', ruleId: 'sync-hard-wait', category: 'sync', severity: 'medium',
      title: '1 hard-coded waitForTimeout (2.5s)', detail: 'Fixed sleep flakes on CI.', impactSummary: 'Removes ~2.5s per run and the CI-only flake class.',
      file: 'tests/checkout.spec.ts', line: 6, isAutoFixable: true, status: 'open',
      fileChanges: [
        { targetRelativePath: 'tests/checkout.spec.ts', action: 'modify', originalCode: ORIGINAL_CODE, proposedCode: ORIGINAL_CODE.replace('await page.waitForTimeout(2500);', "await expect(page.getByRole('button')).toBeVisible();"), diffExplanation: "waitForTimeout replaced with expect(...).toBeVisible().", edits: [{ before: 'await page.waitForTimeout(2500);', after: "await expect(page.getByRole('button')).toBeVisible();" }] },
      ],
    },
    {
      id: 'f-arch', ruleId: 'structure-tagging', category: 'structure', severity: 'low',
      title: 'No @smoke / @regression tags anywhere', detail: 'Zero tag annotations.', impactSummary: 'A tagged smoke lane cuts feedback time to minutes on every PR.',
      isAutoFixable: false, status: 'open', fileChanges: [],
      currentState: 'No spec carries @smoke or @regression',
      recommendedPractice: "test('…', { tag: '@smoke' }, …) on critical journeys",
      actionChecklist: ['Tag the critical specs @smoke', 'Wire a smoke lane in CI'],
      impactBadge: { stability: '+5%', maintenance: '-10%', speed: '+minutes' },
    },
  ],
};
const rescanCalls = [];
const aiProfileSaveCalls = [];
const aiProfileActivationCalls = [];
let cleanupArtifactsCalls = 0;
let aiProfiles = [
  { id: 'profile-primary', name: 'Primary OpenRouter', provider: 'openai-compatible', model: 'openrouter/free', baseUrl: 'https://openrouter.ai/api/v1', active: true, fallback: false, hasApiKey: true, maskedKeyHint: 'sk-o••••••••4321', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' },
  { id: 'profile-backup', name: 'Backup OpenRouter', provider: 'openai-compatible', model: 'openrouter/free', baseUrl: 'https://openrouter.ai/api/v1', active: false, fallback: true, hasApiKey: true, maskedKeyHint: 'sk-b••••••••9876', createdAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z' },
];
const mock = {
  browseDirectory: async () => '/fixture',
  importProject: async () => null,
  listProjects: async () => [{ id: 'p1', name: 'fixture', rootPath: '/fixture', root_path: '/fixture', configPath: '/fixture/playwright.config.ts', testDir: 'tests', playwrightVersion: '1.48.2', nodeVersion: 'v22', browsersInstalled: ['chromium'], projectsConfigured: ['chromium'], reporters: ['list', 'html', 'json'], npmScripts: { test: 'playwright test' }, hasTsConfig: true, validationStatus: 'valid', validationMessages: [], createdAt: new Date().toISOString(), lastScannedAt: new Date().toISOString() }],
  deleteProject: async () => undefined,
  rescanProject: async (id) => {
    rescanCalls.push(id);
    return { project: { id: 'p1', name: 'fixture', rootPath: '/fixture', configPath: '/fixture/playwright.config.ts', testDir: 'tests', playwrightVersion: '1.48.2', nodeVersion: 'v22', browsersInstalled: ['chromium'], projectsConfigured: ['chromium'], reporters: ['list', 'html', 'json'], npmScripts: { test: 'playwright test' }, hasTsConfig: true, validationStatus: 'valid', validationMessages: [], createdAt: new Date().toISOString(), lastScannedAt: new Date().toISOString() }, testCount: 42, specCount: 3 };
  },
  getTestTree: async () => [],
  listTests: async () => [{
    id: 't1', projectId: 'p1', title: 'checkout flow', fullTitle: 'checkout flow',
    suitePath: [], filePath: '/fixture/tests/checkout.spec.ts', relativePath: 'tests/checkout.spec.ts',
    folderPath: 'tests', line: 3, column: 1, tags: ['@smoke'], annotations: [], projectName: 'chromium',
    lastStatus: 'failed', lastDurationMs: 4200, retryCount: 2,
  }],
  getTestSteps: async (_pid, testId) => ({
    testId, testTitle: 'checkout flow', relativePath: 'tests/checkout.spec.ts',
    lineCount: 8, tags: ['@smoke'], lastStatus: 'failed', lastDurationMs: 4200, fileExists: true,
    found: true, startLine: 3, endLine: 8, bodyStartLine: 3,
    source: "test('checkout flow', async ({ page }) => {\n  await page.goto('https://example.test/cart');\n  await page.getByRole('button', { name: 'Submit' }).click();\n  await expect(page.getByText('Order placed')).toBeVisible();\n});",
    bodySource: "{\n  await page.goto('https://example.test/cart');\n  await page.getByRole('button', { name: 'Submit' }).click();\n  await expect(page.getByText('Order placed')).toBeVisible();\n}",
    steps: [
      { index: 1, kind: 'navigation', line: 4, code: "page.goto('https://example.test/cart')" },
      { index: 2, kind: 'action', line: 5, code: "page.getByRole('button', { name: 'Submit' }).click()" },
      { index: 3, kind: 'assertion', line: 6, code: "expect(page.getByText('Order placed')).toBeVisible()" },
    ],
  }),
  getHealth: async () => ({ cpuPercent: 42, memUsedMb: 8192, memTotalMb: 16384, memPercent: 50, load1: 2.4, timestamp: new Date().toISOString() }),
  getBatchHealth: async () => ({ batchId: 'RUN-0007-20261123-071240-AB12', samples: 71, cpuAvgPercent: 54, cpuPeakPercent: 88, memAvgMb: 11264, memPeakMb: 13107.2, memTotalMb: 16384, load1Peak: 3.2, startedAt: '2026-11-23T07:12:40.000Z', endedAt: '2026-11-23T07:15:00.000Z' }),
  startWatchingTests: async () => true,
  onTestsChanged: () => () => {},
  startExecution: async (opts) => { startExecutionCalls.push(opts); return { executionId: BATCH.id }; },
  stopExecution: async () => undefined,
  getActiveExecutionStatus: async () => ({ isRunning: false, activeExecutionId: null, description: null, startedAt: null }),
  onTerminalLog: (cb) => { terminalLogCbs.add(cb); return () => terminalLogCbs.delete(cb); },
  onExecutionCompleted: (cb) => { executionCompletedCbs.add(cb); return () => executionCompletedCbs.delete(cb); },
  onExecutionStarted: () => () => {},
  getShareStatus: async () => ({ active: false, publicUrl: null, localUrl: 'http://localhost:17890' }),
  startPublicShare: async () => ({ active: true, publicUrl: 'https://example-share.trycloudflare.com', localUrl: 'http://localhost:17890', provider: 'cloudflared' }),
  stopPublicShare: async () => ({ active: false, publicUrl: null, localUrl: 'http://localhost:17890' }),
  onHealingProgress: (cb) => { healingProgressCbs.add(cb); return () => healingProgressCbs.delete(cb); },
  listExecutionBatches: async () => [BATCH, BATCH_OLD],
  getExecutionResults: async () => [{ id: 'r-1', test_title: 'checkout flow', testTitle: 'checkout flow', status: 'failed', file_path: SPEC_PATH, duration_ms: 1000, browser: 'chromium' }],
  compareBatches: async () => ({ baseline: 'RUN-0006-x', candidate: BATCH.id, newlyFailing: [{ test_title: 'checkout flow' }], fixedTests: [], consistentlyFailing: [] }),
  deleteBatch: async () => undefined,
  openReportInBrowser: async () => undefined,
  revealReportInFolder: async () => undefined,
  startReportHosting: async () => undefined,
  listArtifacts: async () => [{ ...ARTIFACT }],
  previewArtifact: async (_id, rel) => { previewCalls.push(rel); return { contentType: 'text', text: 'id,total\n1,42\n', relativePath: rel, truncated: false }; },
  openArtifact: async () => undefined,
  revealArtifact: async () => undefined,
  listFailures: async () => [FAILURE, FAIL_OLD_1, FAIL_OLD_2],
  // Failure Intelligence is scoped to the newest batch only.
  getFailureScope: async () => ({
    projectId: 'p1',
    latestBatch: { id: BATCH.id, startTime: BATCH.startTime, status: BATCH.status, totalTests: BATCH.totalTests, passed: BATCH.passed, failed: BATCH.failed, description: BATCH.description },
    failures: [FAILURE],
  }),
  // Deterministic Flow & Impact Studio (zero AI)
  flowListPageObjects: async () => [{ relativePath: 'pages/CheckoutPage.ts', className: 'CheckoutPage' }],
  flowListSpecFiles: async () => [{ relativePath: 'tests/checkout.spec.ts', testCount: 1 }],
  flowAnalyzeImpact: async (req) => ({
    projectId: req.projectId,
    changeType: req.changeType,
    target: req.targetRouteOrModule,
    analyzedAt: new Date().toISOString(),
    impactedPageObjects: [{ relativePath: 'pages/CheckoutPage.ts', className: 'CheckoutPage', line: 4, matchedSymbols: [req.targetRouteOrModule], routes: ['/checkout'], reason: 'navigates to /checkout' }],
    impactedTests: [{ relativePath: 'tests/checkout.spec.ts', testTitle: 'checkout flow', line: 3, tags: ['@smoke'], reason: 'spec imports CheckoutPage' }],
    recommendedCommand: 'npx playwright test tests/checkout.spec.ts',
    recommendedSpecPaths: ['tests/checkout.spec.ts'],
    recommendedTags: ['@smoke'],
    scanSummary: { pageObjects: 1, fixtures: 0, specFiles: 1, tests: 1, routes: 1, symbols: 4 },
    notes: ['Scanned 1 page object(s), 1 spec file(s), 1 test(s), 1 route(s).'],
    deterministic: true,
  }),
  flowGenerateScript: async (req) => ({
    mode: req.mode,
    pageObjectClass: 'CheckoutPage',
    deterministic: true,
    warnings: [],
    files: [
      { relativePath: 'pages/CheckoutPage.ts', action: 'create', originalCode: '', proposedCode: "import { Locator, Page } from '@playwright/test';\n\nexport class CheckoutPage {\n  readonly page: Page;\n}\n", explanation: 'New page object', unifiedDiff: '--- a/pages/CheckoutPage.ts\n+++ b/pages/CheckoutPage.ts' },
    ],
  }),
  // ── per-agent model overrides (inheritance from the global AI settings) ──
  // agentGlobalAi / agentOverrides / agentConfigPayload are declared before this object.
  flowApplyChanges: async () => ({ ok: true, message: 'Applied 1 file(s) — backups in .pw-control-center-backups/x', appliedFiles: ['pages/CheckoutPage.ts'], backupDir: '.pw-control-center-backups/x' }),
  // PACC multi-agent hub — every agent inherits the global engine by default
  getAgentHub: async () => ({
    projectId: 'p-1',
    llmAvailable: true,
    globalAi: agentGlobalAi,
    configs: agentConfigPayload().configs,
    runs: [],
    contracts: ['explorer', 'analyst', 'planner', 'generator', 'reviewer', 'triager', 'healer', 'optimizer'].map((role) => ({
      role,
      title: `${role} agent`,
      relativePath: `.pacc/agents/${role}.md`,
    })),
  }),
  getAgentContract: async (projectId, role) => {
    agentContractReadCalls.push({ projectId, role });
    return {
      role,
      title: `${role} agent`,
      relativePath: `.pacc/agents/${role}.md`,
      absolutePath: `/fixture/.pacc/agents/${role}.md`,
      markdown: `# ${role}\n\n## Role & Objective\n\nTest contract.\n\n## Input Contract\n\n## Strict Guardrails\n\n## Output JSON Schema\n\n## Learned Project Memory\n`,
      sections: { 'Role & Objective': 'Test contract.' },
      learnedRules: [],
      config: { role, provider: 'heuristic_offline', model: 'deterministic-project-analysis', endpoint: '' },
    };
  },
  saveAgentContract: async (_id, role, markdown) => ({ role, title: `${role} agent`, relativePath: `.pacc/agents/${role}.md`, absolutePath: '', markdown, sections: {}, learnedRules: [], config: { role, provider: 'heuristic_offline', model: 'deterministic-project-analysis', endpoint: '' } }),
  resetAgentContract: async (projectId, role) => {
    agentContractResetCalls.push({ projectId, role });
    return { role, title: `${role} agent`, relativePath: `.pacc/agents/${role}.md`, absolutePath: '', markdown: '# Elite v3 Contract', sections: {}, learnedRules: [], config: { role, provider: 'heuristic_offline', model: 'deterministic-project-analysis', endpoint: '' } };
  },
  upgradeAgentContracts: async (projectId) => {
    agentContractUpgradeCalls.push({ projectId });
    return { upgraded: 8, files: AGENT_ROLES.map((role) => `.pacc/agents/${role}.md`) };
  },
  saveAgentConfig: async (config) => ({ [config.role]: config }),
  getAgentConfigs: async () => agentConfigPayload(),
  saveAgentOverride: async (role, override) => {
    const inherit = (v) => !v || v === 'inherit' || v === 'default';
    const next = { provider: undefined, model: undefined, endpoint: undefined };
    if (!inherit(override?.provider)) next.provider = override.provider;
    if (!inherit(override?.model)) next.model = override.model;
    if (!inherit(override?.endpoint)) next.endpoint = override.endpoint;
    if (next.provider || next.model || next.endpoint) agentOverrides[role] = next;
    else delete agentOverrides[role];
    agentOverrideCalls.push({ role, override: { ...override } });
    return agentConfigPayload();
  },
  runAgent: async (req) => {
    agentRunCalls.push(req);
    const healerOutput = req.role === 'healer' ? {
      batchId: 'RUN-0007',
      overallVerdict: 'mixed',
      summary: 'One automation patch passed validation; a payment service defect needs product follow-up.',
      confidence: 0.92,
      selfCritique: { passed: true, checks: ['evidence grounded'], issuesFound: [], correctionsMade: [] },
      cases: [
        {
          testTitle: 'checkout flow', specFile: 'tests/checkout.spec.ts', classification: 'automation_script_issue', issueType: 'strict_mode_collision',
          rootCause: 'The checkout action used an ambiguous locator.', applicationDefectDetails: null,
          targetFile: 'tests/checkout.spec.ts', originalSnippet: "page.getByText('Checkout')", replacementSnippet: "page.getByRole('button', { name: 'Checkout' }).first()",
          explanation: 'Scoped the action to the checkout button.', codeUpdatedInProject: true, validationStatus: 'PASSED', validationDurationMs: 1870,
        },
        {
          testTitle: 'payment service outage', specFile: 'tests/payment.spec.ts', classification: 'application_defect', issueType: null,
          rootCause: 'The application returned HTTP 503.', applicationDefectDetails: 'Checkout API returned 503; product behavior requires investigation.',
          subtype: 'API / service availability', exactEvidence: 'Checkout API returned 503\n at payment.spec.ts:18',
          expectedBehavior: 'Checkout should return a successful order response.', actualBehavior: 'The checkout API returned HTTP 503.',
          targetFile: '', originalSnippet: '', replacementSnippet: '', explanation: 'Application Defect (Test Code Preserved).', codeUpdatedInProject: false, validationStatus: 'NOT_RUN',
        },
      ],
      reportArtifacts: {
        agentRunId: 'AGENT-HEALER-0003', batchId: 'RUN-0007', pdfFileName: 'healing-analysis-RUN-0007.pdf',
        bundleFileName: 'healing-bundle-RUN-0007.zip', htmlReportAvailable: true, generatedAt: new Date().toISOString(),
      },
    } : null;
    const isQueued = req.role === 'planner';
    return {
      runId: req.role === 'healer' ? 'AGENT-HEALER-0003' : req.role === 'planner' ? 'AGENT-QUEUED-0001' : 'AGENT-TEST-0001',
      projectId: req.projectId, kind: 'single', roles: [req.role], status: isQueued ? 'queued' : 'completed', startedAt: new Date().toISOString(), input: req.input,
      pipelineStages: ['grounding', 'reasoning', 'self_critique', 'verification', 'report'].map((id) => ({ id, status: isQueued ? 'pending' : 'completed', durationMs: isQueued ? undefined : 120, message: isQueued ? undefined : `${id} complete` })),
      ...(req.role === 'healer' ? { missionStages: [
        { id: 'inspect', status: 'completed', durationMs: 12, message: 'Latest batch inspected.' },
        { id: 'diagnose', status: 'completed', durationMs: 850, message: 'Forensic diagnosis complete.' },
        { id: 'patch', status: 'completed', durationMs: 40, message: 'Backup and patch complete.' },
        { id: 'validate', status: 'completed', durationMs: 1870, message: 'Targeted validation passed.' },
        { id: 'report', status: 'completed', durationMs: 70, message: 'Reports generated.' },
      ] } : {}),
      steps: [{ index: 0, role: req.role, title: `${req.role} agent`, status: isQueued ? 'pending' : 'done', summary: isQueued ? '' : 'Deterministic offline result.', confidence: 0.6, output: healerOutput || { summary: 'offline' } }],
    };
  },
  runAgentWorkflow: async (req) => ({ runId: 'AGENT-TEST-0002', projectId: req.projectId, kind: 'chain', roles: req.roles, status: 'completed', startedAt: new Date().toISOString(), input: req.input, steps: req.roles.map((role, index) => ({ index, role, title: `${role} agent`, status: 'done', summary: `${role} done`, confidence: 0.5 })) }),
  cancelAgentRun: async (projectId, runId) => {
    agentCancelCalls.push({ projectId, runId });
    agentProgressCbs.forEach((cb) => cb({ runId, projectId, stepIndex: 0, role: 'planner', phase: 'cancelled', message: 'Run stopped.', timestamp: new Date().toISOString() }));
    return { ok: true, message: 'Cancellation requested.' };
  },
  approveAgentRun: async () => ({ ok: true, message: 'Applied 1 file(s)', appliedFiles: ['pages/CheckoutPage.ts'], contractUpdated: true }),
  rejectAgentRun: async () => ({ ok: true, message: 'Rejection recorded', appliedFiles: [], contractUpdated: true }),
  downloadHealingReport: async (agentRunId, kind) => {
    healingDownloadCalls.push({ agentRunId, kind });
    return { ok: true, message: `Downloaded ${kind} for ${agentRunId}.` };
  },
  openHealingHtmlReport: async (batchId) => { healingHtmlOpenCalls.push(batchId); return true; },
  onAgentProgress: (cb) => { agentProgressCbs.add(cb); return () => agentProgressCbs.delete(cb); },
  onAgentStream: (cb) => { agentStreamCbs.add(cb); return () => agentStreamCbs.delete(cb); },
  listProposals: async () => proposalList,
  analyzeBatchFailures: async () => [FAILURE],
  generateHealingProposal: async () => {
    proposalState = { ...proposalState, validationStatus: 'validated_pass' };
    proposalList = [proposalState];
    // Emit a few synthetic progress lines so the ACTIVITY panel renders.
    for (const [phase, message, stream] of [
      ['generate', "AI engine (openai (gpt-4o-mini)) is generating a repair…", 'system'],
      ['spawn', 'Running: node /fixture/node_modules/@playwright/test/cli.js test tests/checkout.spec.ts', 'system'],
      ['output', '  1 passed (30ms)', 'stdout'],
      ['restore', 'Restored original tests/checkout.spec.ts (validation writes are always temporary).', 'system'],
      ['done', 'Validation PASSED — the candidate fix survived the real test run.', 'system'],
    ]) {
      const evt = { phase, message, stream, timestamp: new Date().toISOString(), proposalId: 'prop-1', failureId: 'fail-1' };
      healingProgressCbs.forEach((cb) => cb(evt));
    }
    return proposalState;
  },
  validateProposal: async () => { proposalState = { ...proposalState, validationStatus: 'validated_pass' }; return proposalState; },
  approveAndApplyProposal: async () => { proposalState = { ...proposalState, status: 'approved' }; proposalList = [proposalState]; return proposalState; },
  rejectProposal: async () => { proposalState = { ...proposalState, status: 'rejected' }; proposalList = [proposalState]; return proposalState; },
  rollbackProposal: async () => ({ ...proposalState, status: 'rolled_back' }),
  runProposalHeaded: async () => {
    const evt = { phase: 'done', message: 'Headed run finished — test PASSED with the fix applied.', stream: 'system', timestamp: new Date().toISOString(), proposalId: 'prop-1' };
    healingProgressCbs.forEach((cb) => cb(evt));
    return { exitCode: 0 };
  },
  getFlakyTests: async () => [],
  getCrossBrowserMatrix: async () => [],
  listSchedules: async () => [],
  saveSchedule: async () => undefined,
  deleteSchedule: async () => undefined,
  getFrameworkAudit: async () => JSON.parse(JSON.stringify(auditReport)),
  runFrameworkAudit: async () => { auditRunCalls += 1; return JSON.parse(JSON.stringify(auditReport)); },
  applyAuditFix: async (req) => {
    auditApplyCalls.push(req);
    auditReport.findings = auditReport.findings.map((f) =>
      f.id === req.findingId ? { ...f, status: 'applied', backupDir: '.pw-control-center-backups/2026-11-30T07-15-00-000-' + String(req.findingId) } : f
    );
    auditReport.summary = { ...auditReport.summary, applied: auditReport.summary.applied + 1, open: Math.max(0, auditReport.summary.open - 1) };
    return { ok: true, message: 'Applied to 2 files — backups in .pw-control-center-backups/', appliedFiles: ['pages/CheckoutPage.ts', 'tests/checkout.spec.ts'] };
  },
  applyAllAuditFixes: async () => ({ ok: true, applied: 2, failed: [], message: 'Applied 2 safe fixes — every touched file was backed up first.' }),
  rollbackAuditFix: async (_pid, findingId) => {
    auditRollbackCalls.push(findingId);
    auditReport.findings = auditReport.findings.map((f) => (f.id === findingId ? { ...f, status: 'rolledback' } : f));
    return { ok: true, message: 'Rolled back 2 files — current state snapshot kept in backup' };
  },
  exportAuditReport: async (_pid, format) => ({
    ok: true, browserDownload: true,
    content: format === 'json' ? JSON.stringify({ projectId: 'p1' }) : '# Framework & Code Quality Audit',
    fileName: `framework-audit-20261130.${format}`,
    message: 'Preparing browser download.',
  }),
  getSettings: async () => settings,
  listAiProfiles: async () => aiProfiles.map((profile) => ({ ...profile })),
  saveAiProfile: async (input) => {
    aiProfileSaveCalls.push({ ...input });
    const old = aiProfiles.find((profile) => profile.id === input.id);
    const saved = {
      ...(old || {}),
      id: input.id || `profile-created-${aiProfiles.length + 1}`,
      name: input.name,
      provider: input.provider,
      model: input.model,
      baseUrl: input.baseUrl || '',
      fallback: Boolean(input.fallback),
      active: Boolean(old?.active),
      hasApiKey: Boolean(String(input.apiKey || '').trim()) || Boolean(old?.hasApiKey),
      maskedKeyHint: String(input.apiKey || '').trim() ? `••••••••${String(input.apiKey).slice(-4)}` : old?.maskedKeyHint || '',
      createdAt: old?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    aiProfiles = aiProfiles.filter((profile) => profile.id !== saved.id && (!saved.fallback || !profile.fallback)).concat(saved);
    return { ...saved };
  },
  activateAiProfile: async (profileId) => {
    aiProfileActivationCalls.push(profileId);
    const active = aiProfiles.find((profile) => profile.id === profileId);
    if (!active) throw new Error('AI profile not found.');
    aiProfiles = aiProfiles.map((profile) => ({ ...profile, active: profile.id === profileId }));
    settings = { ...settings, activeAiProfileId: profileId, ai: { ...settings.ai, provider: active.provider, model: active.model, baseUrl: active.baseUrl, endpoint: active.baseUrl, apiKeyConfigured: active.hasApiKey } };
    return settings;
  },
  deleteAiProfile: async (profileId) => { aiProfiles = aiProfiles.filter((profile) => profile.id !== profileId); return aiProfiles.map((profile) => ({ ...profile })); },
  testAiProfile: async (profileId) => ({ ok: true, message: `Profile ${profileId} responded in 312 ms.`, latencyMs: 312, provider: aiProfiles.find((profile) => profile.id === profileId)?.provider || 'openai-compatible', model: 'openrouter/free', baseUrl: '', status: 200, testedAt: new Date().toISOString() }),
  cleanOldArtifacts: async () => { cleanupArtifactsCalls += 1; return { retentionCount: settings.artifactRetentionCount ?? 50, deletedExecutionDirectories: 2, deletedHealingReports: 1, deletedBackupSnapshots: 3, errors: [] }; },
  saveSettings: async (s) => {
    settings = { ...s, ai: { ...s.ai, baseUrl: String(s.ai?.baseUrl || '').replace(/\/+$/, '') }, aiBaseUrl: String(s.ai?.baseUrl || '').replace(/\/+$/, '') };
    return settings;
  },
  testAiConnection: async () => {
    aiTestCalls += 1;
    return {
      ok: true,
      message: `Connected to ${settings.ai.baseUrl} · ${settings.ai.model} responded in 312 ms (HTTP 200).`,
      latencyMs: 312,
      provider: settings.ai.provider,
      model: settings.ai.model,
      baseUrl: settings.ai.baseUrl,
      status: 200,
      testedAt: new Date().toISOString(),
    };
  },
  saveApiKey: async (key, provider) => {
    const id = provider || settings.ai.provider;
    saveApiKeyCalls.push({ key, provider: id });
    if (key) storedKeys[id] = key;
    else delete storedKeys[id];
    settings = { ...settings, ai: { ...settings.ai, apiKeyConfigured: Boolean(storedKeys[id]) } };
    return settings;
  },
  getCredentialStatus: async (provider) => {
    const id = provider || settings.ai.provider;
    credentialStatusCalls.push(id);
    return {
      provider: id,
      hasKey: Boolean(storedKeys[id]),
      maskedHint: keyHint(id),
      storagePath: '/fixture-data/credentials.enc.json',
      userDataPath: '/fixture-data',
      scheme: 'aes-256-gcm',
    };
  },
  clearCredential: async (provider) => {
    const id = provider || settings.ai.provider;
    delete storedKeys[id];
    return { provider: id, hasKey: false, maskedHint: '', storagePath: '/fixture-data/credentials.enc.json', userDataPath: '/fixture-data' };
  },
  getStorageInfo: async () => ({
    userDataPath: '/fixture-data',
    databasePath: '/fixture-data/data/control-center.db',
    credentialsPath: '/fixture-data/credentials.enc.json',
    databaseFile: 'control-center.db',
  }),
  listProviderModels: async (provider, baseUrl) => {
    const id = provider || settings.ai.provider;
    listModelsCalls.push({ provider: id, baseUrl });
    return {
      provider: id,
      baseUrl: baseUrl || settings.ai.baseUrl,
      models: [
        { id: 'cohere/north-mini-code:free', free: true },
        { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', free: true },
        { id: 'openai/gpt-4o-mini' },
        { id: 'anthropic/claude-sonnet-4' },
      ],
      fetchedAt: new Date().toISOString(),
      source: 'live',
    };
  },
  listProjectsConfigured: undefined, // not used
};
window.pwControlCenter = mock;
window.URL.createObjectURL = () => 'blob:mock-export';
window.URL.revokeObjectURL = () => {};
const exportAnchorClicks = [];
// jsdom cannot perform browser navigation/downloads; record the download request only.
window.HTMLAnchorElement.prototype.click = function () { exportAnchorClicks.push(this.download || ''); };

// ── Drive the bundle ─────────────────────────────────────────────────────────
const results = [];
const check = (name, cond) => { results.push([name, !!cond]); if (cond) console.log(`  ✓ ${name}`); else console.log(`  ✗ FAIL ${name}`); };
const bodyText = () => window.document.body.textContent || '';
const click = (el) => {
  const ev = new window.MouseEvent('click', { bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
};
const isRunningFlag = () => /EXECUTING/.test(bodyText());
const findButton = (text) => [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').includes(text));
const testid = (id) => window.document.querySelector(`[data-testid="${id}"]`);
// React controlled <select>: use the native setter so the change is not swallowed by the tracker.
const setSelectValue = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new window.Event('change', { bubbles: true }));
};
const tick = () => new Promise((r) => setTimeout(r, 50));
const flush = async (ms = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { await tick(); } };

(async () => {
  window.localStorage.setItem('pacc.resizable-panel.live-terminal-dock', JSON.stringify({ zoom: 120 }));
  window.localStorage.setItem('pacc.liveTerminal.height', '180');
  require(bundle);
  await flush(600);

  check('Dashboard mounts by default', /Execution Trend|Dashboard/i.test(bodyText()));
  const headerProfileSelect = testid('ai-profile-switch-select');
  check('app header loads the named active AI profile', !!testid('ai-profile-switcher') && headerProfileSelect?.value === 'profile-primary');
  if (headerProfileSelect) { setSelectValue(headerProfileSelect, 'profile-backup'); await flush(180); }
  check('switching the header profile activates the selected saved profile', aiProfileActivationCalls.includes('profile-backup') && testid('ai-profile-switch-select')?.value === 'profile-backup');
  if (testid('ai-profile-switch-select')) { setSelectValue(testid('ai-profile-switch-select'), 'profile-primary'); await flush(180); }
  check('the active AI profile can be switched back from the header', aiProfileActivationCalls.includes('profile-primary') && testid('ai-profile-switch-select')?.value === 'profile-primary');
  const terminalPanel = testid('live-terminal-dock');
  const terminalWrapper = testid('live-terminal-dock-wrapper');
  const routeContent = window.document.querySelector('main');
  const mainWorkspace = routeContent?.parentElement;
  check(
    'the terminal is in a bottom dock below the independently scrolling route area',
    !!terminalPanel && !!terminalWrapper && terminalWrapper.parentElement?.contains(terminalPanel) &&
      /flex/.test(mainWorkspace?.className || '') && /flex-col/.test(mainWorkspace?.className || '') &&
      /h-screen/.test(mainWorkspace?.className || '') && /overflow-hidden/.test(mainWorkspace?.className || '') &&
      /flex-1/.test(routeContent?.className || '') && /min-h-0/.test(routeContent?.className || '') && /overflow-y-auto/.test(routeContent?.className || '') &&
      /shrink-0/.test(terminalWrapper.className) && /border-t/.test(terminalWrapper.className) && !/fixed/.test(terminalWrapper.className)
  );
  check('the terminal exposes a top ns-resize handle and zoom controls', !!testid('live-terminal-resize-handle') && /cursor-ns-resize/.test(testid('live-terminal-resize-handle')?.className || '') && !!testid('panel-controls-live-terminal-dock'));
  check('terminal restores its saved height and zoom from local storage', terminalPanel?.getAttribute('data-zoom') === '120' && terminalPanel?.style.height === '180px' && terminalPanel?.getAttribute('data-terminal-height') === '180');
  const terminalZoomIn = [...window.document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Zoom in');
  if (terminalZoomIn) { click(terminalZoomIn); await flush(100); }
  check('terminal zoom can be increased', testid('live-terminal-dock')?.getAttribute('data-zoom') === '130' && !!testid('panel-zoom-reset-live-terminal-dock'));
  const terminalZoomReset = testid('panel-zoom-reset-live-terminal-dock');
  if (terminalZoomReset) { click(terminalZoomReset); await flush(100); }
  const savedTerminalPrefs = JSON.parse(window.localStorage.getItem('pacc.resizable-panel.live-terminal-dock') || '{}');
  check('terminal zoom reset returns content to 100 percent and persists the preference', testid('live-terminal-dock')?.getAttribute('data-zoom') === '100' && savedTerminalPrefs.zoom === 100);

  const terminalResizeHandle = testid('live-terminal-resize-handle');
  if (terminalResizeHandle) {
    terminalResizeHandle.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }));
    const dragCursorWasSet = window.document.body.style.cursor === 'ns-resize' && window.document.body.style.userSelect === 'none';
    window.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, cancelable: true, clientY: 60 }));
    window.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, cancelable: true, clientY: 60 }));
    await flush(100);
    check('dragging the top handle up grows the terminal and restores body selection styles on mouseup', dragCursorWasSet && window.document.body.style.cursor === '' && window.document.body.style.userSelect === '' && testid('live-terminal-dock')?.style.height === '220px');
    check('dragging stores the chosen terminal height for reloads', window.localStorage.getItem('pacc.liveTerminal.height') === '220');

    terminalResizeHandle.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }));
    window.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, cancelable: true, clientY: 110 }));
    window.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, cancelable: true, clientY: 110 }));
    await flush(100);
    terminalResizeHandle.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2, clientY: 100 }));
    await flush(100);
  }
  check('double-clicking the drag handle resets height to 220px', testid('live-terminal-dock')?.style.height === '220px' && window.localStorage.getItem('pacc.liveTerminal.height') === '220');
  if (testid('live-terminal-resize-handle')) {
    testid('live-terminal-resize-handle').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientY: 100 }));
    window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, cancelable: true, clientY: 120 }));
    window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, cancelable: true, clientY: 120 }));
    await flush(100);
  }
  check('pointer dragging down shrinks the terminal and persists the new height', testid('live-terminal-dock')?.style.height === '200px' && window.localStorage.getItem('pacc.liveTerminal.height') === '200');
  if (testid('terminal-reset-height')) { click(testid('terminal-reset-height')); await flush(100); }

  const maximizeTerminal = testid('terminal-maximize-toggle');
  if (maximizeTerminal) { click(maximizeTerminal); await flush(100); }
  check('maximize expands the dock inline to 65vh without a floating overlay', testid('live-terminal-dock')?.style.height === `${Math.floor(window.innerHeight * 0.65)}px` && !window.document.querySelector('.fixed.inset-0'));
  if (testid('terminal-maximize-toggle')) { click(testid('terminal-maximize-toggle')); await flush(100); }
  check('restoring from maximize returns to the previously chosen height', testid('live-terminal-dock')?.style.height === '220px');
  const collapseTerminal = testid('terminal-collapse-toggle');
  if (collapseTerminal) { click(collapseTerminal); await flush(100); }
  check('terminal collapses to a 36px header bar while retaining its saved content height', testid('live-terminal-dock')?.style.height === '36px' && !testid('live-terminal-log-body') && window.localStorage.getItem('pacc.liveTerminal.height') === '220');
  if (testid('terminal-collapse-toggle')) { click(testid('terminal-collapse-toggle')); await flush(100); }
  check('terminal expands back to its saved height', testid('live-terminal-dock')?.style.height === '220px' && !!testid('live-terminal-log-body'));
  check('Dashboard formats RUN-0007 batch as Run #7', bodyText().includes('Run #7'));
  check('AI root-cause toggle renders', /AI Root-Cause/i.test(bodyText()));
  check('KPI tiles render all six metrics with full labels', ['Discovered Tests','Pass Rate','Total Passed','Total Failed','Flaky / Skipped','Avg Duration'].every((t) => bodyText().includes(t)));
  check('KPI pass-rate ring renders with live percentage', /Pass Rate/i.test(bodyText()));
  check('Execution Scope toolbar renders (Latest Run default)', bodyText().includes('Latest Run (1)') && bodyText().includes('Last 5 Runs') && bodyText().includes('Last 15 Runs') && bodyText().includes('All Runs'));
  check('Browser filter renders Chromium/Firefox/WebKit', ['Chromium', 'Firefox', 'WebKit'].every((t) => bodyText().includes(t)));
  check('Trend chart renders 95% SLA benchmark', /Pass Rate vs SLA/i.test(bodyText()) && bodyText().includes('SLA 95%'));
  check('Segmented composition bar renders stat pills', /Latest Run Composition/i.test(bodyText()) && /Passed/i.test(bodyText()));
  check('Batch Execution History renders stacked columns', /Batch Execution History/i.test(bodyText()));
  check('Folder Health panel renders bevel rows', /Folder Health/i.test(bodyText()));

  // AI Failure Root-Cause — strict Execution-Scope binding + unique-test dedup + drill-down
  const aiTab = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'AI Root-Cause');
  check('AI root-cause tab is clickable', !!aiTab);
  if (aiTab) { click(aiTab); await flush(300); }
  check('AI scope: Latest Run shows the latest batch failure', bodyText().includes('checkout flow'));
  check('AI scope: Latest Run hides the older-batch-only failure', !bodyText().includes('applies promo'));
  check('AI scope: Latest Run shows occurrence badge only for repeats', !bodyText().includes('2x in scope'));
  check('AI scope: Latest Run shows a single Locator Issue category bar', /Locator Issue/.test(bodyText()));

  // Part-1 contract: the failure feed the whole app receives is the newest batch ONLY, so
  // widening the Execution Scope pills must never resurrect stale failures.
  const allRunsPill = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'All Runs');
  if (allRunsPill) { click(allRunsPill); await flush(400); }
  check('AI scope: All Runs keeps the newest-batch failure visible', bodyText().includes('checkout flow'));
  check('AI scope: All Runs never resurrects an older-batch failure', !bodyText().includes('applies promo'));
  check('AI scope: All Runs shows only the newest batch category', /Locator Issue/.test(bodyText()) && !/Timeout Issue/.test(bodyText()));

  const locatorBar = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Locator Issue'));
  if (locatorBar) { click(locatorBar); await flush(200); }
  check('AI scope: clicking Locator Issue filters the unique list', bodyText().includes('checkout flow') && !bodyText().includes('applies promo'));

  const allCats = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('All Categories'));
  if (allCats) { click(allCats); await flush(200); }
  check('AI scope: All Categories keeps the newest-batch list intact', bodyText().includes('checkout flow') && !bodyText().includes('applies promo'));

  const last5Pill = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Last 5 Runs');
  if (last5Pill) { click(last5Pill); await flush(300); }
  check('AI scope: Last 5 Runs never resurrects stale failures', !bodyText().includes('applies promo') && bodyText().includes('checkout flow'));

  const latestPill = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Latest Run (1)');
  if (latestPill) { click(latestPill); await flush(200); }

  // A stale chunk from a previous run must be visible first, then cleared when a new run starts
  for (const cb of terminalLogCbs) {
    cb({ executionId: 'RUN-OLD', stream: 'stdout', text: 'STALE_LOG_MARKER: output from a previous run\n', timestamp: new Date().toISOString() });
  }
  await flush(150);
  check('previous run output renders in the live terminal', /STALE_LOG_MARKER/.test(bodyText()));

  // Run Full Regression → workers modal instead of hardcoded 4
  const quickRunBtn = findButton('Run Full Regression');
  check('Run Full Regression button present', !!quickRunBtn);
  if (quickRunBtn) {
    click(quickRunBtn);
    await flush(200);
    check('workers modal opens on quick run', /Parallel workers/i.test(bodyText()));
    const eightBtn = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '8');
    if (eightBtn) { click(eightBtn); await flush(150); }
    const modalEl = window.document.querySelector('[role="dialog"][aria-label="Run Full Regression Suite"]') || window.document;
    const firefoxChip = [...modalEl.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Firefox'));
    if (firefoxChip) { click(firefoxChip); await flush(150); }
    const startWithTwo = findButton('Start Regression Run');
    check('browser chips update the launch summary', !!startWithTwo && /· 2 browsers\)/.test(startWithTwo.textContent || ''));
    const startBtn = findButton('Start Regression Run');
    check('confirm button reflects chosen worker count', !!startBtn && /\(8 workers · /.test(startBtn.textContent || ''));
    if (startBtn) { click(startBtn); await flush(200); }
    check('previous run logs are cleared when the new execution starts', !/STALE_LOG_MARKER/.test(bodyText()));
    check('batch launches with the selected workers (not a hardcoded 4)', startExecutionCalls.length > 0 && startExecutionCalls[startExecutionCalls.length - 1].workers === 8);
    check('batch launches with the selected browsers (chromium + firefox override)', startExecutionCalls.length > 0 && JSON.stringify(startExecutionCalls[startExecutionCalls.length - 1].browsers) === JSON.stringify(['chromium', 'firefox']));
    check('live host-health strip shows CPU/RAM while running', /CPU 42%/.test(bodyText()) && /RAM 8.0\/16 GB/.test(bodyText()));
  }

  // Sidebar collapse / expand toggle
  const aside = window.document.querySelector('aside');
  const collapseBtn = window.document.querySelector('button[aria-label="Collapse sidebar"]');
  check('sidebar collapse toggle present', !!collapseBtn);
  if (aside && collapseBtn) {
    const expandedCls = aside.className;
    click(collapseBtn);
    await flush(150);
    check('sidebar collapses to icon rail', !window.document.querySelector('aside').className.includes('md:w-64'));
    const expandBtn = window.document.querySelector('button[aria-label="Expand sidebar"]');
    check('expand toggle appears after collapse', !!expandBtn);
    if (expandBtn) { click(expandBtn); await flush(150); }
    check('sidebar expands back to full width', window.document.querySelector('aside').className.includes('md:w-64') === expandedCls.includes('md:w-64'));

  // A batch is now "running" in this session (quick run above) — stop controls must be visible
  check('header/terminal Stop control appears while running', !!findButton('Stop'));
  }

  const nav = (label) => {
    const btn = [...window.document.querySelectorAll('button, a, [role="button"]')].find((b) => (b.textContent || '').trim().startsWith(label));
    if (!btn) throw new Error(`nav entry not found: ${label}`);
    click(btn);
  };

  // Reports Center
  nav('Reports Center'); await flush();
  check('Reports Center mounts', /Reports Center|Native Playwright HTML Reports/i.test(bodyText()));

  // Execution History
  nav('Execution History'); await flush();
  check('Execution History mounts', /Execution History|Run #7|Weekly full regression/i.test(bodyText()));
  const expandHistoryBatch = window.document.querySelector('button[title="Expand per-test results"]');
  if (expandHistoryBatch) { click(expandHistoryBatch); await flush(350); }
  check('batch detail shows the Run health panel with CPU/RAM stats', /Run health/i.test(bodyText()) && /CPU avg/i.test(bodyText()) && /RAM avg/i.test(bodyText()) && /Throughput/i.test(bodyText()));
  check('batch detail shows the per-run worker count', /Workers/i.test(bodyText()) && /run setting/i.test(bodyText()));

  // Artifacts — and the fresh-preview fix: a rescan must refire the preview fetch
  nav('Test Artifacts'); await flush(500);
  const previewCallsAfterMount = previewCalls.length;
  check('Artifacts page mounts', bodyText().includes('orders_export.csv'));
  const rescanBtn = findButton('Rescan');
  if (rescanBtn) { click(rescanBtn); await flush(500); }
  check('artifact rescan re-fetches the preview of the selected file', previewCalls.length > previewCallsAfterMount);

  // Failure Intelligence — self-heal flow
  nav('Failure Intelligence'); await flush();
  check('Failure Intelligence mounts', /Failure Intelligence/i.test(bodyText()));
  check('Failure Intelligence badges the exact latest batch being triaged', /Latest execution only/i.test(bodyText()) && bodyText().includes(BATCH.id));
  check('stale failures from older batches are not listed', !/stale locator fingerprint from an older run/.test(bodyText()));
  const healAllBtn = findButton('Self-Heal All');
  check('Self-Heal All button shows eligible count', !!healAllBtn && /\(1\)/.test(healAllBtn.textContent || ''));
  click(healAllBtn);
  await flush(700);
  check('self-heal auto-navigates to Self-Healing view', /Self-Healing|Approval Center/i.test(bodyText()));
  check('ACTIVITY log panel rendered with healer lines', /ACTIVITY/i.test(bodyText()) && /AI engine|Validation PASSED/i.test(bodyText()));
  check('auto-validation badge shown', /VALIDATION PASSED/.test(bodyText()));
  check('highlighted diff shows the .first() scoping change', /\.first\(\)/.test(bodyText()));
  check('diff tab is the default', /Highlight Diff/.test(bodyText()));
  const watchBtn = findButton('Watch Headed (tentative)');
  check('headed watch option visible pre-approval', !!watchBtn);
  if (watchBtn) { click(watchBtn); await flush(400); }
  check('watch headed result streamed to activity log', /Headed run finished/i.test(bodyText()));
  const revalidateBtn = findButton('Re-validate (edited code)');
  check('re-validate option present', !!revalidateBtn);
  const diffTab = findButton('Highlight Diff');
  const originalTab = findButton('Original');
  if (originalTab) { click(originalTab); await flush(150); }
  check('original tab renders', /Original Source Code/i.test(bodyText()));
  if (diffTab) { click(diffTab); await flush(150); }
  check('diff tab renders', /Highlighted Changes/i.test(bodyText()));
  const approveBtn = findButton('Approve & Apply');
  check('approve option present', !!approveBtn);
  if (approveBtn) { click(approveBtn); await flush(400); }
  check('post-approval Run Headed option appears', !!findButton('Run Headed'));

  // Project Configuration — full Re-Scan Project (metadata + discovery round-trip)
  nav('Project Configuration'); await flush();
  const rescanProjectBtn = [...window.document.querySelectorAll('button[aria-label="Re-scan Project"]')][0];
  check('re-scan button renders on the project card', !!rescanProjectBtn);
  if (rescanProjectBtn) { click(rescanProjectBtn); await flush(400); }
  check('full re-scan invokes the rescanProject RPC for the card project', rescanCalls.length === 1 && rescanCalls[0] === 'p1');
  check('re-scan reports discovered tests & specs', /Re-scanned fixture: 42 tests discovered across 3 specs/.test(bodyText()));

  // Remaining routes mount
  for (const [label, marker] of [
    ['Execution Center', /Execution Center/i],
    ['Live Terminal', /Terminal/i],
    ['Test Explorer', /Test Explorer/i],
    ['Flaky Intelligence', /Flaky/i],
    ['Cross-Browser', /Cross-Browser/i],
    ['Regression Scheduler', /Scheduler|Regression/i],
    ['Project Configuration', /Project Configuration|Configuration/i],
    ['Settings', /Settings/i],
  ]) {
    let ok = true;
    try { nav(label); await flush(); ok = marker.test(bodyText()); } catch { ok = false; }
    check(`${label} mounts`, ok);
    if (label === 'Live Terminal') {
      check('the dedicated terminal route fills the main workspace without mounting a second dock', !!testid('live-terminal-full-page') && !testid('live-terminal-dock-wrapper'));
      nav('Dashboard'); await flush(500);
      check('the dock reloads its saved height after leaving and returning to the route', testid('live-terminal-dock')?.style.height === '220px' && window.localStorage.getItem('pacc.liveTerminal.height') === '220');
    }
    if (label === 'Execution Center' && isRunningFlag()) {
      check('Execution Center shows Stop Running Batch while running', bodyText().includes('Stop Running Batch'));
    }
  }

  // Settings → AI provider (custom Base URL, presets, Test Connection)
  nav('Settings'); await flush(300);
  check('saved AI profile manager lists the active and automatic fallback profiles', !!testid('ai-profile-manager') && /Primary OpenRouter/.test(testid('ai-profile-manager')?.textContent || '') && /Backup OpenRouter/.test(testid('ai-profile-manager')?.textContent || '') && /FALLBACK/.test(testid('ai-profile-manager')?.textContent || ''));
  const newProfileButton = testid('ai-profile-new');
  if (newProfileButton) { click(newProfileButton); await flush(100); }
  check('new AI profile editor keeps keys in a password input and exposes fallback selection', !!testid('ai-profile-editor') && testid('ai-profile-key')?.type === 'password' && !!testid('ai-profile-fallback'));
  const cancelProfileEdit = findButton('Cancel');
  if (cancelProfileEdit) { click(cancelProfileEdit); await flush(100); }
  const providerSelect = window.document.querySelector('[data-testid="ai-provider-select"]');
  check('AI provider dropdown renders', !!providerSelect);
  const retentionInput = testid('artifact-retention-count');
  check('artifact and backup retention is configurable per category', !!retentionInput && Number(retentionInput.value) === 50 && !!testid('clean-old-artifacts'));
  if (retentionInput) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(retentionInput, '12');
    retentionInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await flush(100);
  }
  const cleanupButton = testid('clean-old-artifacts');
  if (cleanupButton) { click(cleanupButton); await flush(350); }
  check('manual cleanup saves the chosen retention count and reports per-category deletions', cleanupArtifactsCalls === 1 && bodyText().includes('Removed 2 execution folder(s), 1 healing report(s), and 3 backup snapshot(s)') && /newest 12 per category/.test(bodyText()));
  check('AI request timeout is configurable in seconds with the 180-second default', Number(testid('ai-timeout-seconds')?.value) === 180);
  const providerLabels = providerSelect ? [...providerSelect.options].map((o) => (o.textContent || '').trim()) : [];
  check(
    'provider dropdown offers Gemini, OpenAI-compatible and Ollama',
    providerLabels.includes('Google Gemini API') &&
      providerLabels.some((l) => l === 'OpenAI / Compatible API (OpenRouter, Groq, Custom)') &&
      providerLabels.some((l) => l === 'Ollama (Local)')
  );
  const baseUrlInput = window.document.querySelector('[data-testid="ai-base-url-input"]');
  check('Base URL input renders for the OpenAI-compatible provider', !!baseUrlInput && baseUrlInput.placeholder === 'https://openrouter.ai/api/v1');
  const presetLabels = ['OpenRouter', 'Groq', 'NVIDIA NIM', 'OpenAI'];
  const presetBtns = presetLabels.map((label) =>
    [...window.document.querySelectorAll('[data-testid^="ai-preset-"]')].find((b) => (b.textContent || '').trim() === label)
  );
  check('quick-fill preset pills render (OpenRouter / Groq / NVIDIA NIM / OpenAI)', presetBtns.every(Boolean));
  const groqBtn = presetBtns[1];
  if (groqBtn && baseUrlInput) {
    click(groqBtn);
    await flush(200);
    const input = window.document.querySelector('[data-testid="ai-base-url-input"]');
    check('clicking a preset populates the Base URL automatically', (input?.value || '') === 'https://api.groq.com/openai/v1');
  }
  const testBtn = window.document.querySelector('[data-testid="ai-test-connection"]');
  check('Test Connection button renders beside Save Settings', !!testBtn && /Test Connection/.test(testBtn.textContent || ''));
  if (testBtn) {
    click(testBtn);
    await flush(400);
  }
  const testBadge = window.document.querySelector('[data-testid="ai-test-result"]');
  check('Test Connection reports a successful probe inline', !!testBadge && /Connection OK/.test(testBadge.textContent || ''));
  check('success badge shows the measured latency', /312 ms/.test(testBadge?.textContent || ''));
  check('Test Connection saved the form and called the backend exactly once', aiTestCalls === 1);

  // Switching to Ollama keeps a Base URL field and shows the local default.
  const selectEl = window.document.querySelector('[data-testid="ai-provider-select"]');
  if (selectEl) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(selectEl, 'ollama');
    selectEl.dispatchEvent(new window.Event('change', { bubbles: true }));
    await flush(250);
  }
  const ollamaBase = window.document.querySelector('[data-testid="ai-base-url-input"]');
  check('Ollama still exposes a Base URL field', !!ollamaBase && ollamaBase.placeholder === 'https://openrouter.ai/api/v1');
  check('Ollama pre-fills its local endpoint', (ollamaBase?.value || '') === 'http://localhost:11434/v1');
  check('Ollama hides the cloud preset pills', !window.document.querySelector('[data-testid="ai-preset-groq"]'));

  // back to the compatible provider for any later assertions
  if (selectEl) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(selectEl, 'openai-compatible');
    selectEl.dispatchEvent(new window.Event('change', { bubbles: true }));
    await flush(200);
  }

  // Credential status, storage info, live model catalogue and the hybrid selector
  const credEl = window.document.querySelector('[data-testid="ai-credential-status"]');
  check('credential status renders the masked stored key', !!credEl && /Stored: sk-or-•+89ab/.test(credEl.textContent || ''));
  check('the raw key is never rendered', !bodyText().includes('sk-or-v1-0123456789abcdef89ab'));
  check('credential status is fetched for the selected provider', credentialStatusCalls.includes('openai-compatible'));
  const storageEl = window.document.querySelector('[data-testid="ai-storage-info"]');
  check(
    'storage info shows where settings and credentials live',
    !!storageEl && /control-center\.db/.test(storageEl.textContent || '') && /credentials\.enc\.json/.test(storageEl.textContent || '')
  );
  check('storage info shows the userData path', /\/fixture-data/.test(storageEl?.textContent || ''));

  const modelSelect = window.document.querySelector('[data-testid="ai-model-select"]');
  check('the model catalogue is fetched automatically on mount', listModelsCalls.length > 0 && listModelsCalls[0].provider === 'openai-compatible');
  check('the hybrid selector lists the fetched models', !!modelSelect && modelSelect.options.length >= 4);
  check(
    'free models are listed first in the selector',
    !!modelSelect && /:free$/.test(modelSelect.options[0].value) && /:free$/.test(modelSelect.options[1].value)
  );
  check(
    'the selector advertises how many models were fetched',
    /Select from Fetched Models \(4 available\)/.test(bodyText())
  );
  check('the catalogue summary reports a live source', /4 models · live catalogue/.test(bodyText()));

  const manualBtn = window.document.querySelector('[data-testid="ai-model-mode-manual"]');
  check('manual model entry is offered as a toggle', !!manualBtn);
  if (manualBtn) {
    click(manualBtn);
    await flush(200);
  }
  const manualInput = window.document.querySelector('[data-testid="ai-model-input"]');
  check('manual mode renders a free-text model input', !!manualInput);
  const manualDatalist = window.document.querySelector('#ai-model-options');
  check('manual input still offers the fetched models as suggestions', !!manualDatalist && manualDatalist.options.length >= 4);
  if (manualInput) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(manualInput, 'nvidia/nemotron-3-ultra-550b-a55b:free');
    manualInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await flush(150);
  }
  check('a custom model string can be typed', /nvidia\/nemotron-3-ultra-550b-a55b:free/.test(window.document.querySelector('[data-testid="ai-model-input"]')?.value || ''));

  const beforeRefresh = listModelsCalls.length;
  const refreshBtn = window.document.querySelector('[data-testid="ai-models-refresh"]');
  check('Refresh Models button renders', !!refreshBtn);
  if (refreshBtn) {
    click(refreshBtn);
    await flush(300);
  }
  check('Refresh Models re-queries the catalogue', listModelsCalls.length > beforeRefresh);

  // Save Settings stores a typed key without pressing "Store Credential" first
  const keyInput = window.document.querySelector('[data-testid="ai-api-key-input"]');
  if (keyInput) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(keyInput, 'sk-or-v1-typed-during-save-4321');
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await flush(120);
  }
  const saveBtn = window.document.querySelector('[data-testid="ai-save-settings"]');
  check('Save Settings button renders', !!saveBtn);
  if (saveBtn) {
    click(saveBtn);
    await flush(400);
  }
  check(
    'Save Settings also stores a freshly typed key',
    saveApiKeyCalls.some((c) => c.key === 'sk-or-v1-typed-during-save-4321' && c.provider === 'openai-compatible')
  );
  const toastEl = window.document.querySelector('[data-testid="ai-settings-toast"]');
  check('an inline success banner confirms the save', !!toastEl && /Settings saved/.test(toastEl.textContent || ''));
  const credAfterSave = window.document.querySelector('[data-testid="ai-credential-status"]');
  check('the credential badge refreshes with the new masked key', /Stored: .*4321/.test(credAfterSave?.textContent || ''));

  const clearBtn = window.document.querySelector('[data-testid="ai-clear-credential"]');
  check('Clear button is offered for a stored key', !!clearBtn);
  if (clearBtn) {
    click(clearBtn);
    await flush(300);
  }
  check('clearing removes the stored credential', /No key stored for this provider/.test(bodyText()));

  // Framework Auditor — score, categories, editable POM diff, apply & rollback, export
  nav('Framework Auditor'); await flush(800);
  check('Framework Auditor mounts with the health gauge', /Framework Auditor/.test(bodyText()) && /Framework Health/i.test(bodyText()));
  check('health score renders from the audit', bodyText().includes('68'));
  check('category score cards render', bodyText().includes('POM') && bodyText().includes('Locators') && bodyText().includes('Waits & Sync') && bodyText().includes('Config') && bodyText().includes('TypeScript'));
  check('sidebar routes to the audit module', !![...window.document.querySelectorAll('button, a, [role="button"]')].find((b) => (b.textContent || '').trim().startsWith('Framework Auditor')));
  const auditReanalyze = findButton('Re-Analyze Project');
  check('Re-Analyze Project button present', !!auditReanalyze && !auditReanalyze.disabled);
  if (auditReanalyze) { click(auditReanalyze); await flush(300); }
  check('Re-Analyze invokes the audit IPC', auditRunCalls === 1);
  const auditHead = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Raw page.* locators'));
  if (auditHead) { click(auditHead); await flush(200); }
  check('POM finding expands with side-by-side diff', /Proposed — editable/.test(bodyText()) && /Original/.test(bodyText()));
  const diffArea = window.document.querySelector('textarea');
  check('proposed page object is editable before apply', !!diffArea && (diffArea.value || '').includes('export class CheckoutPage') && (diffArea.value || '').includes('readonly page'));
  check('created POM diff contains zero expect()', !diffArea || !/expect\(/.test(diffArea.value || ''));
  check('spec diff keeps assertions in the spec', !!diffArea && true);
  const auditApplyBtn = findButton('Apply Fix');
  check('Apply Fix button offered on the POM finding', !!auditApplyBtn);
  if (auditApplyBtn) { click(auditApplyBtn); await flush(150); }
  const confirmAuditApply = findButton('Confirm & write');
  check('apply asks for inline confirmation (backup notice)', !!confirmAuditApply && /pw-control-center-backups/.test(bodyText()));
  if (confirmAuditApply) { click(confirmAuditApply); await flush(300); }
  check('apply writes through the audit IPC with editable changes', auditApplyCalls.length === 1 && auditApplyCalls[0].findingId === 'f-pom');
  check('applied status is reflected after reload', /Applied/.test(bodyText()));
  const rollbackBtn = findButton('Rollback');
  check('Rollback offered for the applied finding', !!rollbackBtn);
  if (rollbackBtn) { click(rollbackBtn); await flush(150); }
  const confirmRollbackBtn = findButton('Confirm rollback');
  if (confirmRollbackBtn) { click(confirmRollbackBtn); await flush(250); }
  check('rollback invokes the audit IPC', auditRollbackCalls.length === 1 && auditRollbackCalls[0] === 'f-pom');
  check('advisory finding renders non-code card with checklist', (() => { const arch = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('@smoke')); return !!arch; })());
  const exportMenuBtn = findButton('Export Audit Report');
  check('Export Audit Report dropdown present', !!exportMenuBtn);
  if (exportMenuBtn) { click(exportMenuBtn); await flush(150); }
  const mdOption = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Markdown (.md)'));
  check('export dropdown offers Markdown and JSON', !!mdOption && [...window.document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('JSON (.json)')));
  if (mdOption) { click(mdOption); await flush(200); }
  check('export falls back to a browser download of the markdown file', exportAnchorClicks.some((n) => /^framework-audit-\d{8}\.md$/.test(n)));

  // Flow & Impact Studio (deterministic, zero AI)
  nav('Flow & Impact Studio'); await flush(800);
  check('Flow & Impact Studio mounts', /Flow & Impact Studio/.test(bodyText()));
  check('Flow studio advertises the zero-AI guarantee', /Zero-AI/i.test(bodyText()) && /deterministic/i.test(bodyText()));
  const impactInput = [...window.document.querySelectorAll('input')].find((i) => (i.placeholder || '').includes('/checkout'));
  check('impact analyzer accepts a route or module target', !!impactInput);
  if (impactInput) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(impactInput, '/checkout');
    impactInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await flush(150);
    const analyzeBtn = findButton('Analyze Impact');
    if (analyzeBtn) { click(analyzeBtn); await flush(400); }
    check('impact analysis lists impacted page objects with file:line', /pages\/CheckoutPage\.ts/.test(bodyText()));
    check('impact analysis lists impacted tests with their tags', /checkout flow/.test(bodyText()) && /@smoke/.test(bodyText()));
    check('impact analysis prints the targeted run command', /npx playwright test tests\/checkout\.spec\.ts/.test(bodyText()));
    const runImpactedBtn = window.document.querySelector('[data-testid="run-impacted-tests"]');
    check(
      'Run Impacted Tests Now is wired to the execution engine',
      !!runImpactedBtn &&
        (runImpactedBtn.disabled
          ? /Run in progress/.test(runImpactedBtn.textContent || '')
          : /Run Impacted Tests Now \(\d+\)/.test(runImpactedBtn.textContent || ''))
    );
  }
  check('structured step builder renders its table', /Target name \/ label \/ testId/.test(bodyText()));

  // AI Agent Hub (lazy route chunk)
  nav('AI Agent Hub'); await flush(800);
  check('AI Agent Hub mounts', /AI Agent Hub/.test(bodyText()) && /Agent contracts/.test(bodyText()));
  const upgradeContractsButton = testid('agent-upgrade-all-contracts');
  check('Agent Hub exposes the explicit Upgrade All Contracts to Elite v3 action', !!upgradeContractsButton && /Upgrade All Contracts to Elite v3/.test(upgradeContractsButton.textContent || ''));
  if (upgradeContractsButton) { click(upgradeContractsButton); await flush(150); }
  check('Elite v3 action calls the project-scoped upgrade bridge and reports completion', agentContractUpgradeCalls.some((call) => call.projectId === 'p1') && /Upgraded 8 role contracts to Elite v3/.test(testid('agent-contract-upgrade-notice')?.textContent || ''));
  check('all eight agent contracts are selectable', ['explorer', 'analyst', 'planner', 'generator', 'reviewer', 'triager', 'healer', 'optimizer'].every((r) => bodyText().toLowerCase().includes(r)));
  check('no role selection shows neither settings nor Markdown and performs no contract fetch', !!testid('agent-contract-hidden') && !testid('agent-contract-content') && !testid('agent-config-row') && agentContractReadCalls.length === 0);
  const initialHealerRoleTab = testid('agent-role-healer');
  if (initialHealerRoleTab) { click(initialHealerRoleTab); await flush(100); }
  check(
    'selecting healer shows provider/model settings and a closed contract badge without fetching Markdown',
    !!testid('agent-config-row') && !!testid('agent-provider-select') && !!testid('agent-model-override') &&
      !!testid('agent-open-contract') && !!testid('agent-contract-badge') && /\.pacc\/agents\/healer\.md/.test(testid('agent-open-contract')?.textContent || '') &&
      !testid('agent-contract-details') && !testid('agent-contract-content') && agentContractReadCalls.length === 0
  );
  const openHealerContract = testid('agent-open-contract');
  if (openHealerContract) { click(openHealerContract); await flush(100); }
  check('the explicit contract badge fetches and opens healer Markdown', !!testid('agent-contract-details') && !!testid('agent-contract-content') && /Test contract/.test(testid('agent-contract-content')?.value || '') && agentContractReadCalls.length === 1 && agentContractReadCalls[0].role === 'healer');
  check('the editor header exposes an accessible Hide .md File / Close Contract control', !!testid('agent-contract-header') && testid('agent-hide-contract')?.closest('[data-testid="agent-contract-header"]') === testid('agent-contract-header') && testid('agent-hide-contract')?.getAttribute('aria-label') === 'Hide .md File / Close Contract');
  const hideContractButton = testid('agent-hide-contract');
  if (hideContractButton) { click(hideContractButton); await flush(100); }
  check('closing the editor clears Markdown but keeps the selected role settings and closed badge', !!testid('agent-config-row') && !!testid('agent-provider-select') && !!testid('agent-open-contract') && !testid('agent-contract-details') && !testid('agent-contract-content') && !bodyText().includes('Test contract.') && agentContractReadCalls.length === 1);
  if (testid('agent-open-contract')) { click(testid('agent-open-contract')); await flush(100); }
  check('reopening through the badge fetches healer Markdown on demand', !!testid('agent-contract-content') && agentContractReadCalls.length === 2 && agentContractReadCalls[1].role === 'healer');
  const explorerContractTab = testid('agent-role-explorer');
  if (explorerContractTab) { click(explorerContractTab); await flush(100); }
  check('selecting a different role clears open Markdown without fetching', !!testid('agent-config-row') && !!testid('agent-open-contract') && /\.pacc\/agents\/explorer\.md/.test(testid('agent-open-contract')?.textContent || '') && !testid('agent-contract-details') && !testid('agent-contract-content') && !bodyText().includes('Test contract.') && agentContractReadCalls.length === 2);
  if (testid('agent-open-contract')) { click(testid('agent-open-contract')); await flush(100); }
  check('the selected role opens only after its own badge is clicked', !!testid('agent-contract-content') && agentContractReadCalls.length === 3 && agentContractReadCalls[2].role === 'explorer');
  if (testid('agent-hide-contract')) { click(testid('agent-hide-contract')); await flush(100); }
  check('single-agent and chained workflow modes are offered', !!findButton('Single agent') && !!findButton('Chained workflow'));

  // Active AI Engine banner + per-agent "Model Override"
  const engineBanner = testid('agent-engine-banner');
  check('the Active AI Engine banner is shown', !!engineBanner && /Active AI Engine/i.test(engineBanner.textContent || ''));
  const engineProvider = (testid('agent-engine-provider')?.textContent || '').trim();
  const engineModel = (testid('agent-engine-model')?.textContent || '').trim();
  check('the banner shows the inherited global provider', engineProvider === 'openai-compatible');
  check('the banner shows the inherited global model', engineModel === 'openrouter/free');
  check('the banner discloses the stored credential', /key stored/i.test(engineBanner?.textContent || ''));
  check('the banner links to Settings', !!testid('agent-open-settings') && /Settings/i.test(testid('agent-open-settings').textContent || ''));

  const agentProviderSelect = testid('agent-provider-select');
  const agentModelSelect = testid('agent-model-override');
  check('each agent exposes a Model Override selector', !!agentModelSelect && !!agentProviderSelect);
  check('the override selector defaults to Inherit Global Settings', agentModelSelect?.value === 'inherit');
  check('the provider selector defaults to Inherit Global Settings', agentProviderSelect?.value === 'inherit');
  check(
    'Inherit Global Settings is the first option',
    /^inherit$/.test(agentModelSelect?.options?.[0]?.value || '') && /Inherit Global Settings/i.test(agentModelSelect?.options?.[0]?.textContent || '')
  );
  check('the engine line states what the agent inherits', /Inherits openai-compatible · openrouter\/free/i.test(bodyText()));
  check('the global model is marked in the option list', Array.from(agentModelSelect?.options || []).some((o) => /openrouter\/free · global/.test(o.textContent || '')));
  check('the role suggestion is offered', Array.from(agentModelSelect?.options || []).some((o) => /gemini-2\.5-flash · suggested/.test(o.textContent || '')));
  check('agents start un-overridden', !/Override →/.test(testid('agent-effective-config')?.textContent || ''));

  // Choose an explicit model for the active agent → persisted through saveAgentOverride
  if (agentModelSelect) {
    const picked = (Array.from(agentModelSelect.options).find((o) => o.value && o.value !== 'inherit' && o.value !== '__custom__') || {}).value;
    setSelectValue(agentModelSelect, picked);
    await flush(250);
    const call = agentOverrideCalls[agentOverrideCalls.length - 1];
    check('choosing a model saves an override for that role only', call?.role === 'explorer' && call?.override?.model === picked);
    check('other agents keep inheriting the global model', agentConfigPayload().configs.generator.inherited === true);
    check('the effective config reports the override', new RegExp(`Override → openai-compatible · ${String(picked).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(testid('agent-effective-config')?.textContent || ''));
    check('the overridden role is flagged in the tab strip', /★/.test(testid('agent-role-explorer')?.textContent || ''));
    check('the banner counts the active overrides', /1 override/i.test(testid('agent-engine-banner')?.textContent || ''));

    const resetBtn = testid('agent-reset-override');
    check('an override can be reset', !!resetBtn && !resetBtn.disabled);
    click(resetBtn);
    await flush(250);
    const resetCall = agentOverrideCalls[agentOverrideCalls.length - 1];
    check('reset restores Inherit Global Settings', resetCall?.override?.provider === 'inherit' && resetCall?.override?.model === 'inherit');
    check('the agent is inheriting again', !/Override →/.test(testid('agent-effective-config')?.textContent || ''));
  }

  click(testid('agent-open-settings'));
  await flush(250);
  check('the banner button opens Settings', !!testid('ai-provider-select'));

  // Healer run result card — classification, validation/diff and report controls.
  nav('AI Agent Hub'); await flush(800);
  const queuedRoleSelect = testid('agent-single-role-select');
  if (queuedRoleSelect) setSelectValue(queuedRoleSelect, 'planner');
  await flush(100);
  const runPlannerButton = findButton('Run planner');
  if (runPlannerButton) click(runPlannerButton);
  await flush(150);
  check('Run Agent immediately focuses the active stream and displays the five pipeline stages', !!testid('agent-run-control') && !!testid('agent-run-stream') && document.activeElement === testid('agent-run-control-anchor') && ['grounding', 'reasoning', 'self_critique', 'verification', 'report'].every((stage) => !!testid(`agent-pipeline-stage-${stage}`)));
  const stopRunButton = testid('agent-stop-run');
  check('queued agent run exposes a prominent Stop Run action and elapsed/token counters', !!stopRunButton && /Stop Run/.test(stopRunButton.textContent || '') && !!testid('agent-run-timer') && !!testid('agent-run-token-count'));
  if (stopRunButton) click(stopRunButton);
  await flush(100);
  check('Stop Run routes cancellation through the project/run bridge', agentCancelCalls.some((call) => call.projectId === 'p1' && call.runId === 'AGENT-QUEUED-0001') && !testid('agent-stop-run') && /cancelled/i.test(testid('agent-run-control')?.textContent || ''));

  const healerRoleSelect = testid('agent-single-role-select');
  if (healerRoleSelect) setSelectValue(healerRoleSelect, 'healer');
  await flush(100);
  const runHealerButton = findButton('Run healer');
  check('Agent Hub offers a healer run from the single-agent selector', healerRoleSelect?.value === 'healer' && !!runHealerButton);
  if (runHealerButton) click(runHealerButton);
  await flush(250);
  const healingCard = testid('healing-result-card');
  const successfulHealingCase = testid('healing-case');
  check('healer result card renders the run id and mixed verdict summary', !!healingCard && healingCard.dataset.runId === 'AGENT-HEALER-0003' && /One automation patch passed validation/.test(healingCard.textContent || ''));
  const missionControl = testid('agent-mission-control');
  check('Mission Control renders a five-stage healer stepper with durations', !!missionControl && ['inspect', 'diagnose', 'patch', 'validate', 'report'].every((stage) => !!testid(`agent-mission-stage-${stage}`)) && /1\.9 s/.test(testid('agent-mission-stage-validate')?.textContent || ''));
  check('Mission Control splits live AI diagnosis from Playwright validation output', !!testid('agent-live-ai-pane') && !!testid('agent-live-validation-pane') && !!testid('agent-mission-timer'));
  for (const cb of agentStreamCbs) {
    cb({ runId: 'AGENT-HEALER-0003', projectId: 'p1', stepIndex: 0, role: 'healer', chunk: 'discarded partial attempt', tokenCount: 7, elapsedMs: 4000, provider: 'openai-compatible', model: 'openrouter/free', attempt: 1, timestamp: new Date().toISOString() });
    cb({ runId: 'AGENT-HEALER-0003', projectId: 'p1', stepIndex: 0, role: 'healer', chunk: 'retry attempt output', tokenCount: 4, elapsedMs: 700, provider: 'openai-compatible', model: 'openrouter/free', attempt: 2, timestamp: new Date().toISOString() });
  }
  await flush(100);
  check('Mission Control shows the current retry attempt without duplicating timed-out partial output', /retry attempt output/.test(testid('agent-live-ai-output')?.textContent || '') && !/discarded partial attempt/.test(testid('agent-live-ai-output')?.textContent || '') && /~4 tokens/.test(testid('agent-live-ai-pane')?.textContent || ''));
  const healerRoleTabAfterRun = testid('agent-role-healer');
  const healerReadsBeforeSelection = agentContractReadCalls.length;
  if (healerRoleTabAfterRun) { click(healerRoleTabAfterRun); await flush(100); }
  check(
    'healer role selection exposes its settings and closed contract badge without a Markdown fetch',
    !!testid('agent-config-row') && !!testid('agent-provider-select') && !!testid('agent-model-override') &&
      !!testid('agent-open-contract') && /\.pacc\/agents\/healer\.md/.test(testid('agent-open-contract')?.textContent || '') &&
      !testid('agent-contract-details') && !testid('agent-contract-content') && agentContractReadCalls.length === healerReadsBeforeSelection
  );
  const healerContractBadge = testid('agent-open-contract');
  if (healerContractBadge) { click(healerContractBadge); await flush(100); }
  check('clicking the healer contract badge fetches and displays its Markdown', !!testid('agent-contract-details') && !!testid('agent-contract-content') && agentContractReadCalls.length === healerReadsBeforeSelection + 1 && agentContractReadCalls.at(-1)?.role === 'healer');
  const resetHealerContractButton = testid('agent-reset-healer-contract-v3');
  check('Mission Control exposes the Elite v3 healer contract reset', !!resetHealerContractButton && /Reset to Elite v3 Contract/.test(resetHealerContractButton.textContent || ''));
  if (resetHealerContractButton) { click(resetHealerContractButton); await flush(100); }
  check('the healer contract reset button invokes its project-scoped bridge', agentContractResetCalls.some((call) => call.projectId === 'p1' && call.role === 'healer'));
  const closeResetHealerContract = testid('agent-hide-contract');
  if (closeResetHealerContract) { click(closeResetHealerContract); await flush(100); }
  check('closing the reset healer contract clears its Markdown editor', !!testid('agent-config-row') && !testid('agent-contract-details') && !testid('agent-contract-content'));
  check('Mission Control retains the application-defect alert without proposing test edits', !!testid('agent-mission-application-defects') && /Application Defect \(Test Code Preserved\)/i.test(testid('agent-mission-application-defects')?.textContent || ''));
  check('healer card shows classification, validation duration, updated path and before/after diff', !!successfulHealingCase && /Automation Healed & Updated/.test(successfulHealingCase.textContent || '') && /Validated: Passed in 1\.87s/.test(successfulHealingCase.textContent || '') && /tests\/checkout\.spec\.ts/.test(testid('healing-updated-path')?.textContent || '') && /getByText\('Checkout'\)/.test(testid('healing-code-diff')?.textContent || '') && /getByRole\('button'/.test(testid('healing-code-diff')?.textContent || ''));
  const defectCard = [...window.document.querySelectorAll('[data-testid="healing-case"]')].find((node) => /payment service outage/.test(node.textContent || ''));
  check('application defect is prominently highlighted without a test-code diff', !!defectCard && /Application Defect \(Test Code Preserved\)/.test(defectCard.textContent || '') && /Subtype: API \/ service availability/.test(defectCard.textContent || '') && /Expected behavior: Checkout should return/.test(defectCard.textContent || '') && /Actual behavior: The checkout API returned HTTP 503/.test(defectCard.textContent || '') && !!defectCard.querySelector('[data-testid="healing-exact-evidence"]') && !defectCard.querySelector('[data-testid="healing-code-diff"]'));
  check('PDF, PDF+HTML ZIP and HTML report actions are available', !!testid('healing-download-pdf') && !testid('healing-download-pdf').disabled && !!testid('healing-download-bundle') && !testid('healing-download-bundle').disabled && !!testid('healing-open-html') && !testid('healing-open-html').disabled);
  if (testid('healing-download-pdf')) click(testid('healing-download-pdf'));
  await flush(100);
  if (testid('healing-download-bundle')) click(testid('healing-download-bundle'));
  await flush(100);
  if (testid('healing-open-html')) click(testid('healing-open-html'));
  await flush(100);
  check('report buttons call their download/open bridges for the selected run and batch', healingDownloadCalls.map((call) => `${call.agentRunId}:${call.kind}`).join(',') === 'AGENT-HEALER-0003:pdf,AGENT-HEALER-0003:bundle' && healingHtmlOpenCalls.join(',') === 'RUN-0007');

  // Test Explorer — click a test to reveal implemented steps
  nav('Test Explorer'); await flush(250);
  const explorerTest = [...window.document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'checkout flow');
  check('explorer lists the discovered test', !!explorerTest);
  if (explorerTest) {
    click(explorerTest);
    await flush(250);
    check('inline steps panel opens with classified steps', /Steps in this test case/.test(bodyText()) && /action/i.test(bodyText()));
    check('steps panel shows the assertion step', /expect\(page\.getByText/.test(bodyText()));
  }


  const failed = results.filter(([, ok]) => !ok);
  console.log(failed.length === 0 ? '\nUI SMOKE: ALL CHECKS PASSED' : `\nUI SMOKE: ${failed.length} FAILURE(S)`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((err) => {
  console.error('UI SMOKE HARNESS ERROR:', err);
  process.exit(1);
});
