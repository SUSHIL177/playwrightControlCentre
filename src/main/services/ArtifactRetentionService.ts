import fs from 'fs';
import path from 'path';
import { ArtifactRetentionResult } from '../../shared/types';
import { getDb } from '../database/db';
import { executionsRoot, tenantDataRoot } from '../platform/tenant';
import { assertPathWithinRoot } from '../utils/pathSecurity';

const DEFAULT_RETENTION_COUNT = 50;
const MAX_RETENTION_COUNT = 2_000;
const BACKUP_DIRECTORY = '.pw-control-center-backups';

function normalizeCount(value: unknown): number {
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
export class ArtifactRetentionService {
  getConfiguredRetentionCount(): number {
    try {
      const row = getDb().prepare("SELECT value FROM app_settings WHERE key = 'main_settings'").get() as { value?: string } | undefined;
      if (!row?.value) return DEFAULT_RETENTION_COUNT;
      const settings = JSON.parse(row.value);
      return normalizeCount(settings?.artifactRetentionCount);
    } catch {
      return DEFAULT_RETENTION_COUNT;
    }
  }

  cleanOldArtifacts(retentionCount = this.getConfiguredRetentionCount()): ArtifactRetentionResult {
    const count = normalizeCount(retentionCount);
    const errors: string[] = [];
    let deletedExecutionDirectories = 0;
    let deletedHealingReports = 0;
    let deletedBackupSnapshots = 0;

    try {
      deletedExecutionDirectories = this.pruneExecutionArtifacts(count, errors);
    } catch (error: any) {
      errors.push(`Execution artifacts: ${error?.message || String(error)}`);
    }
    try {
      deletedHealingReports = this.pruneHealingReports(count, errors);
    } catch (error: any) {
      errors.push(`Healing reports: ${error?.message || String(error)}`);
    }

    try {
      const projects = getDb().prepare('SELECT root_path FROM projects').all() as Array<{ root_path: string }>;
      for (const project of projects) {
        if (!project?.root_path) continue;
        try {
          deletedBackupSnapshots += this.pruneProjectBackups(project.root_path, count, errors);
        } catch (error: any) {
          errors.push(`Backups in ${project.root_path}: ${error?.message || String(error)}`);
        }
      }
    } catch (error: any) {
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

  pruneExecutionArtifacts(retentionCount = this.getConfiguredRetentionCount(), errors: string[] = []): number {
    const root = executionsRoot();
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return 0;
    const activeIds = new Set<string>();
    try {
      const rows = getDb().prepare("SELECT id FROM execution_batches WHERE status = 'running'").all() as Array<{ id: string }>;
      rows.forEach((row) => activeIds.add(String(row.id)));
    } catch {
      /* A report-only/older database may not have execution metadata available. */
    }
    return this.pruneEntries(root, normalizeCount(retentionCount), errors, activeIds);
  }

  pruneHealingReports(retentionCount = this.getConfiguredRetentionCount(), errors: string[] = []): number {
    const root = path.join(tenantDataRoot(), 'healing-reports');
    return this.pruneEntries(root, normalizeCount(retentionCount), errors);
  }

  pruneProjectBackups(projectRoot: string, retentionCount = this.getConfiguredRetentionCount(), errors: string[] = []): number {
    const root = path.resolve(projectRoot);
    try {
      const projectStat = fs.lstatSync(root);
      // A project-root symlink can point the cleanup job outside the configured project tree.
      // Be conservative: do not prune source backups through a symlinked project root.
      if (projectStat.isSymbolicLink() || !projectStat.isDirectory()) return 0;
    } catch {
      return 0;
    }
    const backupRoot = assertPathWithinRoot(root, path.join(root, BACKUP_DIRECTORY));
    return this.pruneEntries(backupRoot, normalizeCount(retentionCount), errors);
  }

  private pruneEntries(root: string, retentionCount: number, errors: string[], preserveNames: Set<string> = new Set()): number {
    let rootStat: fs.Stats;
    try {
      const linkStat = fs.lstatSync(root);
      if (linkStat.isSymbolicLink() || !linkStat.isDirectory()) return 0;
      rootStat = fs.statSync(root);
    } catch {
      return 0;
    }
    void rootStat;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (error: any) {
      errors.push(`${root}: ${error?.message || String(error)}`);
      return 0;
    }

    const candidates = entries.flatMap((entry) => {
      if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) return [];
      const absolute = assertPathWithinRoot(root, path.join(root, entry.name));
      try {
        const stat = fs.lstatSync(absolute);
        if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) return [];
        return [{ name: entry.name, absolute, modifiedAt: stat.mtimeMs }];
      } catch {
        return [];
      }
    });
    candidates.sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name));

    const keep = new Set(candidates.slice(0, retentionCount).map((entry) => entry.name));
    preserveNames.forEach((name) => keep.add(name));
    let deleted = 0;
    for (const entry of candidates) {
      if (keep.has(entry.name)) continue;
      try {
        const current = fs.lstatSync(entry.absolute);
        if (current.isSymbolicLink()) continue;
        fs.rmSync(entry.absolute, { recursive: current.isDirectory(), force: true });
        deleted += 1;
      } catch (error: any) {
        errors.push(`${entry.absolute}: ${error?.message || String(error)}`);
      }
    }
    return deleted;
  }
}

export const artifactRetentionService = new ArtifactRetentionService();
export default artifactRetentionService;
