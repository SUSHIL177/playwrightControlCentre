"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runtimeHealingService = exports.RuntimeHealingService = void 0;
/**
 * Runtime Healing Service — persists the structured `@@PACC_RUNTIME_HEAL@@` events
 * emitted by the injected Playwright preload (src/main/runtime/pwRuntimeHealer.cjs),
 * serves them to the UI, and applies "Sync to Source File" for locator heals.
 *
 * Source sync safety protocol (mirrors the Framework Auditor):
 *   1. Only locator heals can be synced (timeout heals have no source expression).
 *   2. The target file must live inside the project root (assertPathWithinRoot).
 *   3. Exact literal match is tried first; if the user's formatting drifted, a
 *      whitespace/quote-tolerant regex is tried. If neither matches, the edit is
 *      REFUSED with a clear message — never a blind write.
 *   4. The original file is backed up to .pw-control-center-backups/<ts>/<relpath>
 *      before any write.
 */
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const db_1 = require("../database/db");
const pathSecurity_1 = require("../utils/pathSecurity");
const SOURCE_FILE_RE = /\.(spec|test|e2e)\.[cm]?[jt]sx?$/i;
const ANY_SOURCE_RE = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs|vue|svelte)$/i;
const SKIP_DIRS = new Set([
    'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'coverage',
    'playwright-report', 'test-results', 'blob-report', '.next', '.nuxt', '.cache',
    '.pw-control-center-backups', '.pacc',
]);
const MAX_WALK_FILES = 4000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_DEPTH = 10;
const mapRow = (r) => ({
    id: r.id,
    executionId: r.execution_id,
    projectId: r.project_id ?? null,
    specFile: r.spec_file ?? null,
    lineNumber: r.line_number ?? null,
    testTitle: r.test_title ?? null,
    healType: r.heal_type,
    originalLocator: r.original_locator ?? null,
    healedLocator: r.healed_locator ?? null,
    strategy: r.strategy ?? 'fingerprint_heuristic',
    confidence: typeof r.confidence === 'number' ? r.confidence : Number(r.confidence ?? 0),
    outcome: r.outcome === 'heal_failed' ? 'heal_failed' : 'healed_passed',
    detail: r.detail ?? null,
    sourceSynced: Boolean(r.source_synced),
    timestamp: r.timestamp,
});
/** Formatting-tolerant regex source for a literal expression (whitespace & quotes drift). */
const tolerantPattern = (literal) => {
    // 1) escape regex metacharacters (spaces survive untouched),
    // 2) raw spaces → flexible whitespace, single quotes → either quote style.
    const flex = literal
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/ /g, '\\s*')
        .replace(/'/g, "['\"]");
    return new RegExp(flex);
};
const walkSourceFiles = (root) => {
    const found = [];
    const visit = (dir, depth) => {
        if (depth > MAX_DEPTH || found.length >= MAX_WALK_FILES)
            return;
        let entries;
        try {
            entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (found.length >= MAX_WALK_FILES)
                return;
            const full = path_1.default.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.'))
                    continue;
                visit(full, depth + 1);
            }
            else if (entry.isFile() && ANY_SOURCE_RE.test(entry.name)) {
                try {
                    if (fs_1.default.statSync(full).size <= MAX_FILE_BYTES)
                        found.push(full);
                }
                catch {
                    /* skip unreadable */
                }
            }
        }
    };
    visit(root, 0);
    return found;
};
class RuntimeHealingService {
    /**
     * Persist one raw healer marker. Never throws — a broken heal report must not
     * break the execution pipeline. Returns the stored (or null) event.
     */
    record(executionId, projectId, evt) {
        try {
            const db = (0, db_1.getDb)();
            const id = (0, crypto_1.randomUUID)();
            const confidence = Number(evt?.confidence);
            const outcome = evt?.outcome === 'heal_failed' ? 'heal_failed' : 'healed_passed';
            const healType = evt?.heal_type === 'timeout' ? 'timeout' : 'locator';
            const row = {
                id,
                execution_id: executionId,
                project_id: projectId ?? null,
                spec_file: evt?.spec_file ?? null,
                line_number: Number.isFinite(Number(evt?.line_number)) ? Number(evt?.line_number) : null,
                test_title: evt?.test_title ?? null,
                heal_type: healType,
                original_locator: evt?.original_locator ?? null,
                healed_locator: evt?.healed_locator ?? null,
                strategy: evt?.strategy ?? 'fingerprint_heuristic',
                confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0,
                outcome,
                detail: evt?.detail ?? null,
                source_synced: 0,
                timestamp: evt?.timestamp && !Number.isNaN(Date.parse(evt.timestamp)) ? evt.timestamp : new Date().toISOString(),
            };
            db.prepare(`INSERT INTO runtime_healing_events (
          id, execution_id, project_id, spec_file, line_number, test_title,
          heal_type, original_locator, healed_locator, strategy, confidence,
          outcome, detail, source_synced, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, row.execution_id, row.project_id, row.spec_file, row.line_number, row.test_title, row.heal_type, row.original_locator, row.healed_locator, row.strategy, row.confidence, row.outcome, row.detail, row.source_synced, row.timestamp);
            return mapRow(row);
        }
        catch (err) {
            console.error('[RuntimeHealing] Failed to persist heal event:', err);
            return null;
        }
    }
    listForProject(projectId, limit = 200) {
        const db = (0, db_1.getDb)();
        const cap = Math.min(Math.max(Number(limit) || 200, 1), 1000);
        const rows = db
            .prepare('SELECT * FROM runtime_healing_events WHERE project_id = ? ORDER BY timestamp DESC LIMIT ?')
            .all(projectId, cap);
        return rows.map(mapRow);
    }
    listForExecution(executionId) {
        const db = (0, db_1.getDb)();
        const rows = db
            .prepare('SELECT * FROM runtime_healing_events WHERE execution_id = ? ORDER BY timestamp DESC')
            .all(executionId);
        return rows.map(mapRow);
    }
    deleteForProject(projectId) {
        (0, db_1.getDb)().prepare('DELETE FROM runtime_healing_events WHERE project_id = ?').run(projectId);
    }
    deleteForExecution(executionId) {
        (0, db_1.getDb)().prepare('DELETE FROM runtime_healing_events WHERE execution_id = ?').run(executionId);
    }
    /**
     * Replace the original locator expression with the healed one in the user's source.
     * Finds the literal in the spec file (or falls back to a bounded project-wide walk),
     * backs up the file, rewrites the FIRST occurrence, marks the event synced.
     */
    syncHealedLocatorToCode(eventId) {
        const db = (0, db_1.getDb)();
        const row = db.prepare('SELECT * FROM runtime_healing_events WHERE id = ?').get(eventId);
        if (!row)
            return { ok: false, message: 'Runtime healing event not found — refresh the history.' };
        if (row.source_synced)
            return { ok: true, message: 'Already synced to source.' };
        if (row.heal_type !== 'locator') {
            return { ok: false, message: 'Only locator heals can be synced to source — adaptive timeout retries have nothing to edit.' };
        }
        const original = row.original_locator;
        const healed = row.healed_locator;
        if (!original || !healed) {
            return { ok: false, message: 'This event carries no source expressions (heal did not produce a replacement).' };
        }
        if (!row.project_id)
            return { ok: false, message: 'This event is not linked to a project — cannot locate its source tree.' };
        const project = db.prepare('SELECT root_path FROM projects WHERE id = ?').get(row.project_id);
        if (!project?.root_path)
            return { ok: false, message: 'Project not found — re-import it first.' };
        const root = path_1.default.resolve(project.root_path);
        // ── Candidate file set ──
        const candidates = [];
        const pushCandidate = (p) => {
            try {
                const abs = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.isAbsolute(p) ? p : path_1.default.join(root, p));
                if (fs_1.default.existsSync(abs) && fs_1.default.statSync(abs).isFile() && !candidates.includes(abs))
                    candidates.push(abs);
            }
            catch {
                /* outside root or unreadable — skip */
            }
        };
        if (row.spec_file)
            pushCandidate(row.spec_file);
        // Spec files first (most likely), then the whole tree as a fallback.
        if (candidates.length === 0) {
            for (const f of walkSourceFiles(root))
                if (SOURCE_FILE_RE.test(f))
                    candidates.push(f);
        }
        if (candidates.length === 0) {
            for (const f of walkSourceFiles(root))
                candidates.push(f);
        }
        // ── Find the file containing the original expression ──
        let target = null;
        let matchedVia = null;
        for (const file of candidates) {
            let text;
            try {
                text = fs_1.default.readFileSync(file, 'utf-8');
            }
            catch {
                continue;
            }
            if (text.includes(original)) {
                target = file;
                matchedVia = 'exact';
                break;
            }
            const tol = tolerantPattern(original);
            if (tol.test(text)) {
                target = file;
                matchedVia = 'tolerant';
                break;
            }
        }
        if (!target) {
            return {
                ok: false,
                message: 'The original locator expression was not found in the spec or page objects ' +
                    `(searched ${candidates.length} file(s)). Apply this heal manually: replace \`${original}\` with \`${healed}\`.`,
            };
        }
        const originalText = fs_1.default.readFileSync(target, 'utf-8');
        const backupRel = path_1.default.join('.pw-control-center-backups', `runtime-heal-${new Date().toISOString().replace(/[:.]/g, '-')}`, path_1.default.relative(root, target));
        const backupAbs = path_1.default.join(root, backupRel);
        (0, pathSecurity_1.ensureDirSync)(path_1.default.dirname(backupAbs));
        fs_1.default.writeFileSync(backupAbs, originalText, 'utf-8');
        let updated;
        if (matchedVia === 'exact') {
            const idx = originalText.indexOf(original);
            updated = originalText.slice(0, idx) + healed + originalText.slice(idx + original.length);
        }
        else {
            updated = originalText.replace(tolerantPattern(original), healed);
        }
        (0, pathSecurity_1.assertPathWithinRoot)(root, target); // defense in depth before write
        fs_1.default.writeFileSync(target, updated, 'utf-8');
        db.prepare('UPDATE runtime_healing_events SET source_synced = 1 WHERE id = ?').run(eventId);
        const relTarget = path_1.default.relative(root, target).replace(/\\/g, '/');
        return {
            ok: true,
            message: `Synced to ${relTarget} (${matchedVia === 'exact' ? 'exact match' : 'whitespace/quote-tolerant match'}). Backup saved to ${backupRel}.`,
            backupPath: backupRel,
            file: target,
        };
    }
}
exports.RuntimeHealingService = RuntimeHealingService;
exports.runtimeHealingService = new RuntimeHealingService();
