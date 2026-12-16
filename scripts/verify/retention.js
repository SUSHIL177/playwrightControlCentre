/**
 * Deterministic artifact-retention verification (no network or user data touched).
 *
 * Uses an isolated PACC data root to verify the configured retention count across
 * execution folders, healer report bundles, and per-project source backups. It also
 * proves that active runs and symlinks are not removed.
 *
 * Run with `npm run verify:retention` (builds first).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'pacc-retention-'));
process.env.PACC_DATA_DIR = path.join(WORK, 'data');
const root = path.join(__dirname, '..', '..', 'dist-electron');
let passed = 0;
const failures = [];
const check = (name, condition) => {
  if (condition) {
    passed += 1;
    console.log(`✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`✗ FAIL ${name}`);
  }
};

function createItem(directory, name, ageMinutes, isDirectory = true) {
  const target = path.join(directory, name);
  if (isDirectory) fs.mkdirSync(target, { recursive: true });
  else fs.writeFileSync(target, `fixture ${name}`);
  const timestamp = new Date(Date.now() - ageMinutes * 60_000);
  fs.utimesSync(target, timestamp, timestamp);
  return target;
}

function exists(directory, name) {
  return fs.existsSync(path.join(directory, name));
}

(async () => {
  try {
    const { initDb, getDb } = require(path.join(root, 'main', 'database', 'db.js'));
    await initDb();
    const db = getDb();
    const { SettingsService } = require(path.join(root, 'main', 'services', 'SettingsService.js'));
    const { artifactRetentionService } = require(path.join(root, 'main', 'services', 'ArtifactRetentionService.js'));
    const settings = new SettingsService();

    let current = settings.getSettings();
    check('fresh settings default to retaining 50 items in each category', current.artifactRetentionCount === 50);
    current = settings.saveSettings({ ...current, artifactRetentionCount: 5_000 });
    check('retention setting is bounded to a safe maximum of 2,000', current.artifactRetentionCount === 2_000);
    current = settings.saveSettings({ ...current, artifactRetentionCount: 2 });
    check('configured retention count round-trips through settings and the retention service', current.artifactRetentionCount === 2 && artifactRetentionService.getConfiguredRetentionCount() === 2);

    const executionRoot = path.join(process.env.PACC_DATA_DIR, 'executions');
    fs.mkdirSync(executionRoot, { recursive: true });
    const executionItems = [
      ['RUN-ACTIVE', 60],
      ['RUN-OLD-A', 50],
      ['RUN-OLD-B', 40],
      ['RUN-KEEP-2', 20],
      ['RUN-KEEP-1', 10],
    ];
    executionItems.forEach(([name, age]) => createItem(executionRoot, name, age));
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO execution_batches (
        id, project_id, description, mode, environment, browsers, status, start_time,
        html_report_path, json_report_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('RUN-ACTIVE', 'retention-project', 'active retention fixture', 'full', 'test', '["chromium"]', 'running', now, '', '');

    const healingRoot = path.join(process.env.PACC_DATA_DIR, 'healing-reports');
    fs.mkdirSync(healingRoot, { recursive: true });
    const healingItems = [
      ['REPORT-OLD-A', 40],
      ['REPORT-OLD-B', 30],
      ['REPORT-KEEP-2', 20],
      ['REPORT-KEEP-1', 10],
    ];
    healingItems.forEach(([name, age], index) => createItem(healingRoot, name, age, index % 2 === 0));

    const projectRoot = path.join(WORK, 'fixture-project');
    const backupRoot = path.join(projectRoot, '.pw-control-center-backups');
    fs.mkdirSync(backupRoot, { recursive: true });
    const backupItems = [
      ['BACKUP-OLD', 30],
      ['BACKUP-KEEP-2', 20],
      ['BACKUP-KEEP-1', 10],
    ];
    backupItems.forEach(([name, age]) => createItem(backupRoot, name, age));
    const outsideTarget = path.join(WORK, 'outside-backup-target');
    fs.mkdirSync(outsideTarget, { recursive: true });
    fs.writeFileSync(path.join(outsideTarget, 'must-survive.txt'), 'not managed by PACC');
    const symlinkPath = path.join(backupRoot, 'external-link');
    fs.symlinkSync(outsideTarget, symlinkPath, 'dir');
    const externalBackupRoot = path.join(outsideTarget, '.pw-control-center-backups');
    fs.mkdirSync(externalBackupRoot, { recursive: true });
    ['EXTERNAL-OLD-A', 'EXTERNAL-OLD-B', 'EXTERNAL-KEEP-2', 'EXTERNAL-KEEP-1'].forEach((name, index) => createItem(externalBackupRoot, name, 40 - index * 10));
    const symlinkedProjectRoot = path.join(WORK, 'symlinked-project');
    fs.symlinkSync(outsideTarget, symlinkedProjectRoot, 'dir');

    db.prepare(`
      INSERT INTO projects (
        id, name, root_path, test_dir, browsers_installed, projects_configured, reporters,
        npm_scripts, validation_status, validation_messages, created_at, last_scanned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('retention-project', 'Retention fixture', projectRoot, 'tests', '[]', '[]', '[]', '{}', 'valid', '[]', now, now);
    db.prepare(`
      INSERT INTO projects (
        id, name, root_path, test_dir, browsers_installed, projects_configured, reporters,
        npm_scripts, validation_status, validation_messages, created_at, last_scanned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('symlinked-retention-project', 'Symlinked fixture', symlinkedProjectRoot, 'tests', '[]', '[]', '[]', '{}', 'valid', '[]', now, now);

    const result = settings.cleanOldArtifacts();
    check('cleanup reports the configured per-category retention count', result.retentionCount === 2);
    check('cleanup prunes only execution folders beyond the newest two and active runs', result.deletedExecutionDirectories === 2);
    check('cleanup prunes both files and folders from healer report storage', result.deletedHealingReports === 2);
    check('cleanup prunes project backups without following symlinks', result.deletedBackupSnapshots === 1 && result.errors.length === 0);
    check('the two newest execution folders remain', exists(executionRoot, 'RUN-KEEP-1') && exists(executionRoot, 'RUN-KEEP-2'));
    check('an active execution folder remains even when it is older than the retention window', exists(executionRoot, 'RUN-ACTIVE'));
    check('old execution folders are removed', !exists(executionRoot, 'RUN-OLD-A') && !exists(executionRoot, 'RUN-OLD-B'));
    check('the two newest healer reports remain while older reports are removed', exists(healingRoot, 'REPORT-KEEP-1') && exists(healingRoot, 'REPORT-KEEP-2') && !exists(healingRoot, 'REPORT-OLD-A') && !exists(healingRoot, 'REPORT-OLD-B'));
    check('the two newest source backups remain while the old backup is removed', exists(backupRoot, 'BACKUP-KEEP-1') && exists(backupRoot, 'BACKUP-KEEP-2') && !exists(backupRoot, 'BACKUP-OLD'));
    check('external symlink targets are never deleted or traversed', fs.lstatSync(symlinkPath).isSymbolicLink() && fs.existsSync(path.join(outsideTarget, 'must-survive.txt')));
    check('cleanup refuses to prune through a symlinked project root', fs.lstatSync(symlinkedProjectRoot).isSymbolicLink() && ['EXTERNAL-OLD-A', 'EXTERNAL-OLD-B', 'EXTERNAL-KEEP-2', 'EXTERNAL-KEEP-1'].every((name) => exists(externalBackupRoot, name)));
    check('cleanup returns no filesystem errors for the fixture', result.errors.length === 0);

    console.log(failures.length === 0
      ? `\nARTIFACT RETENTION CHECKS: ALL PASSED (${passed})`
      : `\nARTIFACT RETENTION CHECKS: ${failures.length} FAILED (${passed} passed)`);
    process.exitCode = failures.length === 0 ? 0 : 1;
  } finally {
    fs.rmSync(WORK, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error('Artifact retention verification crashed:', error);
  fs.rmSync(WORK, { recursive: true, force: true });
  process.exitCode = 1;
});
