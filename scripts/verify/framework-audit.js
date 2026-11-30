/**
 * Framework & Code Quality Auditor end-to-end fixture check:
 *   1. The audit runs on a bare repo (no discovery/execution data at all).
 *   2. POM-strict auto-fix: raw spec locators relocate into a generated page object
 *      (readonly locators, constructor assignment, atomic methods, ZERO expect()),
 *      the spec is rewritten to drive the page object, assertions stay in the spec.
 *   3. Apply writes through the backup pipeline (.pw-control-center-backups/<ts>/),
 *      flips the finding to applied in SQLite, and Rollback restores byte-identically.
 *   4. Sync/config/tsconfig findings fire with severity + impact summaries; the report
 *      persists in SQLite and survives a fresh read.
 *   5. Markdown + JSON exports render.
 *
 * Run: node scripts/verify/framework-audit.js   (requires `npm run build`)
 */
process.env.PACC_DATA_DIR = require('fs').mkdtempSync(
  require('path').join(require('os').tmpdir(), 'pacc-framework-audit-')
);

const path = require('path');
const fs = require('fs');
const assert = require('assert');

const REPO = path.join(__dirname, '..', '..');
const ROOT = path.join(process.env.PACC_DATA_DIR, 'clone');
const SPEC_DIR = path.join(ROOT, 'tests');
fs.mkdirSync(SPEC_DIR, { recursive: true });

// A minimal, NON-strict setup with smells planted on purpose.
fs.writeFileSync(
  path.join(ROOT, 'package.json'),
  JSON.stringify({ name: 'fixture', scripts: {}, devDependencies: {
    '@playwright/test': '^1.49.0',
  } }, null, 2)
);
fs.writeFileSync(
  path.join(ROOT, 'tsconfig.json'),
  JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'commonjs' } }, null, 2)
);
fs.writeFileSync(
  path.join(ROOT, 'playwright.config.ts'),
  `import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './tests', use: { headless: true } });
`
);

const CHECKOUT_SPEC = `import { test, expect } from '@playwright/test';

test('checkout flow', async ({ page }) => {
  await page.goto('https://shop.example.test/cart');
  await page.locator('//button[@id="pay"]').click();
  await page.locator('.promo-code').fill('SAVE10');
  await page.waitForTimeout(2500);
  await expect(page.getByRole('heading', { name: 'Cart' })).toBeVisible();
});
`;
fs.writeFileSync(path.join(SPEC_DIR, 'checkout.spec.ts'), CHECKOUT_SPEC);

const STANDALONE_SPEC = `import { test, expect } from '@playwright/test';

test('sidebar list', async ({ page }) => {
  await page.goto('https://shop.example.test/home');
  const entry = page.locator('div.sidebar > ul:nth-child(1) li:nth-of-type(2)');
  await entry.click();
  expect(page.url()).toContain('/home');
});
`;
fs.writeFileSync(path.join(SPEC_DIR, 'standalone.spec.ts'), STANDALONE_SPEC);

const originalCheckout = fs.readFileSync(path.join(SPEC_DIR, 'checkout.spec.ts'), 'utf-8');

