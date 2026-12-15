"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.unifiedDiff = unifiedDiff;
exports.applyPlannedWrites = applyPlannedWrites;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const pathSecurity_1 = require("../utils/pathSecurity");
const BACKUP_ROOT = '.pw-control-center-backups';
function applyEdits(current, edits) {
    let out = current;
    for (const edit of edits) {
        if (!edit.before)
            return null;
        if (!out.includes(edit.before))
            return null;
        out = out.split(edit.before).join(edit.after);
    }
    return out;
}
/** Unified-diff text (single hunk set) for the side-by-side / copyable preview. */
function unifiedDiff(relativePath, before, after) {
    const a = before.length ? before.replace(/\r\n/g, '\n').split('\n') : [];
    const b = after.length ? after.replace(/\r\n/g, '\n').split('\n') : [];
    const header = [`--- a/${relativePath}`, `+++ b/${relativePath}`];
    // Guard against pathological file sizes — fall back to a summary hunk.
    if (a.length * b.length > 4_000_000) {
        return [...header, `@@ -1,${a.length} +1,${b.length} @@`, ...a.map((l) => `-${l}`), ...b.map((l) => `+${l}`)].join('\n');
    }
    // Longest-common-subsequence table → line-level diff.
    const n = a.length;
    const m = b.length;
    const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    const body = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            body.push(` ${a[i]}`);
            i += 1;
            j += 1;
        }
        else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
            body.push(`-${a[i]}`);
            i += 1;
        }
        else {
            body.push(`+${b[j]}`);
            j += 1;
        }
    }
    while (i < n)
        body.push(`-${a[i++]}`);
    while (j < m)
        body.push(`+${b[j++]}`);
    return [
        ...header,
        `@@ -1,${n} +1,${m} @@`,
        ...body.map((line) => (line.startsWith(' ') ? line : line)),
    ].join('\n');
}
function applyPlannedWrites(projectRoot, label, writes) {
    if (writes.length === 0)
        throw new Error('Nothing to apply — the change set is empty.');
    const root = path_1.default.resolve(projectRoot);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDirRel = path_1.default.join(BACKUP_ROOT, `${ts}-${label}`.replace(/[^A-Za-z0-9._-]/g, '-'));
    const backupDirAbs = path_1.default.join(root, backupDirRel);
    // Phase 1 — validate every target and compute final content (no writes yet).
    const plans = [];
    for (const write of writes) {
        const abs = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.resolve(root, write.relativePath));
        const rel = path_1.default.relative(root, abs).replace(/\\/g, '/');
        if (!rel || rel.startsWith('..'))
            throw new Error(`Refusing to write outside the project: ${write.relativePath}`);
        if (rel.startsWith(BACKUP_ROOT))
            throw new Error('Refusing to write inside the backup directory.');
        const exists = fs_1.default.existsSync(abs);
        const current = exists ? fs_1.default.readFileSync(abs, 'utf-8') : null;
        if (write.action === 'create' && exists) {
            throw new Error(`${rel} already exists — use "update existing" mode to modify it.`);
        }
        if (write.action === 'modify') {
            if (current == null)
                throw new Error(`${rel} does not exist — use "new script" mode to create it.`);
            if (write.originalCode !== undefined && current !== write.originalCode) {
                throw new Error(`${rel} changed on disk since it was generated — re-generate and review the diff again.`);
            }
        }
        let content = write.proposedCode;
        if (write.edits && write.edits.length > 0 && current != null) {
            const patched = applyEdits(current, write.edits);
            if (patched != null && write.action === 'modify')
                content = patched;
        }
        plans.push({ write, abs, rel, current, content });
    }
    // Phase 2 — timestamped backups + manifest.
    (0, pathSecurity_1.ensureDirSync)(backupDirAbs);
    const manifestFiles = [];
    for (const plan of plans) {
        if (plan.current != null) {
            const flat = plan.rel.replace(/[\\/]/g, '__') + '.bak';
            fs_1.default.writeFileSync(path_1.default.join(backupDirAbs, flat), plan.current, 'utf-8');
            manifestFiles.push({ rel: plan.rel, bak: path_1.default.relative(root, path_1.default.join(backupDirAbs, flat)).replace(/\\/g, '/'), created: false });
        }
        else {
            manifestFiles.push({ rel: plan.rel, bak: null, created: true });
        }
    }
    fs_1.default.writeFileSync(path_1.default.join(backupDirAbs, 'manifest.json'), JSON.stringify({ label, createdAt: new Date().toISOString(), files: manifestFiles }, null, 2), 'utf-8');
    // Phase 3 — write.
    const appliedFiles = [];
    try {
        for (const plan of plans) {
            (0, pathSecurity_1.ensureDirSync)(path_1.default.dirname(plan.abs));
            fs_1.default.writeFileSync(plan.abs, plan.content, 'utf-8');
            appliedFiles.push(plan.rel);
        }
    }
    catch (err) {
        throw new Error(`Write failed after ${appliedFiles.length} file(s); backups are in ${backupDirRel}: ${err?.message || err}`);
    }
    return { appliedFiles, backupDir: backupDirRel.replace(/\\/g, '/') };
}
