"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LEGACY_DB_FILE_NAME = exports.DB_FILE_NAME = exports.PersistentSqliteDB = void 0;
exports.initDb = initDb;
exports.flushDb = flushDb;
exports.desktopDbPath = desktopDbPath;
exports.openUserDatabase = openUserDatabase;
exports.openRawDatabase = openRawDatabase;
exports.closeUserDatabase = closeUserDatabase;
exports.getLatestBatchRow = getLatestBatchRow;
exports.listFailureRowsForBatch = listFailureRowsForBatch;
exports.listProposalRowsForBatch = listProposalRowsForBatch;
exports.getDb = getDb;
const sql_js_1 = __importDefault(require("sql.js"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const pathSecurity_1 = require("../utils/pathSecurity");
const tenant_1 = require("../platform/tenant");
class PersistentSqliteDB {
    rawDb;
    filePath;
    transactionDepth = 0;
    savepointSequence = 0;
    flushSequence = 0;
    constructor(rawDb, filePath) {
        this.rawDb = rawDb;
        this.filePath = filePath;
    }
    exec(sql) {
        this.rawDb.exec(sql);
        if (this.transactionDepth === 0)
            this.flush();
    }
    prepare(sql) {
        return {
            run: (...params) => {
                const stmt = this.rawDb.prepare(sql);
                try {
                    stmt.bind(params);
                    stmt.step();
                }
                finally {
                    stmt.free();
                }
                if (this.transactionDepth === 0)
                    this.flush();
            },
            /** Execute a small write now but defer the synchronous sql.js snapshot flush. */
            runDeferred: (...params) => {
                const stmt = this.rawDb.prepare(sql);
                try {
                    stmt.bind(params);
                    stmt.step();
                }
                finally {
                    stmt.free();
                }
            },
            get: (...params) => {
                const stmt = this.rawDb.prepare(sql);
                try {
                    stmt.bind(params);
                    if (stmt.step()) {
                        return stmt.getAsObject();
                    }
                    return undefined;
                }
                finally {
                    stmt.free();
                }
            },
            all: (...params) => {
                const stmt = this.rawDb.prepare(sql);
                const rows = [];
                try {
                    stmt.bind(params);
                    while (stmt.step()) {
                        rows.push(stmt.getAsObject());
                    }
                    return rows;
                }
                finally {
                    stmt.free();
                }
            },
        };
    }
    transaction(fn) {
        return (...args) => {
            // Reject declared async callbacks before they can execute their first write. A generic
            // thenable is also checked below and rolled back; callers must complete I/O before opening
            // a transaction because sql.js transactions are deliberately synchronous.
            if (fn.constructor?.name === 'AsyncFunction') {
                throw new Error('PersistentSqliteDB transactions must be synchronous.');
            }
            // sql.js runs synchronously on the main event loop, so writes cannot interleave inside
            // this callback. SAVEPOINTs make nested service transactions safe instead of accidentally
            // committing or rolling back their caller's work.
            const outermost = this.transactionDepth === 0;
            const savepoint = `pacc_nested_${++this.savepointSequence}`;
            this.rawDb.exec(outermost ? 'BEGIN IMMEDIATE;' : `SAVEPOINT ${savepoint};`);
            this.transactionDepth += 1;
            try {
                const result = fn(...args);
                if (result && typeof result.then === 'function') {
                    throw new Error('PersistentSqliteDB transactions must be synchronous.');
                }
                this.transactionDepth -= 1;
                this.rawDb.exec(outermost ? 'COMMIT;' : `RELEASE SAVEPOINT ${savepoint};`);
                if (outermost)
                    this.flush();
                return result;
            }
            catch (err) {
                this.transactionDepth = Math.max(0, this.transactionDepth - 1);
                try {
                    if (outermost)
                        this.rawDb.exec('ROLLBACK;');
                    else
                        this.rawDb.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};`);
                }
                catch (rollbackError) {
                    console.error('[SQLite Rollback Error]:', rollbackError);
                }
                throw err;
            }
        };
    }
    flush() {
        let temporaryPath = '';
        try {
            (0, pathSecurity_1.ensureDirSync)(path_1.default.dirname(this.filePath));
            const exported = this.rawDb.export();
            // Replace the database atomically so two same-process writes or a crash during a flush
            // cannot leave a partially-written SQLite image on disk.
            temporaryPath = `${this.filePath}.${process.pid}.${++this.flushSequence}.tmp`;
            fs_1.default.writeFileSync(temporaryPath, Buffer.from(exported), { mode: 0o600 });
            fs_1.default.renameSync(temporaryPath, this.filePath);
        }
        catch (err) {
            if (temporaryPath) {
                try {
                    fs_1.default.unlinkSync(temporaryPath);
                }
                catch { /* best effort */ }
            }
            console.error('[SQLite Flush Error]:', err);
        }
    }
}
exports.PersistentSqliteDB = PersistentSqliteDB;
let dbInstance = null;
const userDatabases = new Map();
const databasesByPath = new Map();
const openingDatabasesByPath = new Map();
const userDatabasePaths = new Map();
function databaseCacheKey(filePath) {
    const resolved = path_1.default.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
async function openDatabase(filePath, migrate = true) {
    const cacheKey = databaseCacheKey(filePath);
    const cached = databasesByPath.get(cacheKey);
    if (cached)
        return cached;
    const pending = openingDatabasesByPath.get(cacheKey);
    if (pending)
        return pending;
    // sql.js initialization is async. Cache the in-flight open by canonical path so concurrent
    // requests cannot load two stale in-memory snapshots of one file and overwrite each other.
    const opening = (async () => {
        const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
        const SQL = await (0, sql_js_1.default)({ locateFile: () => wasmPath });
        const resolvedPath = path_1.default.resolve(filePath);
        (0, pathSecurity_1.ensureDirSync)(path_1.default.dirname(resolvedPath));
        const existingBytes = fs_1.default.existsSync(resolvedPath) ? fs_1.default.readFileSync(resolvedPath) : undefined;
        const rawDb = existingBytes ? new SQL.Database(existingBytes) : new SQL.Database();
        const db = new PersistentSqliteDB(rawDb, resolvedPath);
        db.exec('PRAGMA foreign_keys = ON;');
        if (migrate)
            runMigrations(db);
        databasesByPath.set(cacheKey, db);
        return db;
    })();
    openingDatabasesByPath.set(cacheKey, opening);
    try {
        return await opening;
    }
    finally {
        if (openingDatabasesByPath.get(cacheKey) === opening)
            openingDatabasesByPath.delete(cacheKey);
    }
}
/** Canonical database file name (inside `<userData>/data/`). */
exports.DB_FILE_NAME = 'control-center.db';
/** Pre-1.16 installs used this name — migrated once, then kept untouched as a backup. */
exports.LEGACY_DB_FILE_NAME = 'playwright_control_center.sqlite';
/**
 * Desktop / single-tenant bootstrap. Settings, credentials metadata and all run history live in
 * `<userData>/data/control-center.db`; an existing legacy database is copied over once so
 * upgrades never lose data.
 */
async function initDb() {
    if (dbInstance)
        return dbInstance;
    const dataDir = path_1.default.join((0, tenant_1.defaultDataRoot)(), 'data');
    const dbPath = path_1.default.join(dataDir, exports.DB_FILE_NAME);
    const legacyPath = path_1.default.join(dataDir, exports.LEGACY_DB_FILE_NAME);
    if (!fs_1.default.existsSync(dbPath) && fs_1.default.existsSync(legacyPath)) {
        try {
            (0, pathSecurity_1.ensureDirSync)(dataDir);
            fs_1.default.copyFileSync(legacyPath, dbPath);
        }
        catch (err) {
            console.error('[SQLite Migration] Could not copy the legacy database:', err);
        }
    }
    dbInstance = await openDatabase(dbPath);
    return dbInstance;
}
/** Force the open database to disk synchronously (used after settings/credential writes). */
function flushDb() {
    try {
        dbInstance?.flush();
    }
    catch (err) {
        console.error('[SQLite Flush Error]:', err);
    }
}
/** Absolute path of the desktop database file (shown in Settings → storage info). */
function desktopDbPath() {
    return path_1.default.join((0, tenant_1.defaultDataRoot)(), 'data', exports.DB_FILE_NAME);
}
/**
 * Hosted mode: open (or create) the private database for one tenant. Every user gets a
 * fully separate SQLite file — no cross-user rows ever share a table. Databases stay
 * cached for the lifetime of the process.
 */
async function openUserDatabase(tenantRoot, userId) {
    const cached = userDatabases.get(userId);
    if (cached)
        return cached;
    const dataDir = path_1.default.join(tenantRoot, 'data');
    const dbPath = path_1.default.join(dataDir, exports.DB_FILE_NAME);
    const legacyPath = path_1.default.join(dataDir, exports.LEGACY_DB_FILE_NAME);
    if (!fs_1.default.existsSync(dbPath) && fs_1.default.existsSync(legacyPath)) {
        try {
            (0, pathSecurity_1.ensureDirSync)(dataDir);
            fs_1.default.copyFileSync(legacyPath, dbPath);
        }
        catch (err) {
            console.error('[SQLite Migration] Could not copy the legacy tenant database:', err);
        }
    }
    const db = await openDatabase(dbPath);
    userDatabases.set(userId, db);
    userDatabasePaths.set(userId, databaseCacheKey(dbPath));
    return db;
}
/** Hub database (web mode accounts/sessions). Shares the same migration runner minus app tables. */
async function openRawDatabase(filePath) {
    return openDatabase(filePath, false);
}
/** Drop a tenant's cached database handle (used when an account is deleted). */
function closeUserDatabase(userId) {
    const cached = userDatabases.get(userId);
    const cacheKey = userDatabasePaths.get(userId);
    userDatabases.delete(userId);
    userDatabasePaths.delete(userId);
    if (cached) {
        try {
            cached.flush();
        }
        catch {
            /* best effort — the file is being wiped anyway */
        }
        const stillReferenced = cacheKey && Array.from(userDatabasePaths.values()).includes(cacheKey);
        if (cacheKey && !stillReferenced && databasesByPath.get(cacheKey) === cached)
            databasesByPath.delete(cacheKey);
    }
}
function getLatestBatchRow(db, projectId) {
    const row = db
        .prepare(`SELECT id, start_time, status, total_tests, passed, failed, description
         FROM execution_batches
        WHERE project_id = ?
        ORDER BY start_time DESC
        LIMIT 1`)
        .get(projectId);
    return row ?? null;
}
/** Failure analyses recorded for exactly one execution batch (never older runs). */
function listFailureRowsForBatch(db, executionId) {
    return db
        .prepare('SELECT * FROM failure_analyses WHERE execution_id = ? ORDER BY created_at DESC')
        .all(executionId);
}
/** Healing proposals whose parent failure belongs to exactly one execution batch. */
function listProposalRowsForBatch(db, projectId, executionId) {
    return db
        .prepare(`SELECT p.* FROM healing_proposals p
         JOIN failure_analyses f ON f.id = p.failure_id
        WHERE p.project_id = ? AND f.execution_id = ?
        ORDER BY p.created_at DESC`)
        .all(projectId, executionId);
}
function getDb() {
    const tenantDb = (0, tenant_1.tenantContext)()?.db;
    if (tenantDb)
        return tenantDb;
    if (!dbInstance) {
        throw new Error('SQLite database has not been initialized yet.');
    }
    return dbInstance;
}
function runMigrations(db) {
    db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL UNIQUE,
      config_path TEXT,
      test_dir TEXT NOT NULL,
      playwright_version TEXT,
      node_version TEXT,
      browsers_installed TEXT NOT NULL,
      projects_configured TEXT NOT NULL,
      reporters TEXT NOT NULL,
      npm_scripts TEXT NOT NULL,
      has_ts_config INTEGER NOT NULL DEFAULT 1,
      validation_status TEXT NOT NULL,
      validation_messages TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_scanned_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS discovered_tests (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      full_title TEXT NOT NULL,
      suite_path TEXT NOT NULL,
      file_path TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      folder_path TEXT NOT NULL,
      line INTEGER NOT NULL,
      column INTEGER NOT NULL,
      tags TEXT NOT NULL,
      annotations TEXT NOT NULL,
      project_name TEXT NOT NULL,
      last_status TEXT,
      last_duration_ms INTEGER,
      retry_count INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS execution_batches (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      description TEXT NOT NULL,
      mode TEXT NOT NULL,
      environment TEXT NOT NULL,
      browsers TEXT NOT NULL,
      tag TEXT,
      status TEXT NOT NULL,
      total_tests INTEGER NOT NULL DEFAULT 0,
      passed INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0,
      timed_out INTEGER NOT NULL DEFAULT 0,
      flaky INTEGER NOT NULL DEFAULT 0,
      start_time TEXT NOT NULL,
      end_time TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      html_report_path TEXT NOT NULL,
      json_report_path TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS test_results (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      test_id TEXT NOT NULL,
      test_title TEXT NOT NULL,
      full_title TEXT NOT NULL,
      file_path TEXT NOT NULL,
      folder_path TEXT NOT NULL,
      browser TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      retry INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      stack_trace TEXT,
      screenshot_path TEXT,
      video_path TEXT,
      trace_path TEXT,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS failure_analyses (
      id TEXT PRIMARY KEY,
      result_id TEXT NOT NULL UNIQUE,
      execution_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      test_title TEXT NOT NULL,
      file_path TEXT NOT NULL,
      folder_path TEXT NOT NULL,
      browser TEXT NOT NULL,
      environment TEXT NOT NULL,
      error_message TEXT NOT NULL,
      stack_trace TEXT NOT NULL,
      screenshot_path TEXT,
      trace_path TEXT,
      category TEXT NOT NULL,
      classification TEXT NOT NULL,
      probable_root_cause TEXT NOT NULL,
      confidence REAL NOT NULL,
      evidence TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      healing_eligible INTEGER NOT NULL DEFAULT 0,
      manually_reclassified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS healing_proposals (
      id TEXT PRIMARY KEY,
      failure_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      test_title TEXT NOT NULL,
      target_file_path TEXT NOT NULL,
      original_code TEXT NOT NULL,
      proposed_code TEXT NOT NULL,
      explanation TEXT NOT NULL,
      confidence REAL NOT NULL,
      validation_status TEXT NOT NULL,
      validation_log TEXT,
      status TEXT NOT NULL,
      backup_file_path TEXT,
      created_at TEXT NOT NULL,
      applied_at TEXT
    );

    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      cron_expression TEXT NOT NULL,
      frequency_label TEXT NOT NULL,
      environment TEXT NOT NULL,
      browsers TEXT NOT NULL,
      mode TEXT NOT NULL,
      tag TEXT,
      workers INTEGER NOT NULL DEFAULT 4,
      headed INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      next_run_at TEXT,
      webhook_url TEXT,
      notify_email TEXT
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 0,
      is_fallback INTEGER NOT NULL DEFAULT 0,
      masked_key_hint TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_profiles_active ON ai_profiles(is_active);
    CREATE INDEX IF NOT EXISTS idx_ai_profiles_fallback ON ai_profiles(is_fallback);

    CREATE TABLE IF NOT EXISTS framework_audits (
      project_id TEXT PRIMARY KEY,
      generated_at TEXT NOT NULL,
      health_score INTEGER NOT NULL,
      category_scores TEXT NOT NULL,
      summary TEXT NOT NULL,
      findings TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS execution_batch_metrics (
      batch_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      samples INTEGER NOT NULL DEFAULT 0,
      cpu_avg REAL,
      cpu_peak REAL,
      mem_avg_mb REAL,
      mem_peak_mb REAL,
      mem_total_mb INTEGER NOT NULL DEFAULT 0,
      load1_peak REAL NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      roles TEXT NOT NULL,
      status TEXT NOT NULL,
      input TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      result_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_runs_project_started ON agent_runs(project_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status);

  `);
    // Runtime self-healing was removed — drop its telemetry table on installs that created it.
    db.exec('DROP TABLE IF EXISTS runtime_healing_events');
    // Column migrations for installs created before the columns existed
    // (SQLite has no ADD COLUMN IF NOT EXISTS).
    const batchCols = db.prepare('PRAGMA table_info(execution_batches)').all();
    if (!batchCols.some((c) => c.name === 'workers')) {
        db.exec('ALTER TABLE execution_batches ADD COLUMN workers INTEGER');
    }
    if (!batchCols.some((c) => c.name === 'workers_source')) {
        db.exec('ALTER TABLE execution_batches ADD COLUMN workers_source TEXT');
    }
    db.prepare(`UPDATE execution_batches SET status = 'stopped', end_time = ? WHERE status = 'running'`)
        .run(new Date().toISOString());
}
