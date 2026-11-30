/**
 * Runtime Self-Healer — integration smoke test.
 *
 * Builds a throwaway fixture project whose node_modules/@playwright/test is a MOCK
 * (no browsers needed in CI). The mock implements just enough of the Locator/Page
 * surface for the healer to interact with, driven by a mutable fake DOM:
 *
 *   Step 1 — test passes → the healer must record a fingerprint in .pacc/locator-registry.json
 *   Step 2 — the UI "changes" (accessible name renamed; data-testid stable) →
 *            the SAME spec line must heal mid-step and the action must succeed,
 *            emitting @@PACC_RUNTIME_HEAL@@ { outcome: 'healed_passed' }
 *   Step 3 — page.goto times out once (readyState probe fails, no real navigation) →
 *            the adaptive sync retry must engage and emit an adaptive_sync_wait marker
 *   Step 4 — expect() is never touched (asserted by inspecting the healer source + mock)
 *
 * Run: node scripts/verify/runtime-healer-smoke.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.join(os.tmpdir(), `pacc-heal-fixture-${process.pid}`);
const HEALER = path.join(__dirname, '..', '..', 'src', 'main', 'runtime', 'pwRuntimeHealer.cjs');
const CHILD_ENV_OPTS = { ...process.env };

let failures = 0;
const check = (name, cond) => {
  console.log(`  ${cond ? '✓' : '✗ FAIL'} ${name}`);
  if (!cond) failures += 1;
};

/* ── Build the fixture ─────────────────────────────────────────────────── */
const pwDir = path.join(ROOT, 'node_modules', '@playwright', 'test');
fs.mkdirSync(pwDir, { recursive: true });
fs.writeFileSync(
  path.join(ROOT, 'package.json'),
  JSON.stringify({ name: 'heal-fixture', version: '1.0.0', private: true }, null, 2)
);
fs.writeFileSync(
  path.join(pwDir, 'package.json'),
  JSON.stringify({ name: '@playwright/test', version: '0.0.0-mock', main: 'index.js' }, null, 2)
);

// Mock Playwright. The fake DOM is a single button element.
const MOCK = `
'use strict';
// ── Fake DOM state ──
const el = {
  tagName: 'BUTTON',
  id: 'submitBtn',
  innerText: 'Submit',
  textContent: 'Submit',
  value: undefined,
  attrs: { 'data-testid': 'submit-order', role: null, 'aria-label': null, placeholder: null, href: null, type: null },
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
  hasAttribute(name) { return this.attrs[name] != null; },
};
const state = { domBroken: false, gotoFlaky: true };

const matches = (selector) => {
  const s = String(selector);
  if (s.includes('internal:testid=[data-testid="submit-order"')) return true;
  if (s.includes('internal:role=button')) {
    const m = s.match(/\\[name="((?:[^"\\\\]|\\\\.)*)"[si]?\\]/);
    const wanted = m ? JSON.parse('"' + m[1] + '"') : null;
    if (state.domBroken) return false; // the UI rename broke role+name resolution
    return !wanted || wanted === el.innerText;
  }
  if (s.includes('internal:text=')) return state.domBroken ? false : s.includes('Submit');
  if (s.includes('internal:label=') || s.includes('internal:attr=')) return false;
  return true; // raw css: tolerate
};

class Locator {
  constructor(selector, frame) {
    this._selector = selector;
    this._frame = frame || null;
  }
  page() { return this._frame.page; }
  first() { return this; }
  async count() { return matches(this._selector) ? 1 : 0; }
  async isVisible() { return matches(this._selector); }
  async evaluate(fn) { return fn(el); }
  async click() {
    if (!(await this.count())) {
      const e = new Error('TimeoutError: locator.click: Timeout 30000ms exceeded — waiting for ' + this._selector);
      e.name = 'TimeoutError';
      throw e;
    }
    globalThis.__clicks = (globalThis.__clicks || []) + 1;
    return undefined;
  }
  async fill() { return this.click(); }
  async press() { return this.click(); }
  async check() { return this.click(); }
  async uncheck() { return this.click(); }
  async selectOption() { return this.click(); }
  async hover() { return this.click(); }
  async waitFor() { if (!(await this.count())) { const e = new Error('TimeoutError: locator.waitFor'); e.name = 'TimeoutError'; throw e; } }
  async isEnabled() { return true; }
}

class Page {
  constructor() { this.url = () => 'https://fixture.test/'; }
  locator(sel) { return new Locator('locator(' + JSON.stringify(sel) + ')', { page: this }); }
  getByRole(role, opts = {}) {
    const name = opts && opts.name != null ? String(opts.name) : '';
    const exact = opts && opts.exact;
    const props = [];
    if (name) props.push('[name=' + '"' + name.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"' + (exact ? 's' : 'i') + ']');
    return new Locator('internal:role=' + role + props.join(''), { page: this });
  }
  getByTestId(id) { return new Locator('internal:testid=[data-testid="' + id + '"s]', { page: this }); }
  getByLabel(text, opts = {}) { return new Locator('internal:label="' + text + '"' + (opts.exact ? 's' : 'i'), { page: this }); }
  getByPlaceholder(text, opts = {}) { return new Locator('internal:attr=[placeholder="' + text + '"' + (opts.exact ? 's' : 'i') + ']', { page: this }); }
  getByText(text, opts = {}) { return new Locator('internal:text="' + text + '"' + (opts.exact ? 's' : 'i'), { page: this }); }
  async goto() {
    if (state.gotoFlaky) {
      state.gotoFlaky = false; // fail once, succeed on the retry
      const e = new Error('TimeoutError: page.goto: Timeout 30000ms exceeded');
      e.name = 'TimeoutError';
      throw e;
    }
    return { status: () => 200 };
  }
  async waitForTimeout() { return undefined; }
  async evaluate() { throw new Error('not available in this mock'); }
}

module.exports = { Page, Locator, expect: () => { throw new Error('expect should never be invoked by the healer'); } };
`;
fs.writeFileSync(path.join(pwDir, 'index.js'), MOCK);

