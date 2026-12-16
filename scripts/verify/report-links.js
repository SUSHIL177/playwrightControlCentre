#!/usr/bin/env node
/**
 * Regression guard: archived Playwright HTML reports must be reachable from every PACC shell.
 *
 * The bug this prevents: report links were routed by `window.location.protocol`, so the Electron
 * dev window (served by Vite on :5173) believed it was "browser mode" and opened
 * `${origin}/reports/<id>/index.html`. Vite has no such route, its SPA fallback answered with
 * index.html, and the new tab showed the Control Center instead of the report.
 *
 * Checks:
 *   1. LocalBridgeServer serves /reports/<batchId>/index.html from the archived folder (+ assets,
 *      strict 404s for unknown batches and for path traversal).
 *   2. The RPC surface answers report actions with a /reports URL (never "open on the server").
 *   3. The Vite dev server proxies /reports, /api, /artifacts-file and /healthz to the bridge.
 *   4. The renderer routes reports through the shared helper instead of location.protocol.
 *
 * Usage: npm run build && node scripts/verify/report-links.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST_ELECTRON = path.join(ROOT, 'dist-electron');
let failures = 0;

function check(name, ok, extra = '') {
  if (ok) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.error(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

const get = (port, urlPath) =>
  new Promise((resolve) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      })
      .on('error', (err) => resolve({ status: 0, headers: {}, body: String(err) }));
  });

const rpc = (port, method, args) =>
  new Promise((resolve) => {
    const payload = JSON.stringify({ method, args });
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/rpc',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on('error', (err) => resolve({ status: 0, body: String(err) }));
    req.end(payload);
  });

async function main() {
  if (!fs.existsSync(path.join(DIST_ELECTRON, 'main', 'server', 'LocalBridgeServer.js'))) {
    console.error('dist-electron is missing — run "npm run build" first.');
    process.exit(1);
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacc-report-links-'));
  process.env.PACC_DATA_DIR = dataDir;
  const PORT = 17989;
  const BATCH = 'RUN-0001-20260101-120000-ABCD';
  const MARKER = 'PACC-REPORT-MARKER';

  const { initDb, getDb } = require(path.join(DIST_ELECTRON, 'main', 'database', 'db.js'));
  await initDb();
  const { LocalBridgeServer } = require(path.join(DIST_ELECTRON, 'main', 'server', 'LocalBridgeServer.js'));

  const stub = {};
  const bridge = new LocalBridgeServer(stub, stub, stub, stub, stub, stub, stub, stub, () => null);
  bridge.start(PORT);

  const reportDir = path.join(dataDir, 'executions', BATCH, 'html-report');
  fs.mkdirSync(reportDir, { recursive: true });
  const reportIndex = path.join(reportDir, 'index.html');
  fs.writeFileSync(reportIndex, `<!doctype html><html><body><h1 id="report">${MARKER}</h1></body></html>`);
  fs.writeFileSync(path.join(reportDir, 'data.zip'), 'PK-zip-fixture');

  const now = new Date().toISOString();
  const db = getDb();
  db.prepare(
    `INSERT OR REPLACE INTO projects (id,name,root_path,config_path,test_dir,playwright_version,node_version,browsers_installed,projects_configured,reporters,npm_scripts,has_ts_config,validation_status,validation_messages,created_at,last_scanned_at)
     VALUES ('p1','Fixture','${dataDir}/repos/fixture',NULL,'tests','1.0','v20','[]','[]','[]','{}',1,'valid','[]','${now}','${now}')`
  ).run();
  db.prepare(
    `INSERT OR REPLACE INTO execution_batches (id,project_id,description,mode,environment,browsers,tag,status,total_tests,passed,failed,skipped,timed_out,flaky,start_time,end_time,duration_ms,html_report_path,json_report_path)
     VALUES ('${BATCH}','p1','report link fixture','smoke','default','["chromium"]',NULL,'completed',2,2,0,0,0,0,'${now}','${now}',1200,'${reportIndex.replace(/'/g, "''")}','${path
      .join(dataDir, 'executions', BATCH, 'results.json')
      .replace(/'/g, "''")}')`
  ).run();

  console.log('\n[1] LocalBridgeServer serves archived reports');
  const report = await get(PORT, `/reports/${BATCH}/index.html`);
  check('report page 200', report.status === 200, `status ${report.status}`);
  check('report body is the Playwright report', report.body.includes(MARKER));
  check('report is not the Control Center SPA', !report.body.includes('id="root"'));
  check('report carries its relaxed CSP', Boolean(report.headers['content-security-policy']));
  const asset = await get(PORT, `/reports/${BATCH}/data.zip`);
  check('report asset 200 (application/zip)', asset.status === 200 && /zip/.test(asset.headers['content-type'] || ''));
  const missing = await get(PORT, '/reports/RUN-9999-20260101-000000-ZZZZ/index.html');
  check('unknown batch → 404 "Report not found."', missing.status === 404 && /Report not found/.test(missing.body));
  const traversal = await get(PORT, `/reports/${BATCH}/%2e%2e%2f%2e%2e%2fhub.sqlite`);
  check('path traversal blocked', traversal.status === 404);

  console.log('\n[2] RPC report actions answer with a /reports URL');
  const openResult = JSON.parse((await rpc(PORT, 'openReportInBrowser', [reportIndex])).body || '{}');
  check(
    'openReportInBrowser → /reports/<id>/index.html',
    openResult.ok === true && openResult.result === `/reports/${BATCH}/index.html`,
    JSON.stringify(openResult)
  );
  const hostResult = JSON.parse((await rpc(PORT, 'startReportHosting', [reportIndex])).body || '{}');
  check(
    'startReportHosting → /reports/<id>/index.html',
    hostResult.ok === true && hostResult.result === `/reports/${BATCH}/index.html`,
    JSON.stringify(hostResult)
  );

  console.log('\n[3] Vite dev server proxies backend routes');
  const viteConfig = fs.readFileSync(path.join(ROOT, 'vite.config.mts'), 'utf8');
  for (const route of ['/api', '/reports', '/artifacts-file', '/healthz']) {
    check(`proxy for ${route}`, viteConfig.includes(`bridged('${route}')`));
  }

  console.log('\n[4] Renderer routes reports by shell, not by protocol');
  const dashboard = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/DashboardPage.tsx'), 'utf8');
  const reportsCenter = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/ReportsCenterPage.tsx'), 'utf8');
  check('Dashboard uses openArchivedReport', /openArchivedReport\(/.test(dashboard));
  check('Reports Center uses openArchivedReport', /openArchivedReport\(/.test(reportsCenter));
  check(
    'no report link branches on window.location.protocol',
    !/location\.protocol[\s\S]{0,200}reports\//.test(dashboard) && !/location\.protocol[\s\S]{0,200}reports\//.test(reportsCenter)
  );

  bridge.server?.close?.();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* temp dir */
  }

  console.log(failures === 0 ? '\nREPORT LINK CHECKS PASSED\n' : `\n${failures} CHECK(S) FAILED\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('report-links verification crashed:', err);
  process.exit(1);
});
