"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.artifactRetentionService = exports.ArtifactRetentionService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const db_1 = require("../database/db");
const tenant_1 = require("../platform/tenant");
const pathSecurity_1 = require("../utils/pathSecurity");
const DEFAULT_RETENTION_COUNT = 50;
const MAX_RETENTION_COUNT = 2_000;
const BACKUP_DIRECTORY = '.pw-control-center-backups';
function normalizeCount(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed)
        ? Math.max(1, Math.min(MAX_RETENTION_COUNT, Math.floor(parsed)))
        : DEFAULT_RETENTION_COUNT;
}
/**
 * Retention for generated execution artifacts, healer bundles, and source backups.
 * All deletion is confined to known PACC-owned directories, skips symlinks, and leaves
 * active execution folders alone. Methods are synchronous so callers can apply retention
 * immediately after the artifact that should be kept has been written.
 */
class ArtifactRetentionService {
    getConfiguredRetentionCount() {
        try {
            const row = (0, db_1.getDb)().prepare("SELECT value FROM app_settings WHERE key = 'main_settings'").get();
            if (!row?.value)
                return DEFAULT_RETENTION_COUNT;
            const settings = JSON.parse(row.value);
            return normalizeCount(settings?.artifactRetentionCount);
        }
        catch {
            return DEFAULT_RETENTION_COUNT;
        }
    }
    cleanOldArtifacts(retentionCount = this.getConfiguredRetentionCount()) {
        const count = normalizeCount(retentionCount);
        const errors = [];
        let deletedExecutionDirectories = 0;
        let deletedHealingReports = 0;
        let deletedBackupSnapshots = 0;
        try {
            deletedExecutionDirectories = this.pruneExecutionArtifacts(count, errors);
        }
        catch (error) {
            errors.push(`Execution artifacts: ${error?.message || String(error)}`);
        }
        try {
            deletedHealingReports = this.pruneHealingReports(count, errors);
        }
        catch (error) {
            errors.push(`Healing reports: ${error?.message || String(error)}`);
        }
        try {
            const projects = (0, db_1.getDb)().prepare('SELECT root_path FROM projects').all();
            for (const project of projects) {
                if (!project?.root_path)
                    continue;
                try {
                    deletedBackupSnapshots += this.pruneProjectBackups(project.root_path, count, errors);
                }
                catch (error) {
                    errors.push(`Backups in ${project.root_path}: ${error?.message || String(error)}`);
                }
            }
        }
        catch (error) {
            errors.push(`Project backups: ${error?.message || String(error)}`);
        }
        return {
            retentionCount: count,
            deletedExecutionDirectories,
            deletedHealingReports,
            deletedBackupSnapshots,
            errors,
        };
    }
    pruneExecutionArtifacts(retentionCount = this.getConfiguredRetentionCount(), errors = []) {
        const root = (0, tenant_1.executionsRoot)();
        if (!fs_1.default.existsSync(root) || !fs_1.default.statSync(root).isDirectory())
            return 0;
        const activeIds = new Set();
        try {
            const rows = (0, db_1.getDb)().prepare("SELECT id FROM execution_batches WHERE status = 'running'").all();
            rows.forEach((row) => activeIds.add(String(row.id)));
        }
        catch {
            /* A report-only/older database may not have execution metadata available. */
        }
        return this.pruneEntries(root, normalizeCount(retentionCount), errors, activeIds);
    }
    pruneHealingReports(retentionCount = this.getConfiguredRetentionCount(), errors = []) {
        const root = path_1.default.join((0, tenant_1.tenantDataRoot)(), 'healing-reports');
        return this.pruneEntries(root, normalizeCount(retentionCount), errors);
    }
    pruneProjectBackups(projectRoot, retentionCount = this.getConfiguredRetentionCount(), errors = []) {
        const root = path_1.default.resolve(projectRoot);
        try {
            const projectStat = fs_1.default.lstatSync(root);
            // A project-root symlink can point the cleanup job outside the configured project tree.
            // Be conservative: do not prune source backups through a symlinked project root.
            if (projectStat.isSymbolicLink() || !projectStat.isDirectory())
                return 0;
        }
        catch {
            return 0;
        }
        const backupRoot = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, BACKUP_DIRECTORY));
        return this.pruneEntries(backupRoot, normalizeCount(retentionCount), errors);
    }
    pruneEntries(root, retentionCount, errors, preserveNames = new Set()) {
        let rootStat;
        try {
            const linkStat = fs_1.default.lstatSync(root);
            if (linkStat.isSymbolicLink() || !linkStat.isDirectory())
                return 0;
            rootStat = fs_1.default.statSync(root);
        }
        catch {
            return 0;
        }
        void rootStat;
        let entries;
        try {
            entries = fs_1.default.readdirSync(root, { withFileTypes: true });
        }
        catch (error) {
            errors.push(`${root}: ${error?.message || String(error)}`);
            return 0;
        }
        const candidates = entries.flatMap((entry) => {
            if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()))
                return [];
            const absolute = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, entry.name));
            try {
                const stat = fs_1.default.lstatSync(absolute);
                if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
                    return [];
                return [{ name: entry.name, absolute, modifiedAt: stat.mtimeMs }];
            }
            catch {
                return [];
            }
        });
        candidates.sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name));
        const keep = new Set(candidates.slice(0, retentionCount).map((entry) => entry.name));
        preserveNames.forEach((name) => keep.add(name));
        let deleted = 0;
        for (const entry of candidates) {
            if (keep.has(entry.name))
                continue;
            try {
                const current = fs_1.default.lstatSync(entry.absolute);
                if (current.isSymbolicLink())
                    continue;
                fs_1.default.rmSync(entry.absolute, { recursive: current.isDirectory(), force: true });
                deleted += 1;
            }
            catch (error) {
                errors.push(`${entry.absolute}: ${error?.message || String(error)}`);
            }
        }
        return deleted;
    }
}
exports.ArtifactRetentionService = ArtifactRetentionService;
exports.artifactRetentionService = new ArtifactRetentionService();
exports.default = exports.artifactRetentionService;