/* ── Child scenario: two fresh processes (baseline, then heal) ───────────────
//   Child A (domBroken=false): passing run → registry written.
//   Child B (domBroken=true):  heal run → marker healed_passed.
//   Child B also exercises the goto adaptive-sync retry.
// ─────────────────────────────────────────────────────────────────────────── */
const CHILD_A = `
const { Page } = require('@playwright/test');
(async () => {
  const page = new Page();
  await page.getByRole('button', { name: 'Submit' }).click();
  console.log('CHILD_A_OK');
  process.exit(0);
})().catch((e) => { console.error('CHILD_A_FATAL', e); process.exit(1); });
`;
const CHILD_B = `
const { Page } = require('@playwright/test');
(async () => {
  const page = new Page();
  try {
    await page.getByRole('button', { name: 'Submit' }).click();
    console.log('CHILD_B_OK_HEALED_CLICK');
  } catch (e) {
    console.log('CHILD_B_FAIL', e.message.slice(0, 140));
  }
  try {
    const res = await page.goto('https://fixture.test/checkout');
    console.log('CHILD_B_GOTO_OK status=' + (res && res.status ? res.status() : 'n/a'));
  } catch (e) {
    console.log('CHILD_B_GOTO_FAIL', e.message.slice(0, 140));
  }
  process.exit(0);
})().catch((e) => { console.error('CHILD_B_FATAL', e); process.exit(1); });
`;

// Rewrite the mock so domBroken is env-driven (cleaner than closure hacks)
const MOCK2 = MOCK.replace(
  'const state = { domBroken: false, gotoFlaky: true };',
  "const state = { domBroken: process.env.FIXTURE_DOM_BROKEN === '1', gotoFlaky: process.env.FIXTURE_GOTO_FLAKY === '1' };"
);
fs.writeFileSync(path.join(pwDir, 'index.js'), MOCK2);
fs.writeFileSync(path.join(ROOT, 'childA.js'), CHILD_A);
fs.writeFileSync(path.join(ROOT, 'childB.js'), CHILD_B);