(async () => {
  const { initDb, getDb } = require(path.join(REPO, 'dist-electron/main/database/db.js'));
  await initDb();
  const db = getDb();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO projects (id, name, root_path, config_path, test_dir, playwright_version, node_version, browsers_installed, projects_configured, reporters, npm_scripts, has_ts_config, validation_status, validation_messages, created_at, last_scanned_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run('p1', 'clone', ROOT, path.join(ROOT, 'playwright.config.ts'), 'tests', '1.49.0', 'v22',
    '["chromium"]', '["chromium"]', '["list"]', '{"test":"playwright test"}', 1, 'valid', '[]', now, now);

  const { frameworkAuditService } = require(path.join(REPO, 'dist-electron/main/services/FrameworkAuditService.js'));

  // ── 1. Run the audit ─────────────────────────────────────────────────────
  const report = await frameworkAuditService.auditProject('p1');
  assert.ok(report, 'report must be produced');
  assert.ok(report.healthScore < 100, 'health score must deduct for planted findings');
  assert.ok(report.healthScore >= 0, 'health score must not go negative');
  console.log(`healthScore=${report.healthScore}`);
  console.log('categoryScores:', JSON.stringify(report.categoryScores));
  assert.strictEqual(typeof report.summary.total, 'number');
  assert.ok(report.summary.total >= 6, `expected many findings, got ${report.summary.total}`);

  const ids = report.findings.map((f) => f.ruleId);
  console.log('rules fired:', ids.join(', '));
  for (const expected of ['pom-raw-locator-in-spec', 'sync-hard-wait', 'config-fully-parallel', 'config-retries', 'tsconfig-strict']) {
    assert.ok(ids.includes(expected), `expected rule to fire: ${expected}`);
  }

  // ── 2. Persisted in SQLite + survives re-read ─────────────────────────────
  const persisted = frameworkAuditService.getAudit('p1');
  assert.ok(persisted, 'audit must persist in SQLite');
  assert.strictEqual(persisted.healthScore, report.healthScore);
  assert.strictEqual(persisted.findings.length, report.findings.length);

  // ── 3. The POM auto-fix finding carries file changes ─────────────────────
  const pomFinding = report.findings.find((f) => f.ruleId === 'pom-raw-locator-in-spec' && f.file === 'tests/checkout.spec.ts');
  assert.ok(pomFinding, 'checkout spec must produce a POM finding');
  assert.strictEqual(pomFinding.isAutoFixable, true, 'POM finding must be auto-fixable');
  assert.strictEqual(pomFinding.severity, 'high');
  const pomCreate = pomFinding.fileChanges.find((c) => c.action === 'create');
  const specEdit = pomFinding.fileChanges.find((c) => c.action === 'modify' && c.targetRelativePath === 'tests/checkout.spec.ts');
  assert.ok(pomCreate, 'a new page object must be part of the fix');
  assert.ok(specEdit, 'the spec must be rewritten by the fix');
  assert.match(pomCreate.proposedCode, /readonly page: Page/);
  assert.match(pomCreate.proposedCode, /constructor\(page: Page\)/);
  assert.match(pomCreate.proposedCode, /export class CheckoutPage/);
  assert.doesNotMatch(pomCreate.proposedCode, /expect\s*\(/, 'POMs must contain ZERO expect()');
  assert.match(specEdit.proposedCode, /import { CheckoutPage }/);
  assert.match(specEdit.proposedCode, /new CheckoutPage\(page\)/);
  assert.doesNotMatch(specEdit.proposedCode, /page\.locator\(/, 'raw locator must be gone from the spec');
  assert.match(specEdit.proposedCode, /expect\(/, 'assertions stay in the spec');

  // ── 4. Apply → backups + SQLite flip ─────────────────────────────────────
  const applied = frameworkAuditService.applyFix({ projectId: 'p1', findingId: pomFinding.id });
  assert.strictEqual(applied.ok, true, `apply failed: ${applied.message}`);
  assert.ok(applied.appliedFiles.includes('pages/CheckoutPage.ts'), 'POM file must be written');
  assert.ok(applied.appliedFiles.includes('tests/checkout.spec.ts'), 'spec must be rewritten');

  const pomOnDisk = fs.readFileSync(path.join(ROOT, 'pages', 'CheckoutPage.ts'), 'utf-8');
  assert.match(pomOnDisk, /export class CheckoutPage/);
  assert.doesNotMatch(pomOnDisk, /expect\s*\(/);
  const specOnDisk = fs.readFileSync(path.join(SPEC_DIR, 'checkout.spec.ts'), 'utf-8');
  assert.match(specOnDisk, /checkoutPage\./, 'spec must drive the page object');

  assert.ok(fs.existsSync(path.join(ROOT, '.pw-control-center-backups')), 'backup dir must exist');
  const backups = fs.readdirSync(path.join(ROOT, '.pw-control-center-backups'));
  assert.ok(backups.length >= 1, 'at least one timestamped backup dir must exist');

  const afterApply = frameworkAuditService.getAudit('p1');
  const appliedFinding = afterApply.findings.find((f) => f.id === pomFinding.id);
  assert.strictEqual(appliedFinding.status, 'applied');
  assert.ok(appliedFinding.backupDir, 'backupDir must be recorded on the finding');

  // ── 5. Idempotency guard: applied finding cannot be re-applied ───────────
  const reapply = frameworkAuditService.applyFix({ projectId: 'p1', findingId: pomFinding.id });
  assert.strictEqual(reapply.ok, false, 'applying twice must be refused');

  // ── 6. Rollback → byte-identical spec, created POM removed ────────────────
  const rolled = frameworkAuditService.rollback('p1', pomFinding.id);
  assert.strictEqual(rolled.ok, true, `rollback failed: ${rolled.message}`);
  assert.strictEqual(fs.readFileSync(path.join(SPEC_DIR, 'checkout.spec.ts'), 'utf-8'), originalCheckout,
    'spec must be byte-identical after rollback');
  assert.ok(!fs.existsSync(path.join(ROOT, 'pages', 'CheckoutPage.ts')),
    'created page object must be removed on rollback');
  const afterRollback = frameworkAuditService.getAudit('p1');
  assert.strictEqual(afterRollback.findings.find((f) => f.id === pomFinding.id).status, 'rolledback');

  // ── 7. Re-analyze is a full re-eval of disk state ─────────────────────────
  const fresh = await frameworkAuditService.auditProject('p1');
  const freshPom = fresh.findings.find((f) => f.ruleId === 'pom-raw-locator-in-spec' && f.file === 'tests/checkout.spec.ts');
  assert.ok(freshPom, 'fresh audit must re-detect the raw locators after rollback');
  assert.strictEqual(freshPom.status, 'open', 'stale applied status must not leak into a fresh audit');

  // ── 8. Advisory (standalone) finding exists and is NOT auto-fixable ───────
  const standalone = fresh.findings.find((f) => f.file === 'tests/standalone.spec.ts' && f.ruleId === 'pom-raw-locator-in-spec');
  assert.ok(standalone, 'standalone locator spec must produce a finding');
  assert.strictEqual(standalone.isAutoFixable, false, 'standalone pattern must not auto-fix');
  assert.ok(Array.isArray(standalone.actionChecklist) && standalone.actionChecklist.length >= 3);

  // ── 9. Every code finding in this fixture is POM-strict or advisory ───────
  for (const f of fresh.findings) {
    for (const change of f.fileChanges) {
      if (/Page\.ts$/.test(change.targetRelativePath) && change.action === 'create') {
        assert.doesNotMatch(change.proposedCode, /expect\s*\(/, `created POM ${change.targetRelativePath} must contain no expect()`);
      }
    }
  }

  // ── 10. Exports ───────────────────────────────────────────────────────────
  const md = frameworkAuditService.buildAuditExport('p1', 'md');
  assert.match(md.content, /# Framework & Code Quality Audit/);
  assert.match(md.content, /## Category scores/);
  assert.match(md.content, /pom-raw-locator-in-spec/);
  assert.match(md.content, /```ts/, 'markdown must embed fenced diff blocks');
  assert.ok(md.suggestedName.endsWith('.md'));
  const json = frameworkAuditService.buildAuditExport('p1', 'json');
  const parsed = JSON.parse(json.content);
  assert.strictEqual(parsed.projectId, 'p1');
  assert.ok(Array.isArray(parsed.findings));
  assert.ok(json.suggestedName.endsWith('.json'));

  console.log('\nFRAMEWORK-AUDIT OK — audit, persistence, POM-strict apply/rollback, re-analyze, exports all verified.');
  process.exit(0);
})().catch((err) => {
  console.error('FRAMEWORK-AUDIT FAIL:', err);
  process.exit(1);
});
