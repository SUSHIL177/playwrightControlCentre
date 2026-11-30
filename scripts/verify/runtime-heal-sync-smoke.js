/**
 * End-to-end smoke for the Runtime Healing SERVICE layer:
 *   record() → listForProject() → syncHealedLocatorToCode()
 * against the real sql.js database and real files (temp dirs; cleaned up).
 *
 * Run: npm run build && node scripts/verify/runtime-heal-sync-smoke.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const PID = process.pid;
const DATA_DIR = path.join(os.tmpdir(), `pacc-sync-data-${PID}`);
const PROJECT_ROOT = path.join(os.tmpdir(), `pacc-sync-project-${PID}`);
const SPEC = path.join(PROJECT_ROOT, 'tests', 'checkout.spec.ts');
const POM = path.join(PROJECT_ROOT, 'pages', 'CheckoutPage.ts');
const ORIGINAL = "page.getByRole('button', { name: 'Submit' })";
const HEALED = "page.getByTestId('submit-order')";

process.env.PACC_DATA_DIR = DATA_DIR;

let failures = 0;
const check = (name, cond) => {
  console.log(`  ${cond ? '✓' : '✗ FAIL'} ${name}`);
  if (!cond) failures += 1;
};

(async () => {
  fs.mkdirSync(path.dirname(SPEC), { recursive: true });
  fs.mkdirSync(path.dirname(POM), { recursive: true });
  fs.writeFileSync(
    SPEC,
    [
      "import { test, expect } from '@playwright/test';",
      "test('checkout flow', async ({ page }) => {",
      `  await ${ORIGINAL}.click();`,
      "  await expect(page.getByText('Order placed')).toBeVisible();",
      '});',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    POM,
    [
      "import { Page } from '@playwright/test';",
      'export class CheckoutPage {',
      `  async submit(page: Page) { await ${ORIGINAL}.click(); }`,
      '}',
      '',
    ].join('\n')
  );

  const { initDb } = require('../../dist-electron/main/database/db');
  const { runtimeHealingService } = require('../../dist-electron/main/services/RuntimeHealingService');
  const db = await initDb();

  db.prepare(
    `INSERT INTO projects (id, name, root_path, config_path, test_dir, playwright_version, node_version,
       browsers_installed, projects_configured, reporters, npm_scripts, has_ts_config,
       validation_status, validation_messages, created_at, last_scanned_at)
     VALUES ('p-sync', 'sync-fixture', ?, NULL, 'tests', '1.48.2', 'v22',
       '["chromium"]', '["chromium"]', '["list"]', '{}', 1, 'valid', '[]', ?, ?)`
  ).run(PROJECT_ROOT, new Date().toISOString(), new Date().toISOString());

  // ── 1. record + list round-trip ──────────────────────────────────────────
  const evt = runtimeHealingService.record('RUN-SYNC-TEST', 'p-sync', {
    heal_type: 'locator',
    original_locator: ORIGINAL,
    healed_locator: HEALED,
    strategy: 'fingerprint_heuristic',
    confidence: 0.98,
    outcome: 'healed_passed',
    detail: 'getByTestId',
    spec_file: SPEC,
    line_number: 3,
    timestamp: new Date().toISOString(),
  });
  check('record() returns the persisted event', !!evt && !!evt.id && evt.sourceSynced === false);

  const listed = runtimeHealingService.listForProject('p-sync', 10);
  check('listForProject() returns the event with camelCase mapping',
    listed.length === 1 && listed[0].originalLocator === ORIGINAL && listed[0].healedLocator === HEALED && listed[0].outcome === 'healed_passed');

  // ── 2. sync rewrites the SPEC (preferred over the POM — spec_file wins) ──
  const res = runtimeHealingService.syncHealedLocatorToCode(evt.id);
  check('sync reports success', res.ok === true && /checkout\.spec\.ts/.test(String(res.file)));
  const specAfter = fs.readFileSync(SPEC, 'utf-8');
  check('spec now contains the healed locator', specAfter.includes(HEALED) && !specAfter.includes(ORIGINAL));
  check('backup was written before the edit', !!res.backupPath && fs.existsSync(path.join(PROJECT_ROOT, res.backupPath)));
  const pomAfter = fs.readFileSync(POM, 'utf-8');
  check('page object left untouched (spec_file targeted)', pomAfter.includes(ORIGINAL));

  const relisted = runtimeHealingService.listForProject('p-sync', 10);
  check('event marked source_synced after sync', relisted[0].sourceSynced === true);
  const resAgain = runtimeHealingService.syncHealedLocatorToCode(evt.id);
  check('second sync is an idempotent no-op', resAgain.ok === true && /already synced/i.test(resAgain.message));

  // ── 3. quote/format-tolerant match ───────────────────────────────────────
  const driftOriginal = "page.getByRole('button', {name:'Submit'})"; // no spaces — user formatting drift
  // Put the (drifted) original back so the exact literal no longer appears:
  fs.writeFileSync(SPEC, fs.readFileSync(SPEC, 'utf-8').replace(HEALED, driftOriginal));
  const evt2 = runtimeHealingService.record('RUN-SYNC-TEST-2', 'p-sync', {
    heal_type: 'locator',
    original_locator: ORIGINAL, // reconstructed form — the exact literal no longer appears
    healed_locator: HEALED,
    strategy: 'fingerprint_heuristic',
    confidence: 0.9,
    outcome: 'healed_passed',
    spec_file: SPEC,
    line_number: 3,
    timestamp: new Date().toISOString(),
  });
  const res2 = runtimeHealingService.syncHealedLocatorToCode(evt2.id);
  check('tolerant matcher heals formatting drift', res2.ok === true);
  check('drifted spec now carries the healed locator', fs.readFileSync(SPEC, 'utf-8').includes(HEALED));

  // ── 4. refusal paths ─────────────────────────────────────────────────────
  const evt3 = runtimeHealingService.record('RUN-SYNC-TEST-3', 'p-sync', {
    heal_type: 'timeout',
    original_locator: 'page.goto("https://example.test")',
    healed_locator: null,
    strategy: 'adaptive_sync_wait',
    confidence: 0.75,
    outcome: 'healed_passed',
    timestamp: new Date().toISOString(),
  });
  const res3 = runtimeHealingService.syncHealedLocatorToCode(evt3.id);
  check('timeout heals cannot be source-synced', res3.ok === false && /locator/i.test(res3.message));

  const specBytesBeforeRefusal = fs.readFileSync(SPEC, 'utf-8');
  const evtx = runtimeHealingService.record('RUN-SYNC-TEST-4', 'p-sync', {
    heal_type: 'locator',
    original_locator: "page.getByText('ThisLocatorNeverAppears12345')",
    healed_locator: "page.getByTestId('nope')",
    strategy: 'fingerprint_heuristic',
    confidence: 0.6,
    outcome: 'healed_passed',
    spec_file: SPEC,
    line_number: 3,
    timestamp: new Date().toISOString(),
  });
  const resx = runtimeHealingService.syncHealedLocatorToCode(evtx.id);
  check('refuses to write when the original is not found (no blind edit)', resx.ok === false && /not found/i.test(resx.message));
  check('refusal path leaves the file byte-identical', fs.readFileSync(SPEC, 'utf-8') === specBytesBeforeRefusal);

  /* ── cleanup ── */
  try {
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    fs.rmSync(PROJECT_ROOT, { recursive: true, force: true });
  } catch { /* best effort */ }

  console.log('');
  if (failures > 0) {
    console.error(`RUNTIME HEAL SYNC SMOKE: ${failures} FAILURE(S)`);
    process.exit(1);
  }
  console.log('RUNTIME HEAL SYNC SMOKE: ALL CHECKS PASSED');
  process.exit(0);
})().catch((err) => {
  console.error('SYNC SMOKE FATAL:', err);
  process.exit(1);
});