const runChild = (file, extraEnv) =>
  spawnSync(process.execPath, [path.join(ROOT, file)], {
    cwd: ROOT,
    env: {
      ...CHILD_ENV_OPTS,
      NODE_OPTIONS: `--require ${HEALER}`,
      PACC_RUNTIME_HEALING: '1',
      PACC_PROJECT_ROOT: ROOT,
      PACC_EXECUTION_ID: 'RUN-HEAL-TEST',
      ...extraEnv,
    },
    encoding: 'utf-8',
    timeout: 60000,
  });

console.log('→ Child A: baseline run records the fingerprint');
const a = runChild('childA.js', { FIXTURE_DOM_BROKEN: '0', FIXTURE_GOTO_FLAKY: '0' });
process.stdout.write(a.stdout);
process.stderr.write(a.stderr.split('\n').slice(0, 6).join('\n') + '\n');

const registryPath = path.join(ROOT, '.pacc', 'locator-registry.json');
check('baseline run succeeded', /CHILD_A_OK/.test(a.stdout));
check('fingerprint registry written by the healer', fs.existsSync(registryPath));
let registry = {};
try {
  registry = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
} catch { /* counted below */ }
const regKeys = Object.keys(registry);
check('registry contains a role+name selector key', regKeys.some((k) => k.includes('internal:role=button')));
const fp = regKeys.map((k) => registry[k]).find(Boolean) || {};
check('fingerprint captured data-testid', fp.dataTestId === 'submit-order');

console.log('→ Child B: UI renamed the button label; healer must re-attach mid-step');
const b = runChild('childB.js', { FIXTURE_DOM_BROKEN: '1', FIXTURE_GOTO_FLAKY: '1' });
process.stdout.write(b.stdout);
process.stderr.write(b.stderr.split('\n').slice(0, 6).join('\n') + '\n');

check('healed locator click resolved (test would PASS)', /CHILD_B_OK_HEALED_CLICK/.test(b.stdout));
check('goto recovered after ONE adaptive retry', /CHILD_B_GOTO_OK/.test(b.stdout));
const markers = [...b.stdout.matchAll(/@@PACC_RUNTIME_HEAL@@(.*)$/gm)].map((m) => {
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}).filter(Boolean);
check('at least two structured heal markers emitted', markers.length >= 2);
const locatorHeal = markers.find((m) => m.heal_type === 'locator' && m.outcome === 'healed_passed');
check('locator heal marker: fingerprint_heuristic strategy', !!locatorHeal && locatorHeal.strategy === 'fingerprint_heuristic');
check('locator heal marker: healed to getByTestId', !!locatorHeal && /getByTestId/.test(String(locatorHeal.healed_locator)));
check('locator heal marker: original reconstructed in source notation', !!locatorHeal && /getByRole/.test(String(locatorHeal.original_locator)));
const timeoutHeal = markers.find((m) => m.heal_type === 'timeout' && m.outcome === 'healed_passed');
check('timeout heal marker: adaptive_sync_wait strategy', !!timeoutHeal && timeoutHeal.strategy === 'adaptive_sync_wait');

const historyPath = path.join(ROOT, '.pacc', 'locator-history.json');
check('history persisted to .pacc/locator-history.json', fs.existsSync(historyPath));
let history = [];
try {
  history = JSON.parse(fs.readFileSync(historyPath, 'utf-8'));
} catch { /* counted above */ }
check('history records the healed_passed outcome(s)', history.some((h) => h.outcome === 'healed_passed'));

// expect() must be unreachable from the healer: it never requires('@playwright/test') expect flows.
const healerSrc = fs.readFileSync(HEALER, 'utf-8');
check('healer never patches expect()', !/expect[\s.\[]/.test(healerSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));

/* ── Source-notation reconstruction unit checks (via marker output) ────── */
const srcHealed = locatorHeal && String(locatorHeal.original_locator);
check('original locator is source-notation, not internal engine notation', !!srcHealed && !srcHealed.includes('internal:'));

/* ── Cleanup ───────────────────────────────────────────────────────────── */
try {
  fs.rmSync(ROOT, { recursive: true, force: true });
} catch {
  /* best effort */
}

console.log('');
if (failures > 0) {
  console.error(`RUNTIME HEALER SMOKE: ${failures} FAILURE(S)`);
  process.exit(1);
}
console.log('RUNTIME HEALER SMOKE: ALL CHECKS PASSED');
