import fs from 'fs';
import path from 'path';
import { assertPathWithinRoot, ensureDirSync } from '../utils/pathSecurity';

/**
 * Shared "write with a safety net" helper used by the deterministic Flow Studio and the
 * multi-agent orchestrator. Every apply is:
 *   1. validated (every path resolved inside the project root, never inside the backup dir),
 *   2. backed up ("<root>/.pw-control-center-backups/<ts>-<label>/…bak" + manifest.json),
 *   3. written atomically-ish (all writes happen after every validation passes).
 */
export interface PlannedWrite {
  /** Project-relative path, forward slashes. */
  relativePath: string;
  action: 'create' | 'modify';
  proposedCode: string;
  /** Optional literal insertions applied against the live file (drift-tolerant patch). */
  edits?: Array<{ before: string; after: string }>;
  /** When present and the file no longer matches, the apply is refused as "drifted". */
  originalCode?: string;
}

export interface ApplyOutcome {
  appliedFiles: string[];
  backupDir: string;
}

const BACKUP_ROOT = '.pw-control-center-backups';

function applyEdits(current: string, edits: Array<{ before: string; after: string }>): string | null {
  let out = current;
  for (const edit of edits) {
    if (!edit.before) return null;
    if (!out.includes(edit.before)) return null;
    out = out.split(edit.before).join(edit.after);
  }
  return out;
}

/** Unified-diff text (single hunk set) for the side-by-side / copyable preview. */
export function unifiedDiff(relativePath: string, before: string, after: string): string {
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
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const body: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      body.push(` ${a[i]}`);
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      body.push(`-${a[i]}`);
      i += 1;
    } else {
      body.push(`+${b[j]}`);
      j += 1;
    }
  }
  while (i < n) body.push(`-${a[i++]}`);
  while (j < m) body.push(`+${b[j++]}`);

  return [
    ...header,
    `@@ -1,${n} +1,${m} @@`,
    ...body.map((line) => (line.startsWith(' ') ? line : line)),
  ].join('\n');
}

export function applyPlannedWrites(projectRoot: string, label: string, writes: PlannedWrite[]): ApplyOutcome {
  if (writes.length === 0) throw new Error('Nothing to apply — the change set is empty.');
  const root = path.resolve(projectRoot);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDirRel = path.join(BACKUP_ROOT, `${ts}-${label}`.replace(/[^A-Za-z0-9._-]/g, '-'));
  const backupDirAbs = path.join(root, backupDirRel);

  interface Plan {
    write: PlannedWrite;
    abs: string;
    rel: string;
    current: string | null;
    content: string;
  }

  // Phase 1 — validate every target and compute final content (no writes yet).
  const plans: Plan[] = [];
  for (const write of writes) {
    const abs = assertPathWithinRoot(root, path.resolve(root, write.relativePath));
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..')) throw new Error(`Refusing to write outside the project: ${write.relativePath}`);
    if (rel.startsWith(BACKUP_ROOT)) throw new Error('Refusing to write inside the backup directory.');
    const exists = fs.existsSync(abs);
    const current = exists ? fs.readFileSync(abs, 'utf-8') : null;

    if (write.action === 'create' && exists) {
      throw new Error(`${rel} already exists — use "update existing" mode to modify it.`);
    }
    if (write.action === 'modify') {
      if (current == null) throw new Error(`${rel} does not exist — use "new script" mode to create it.`);
      if (write.originalCode !== undefined && current !== write.originalCode) {
        throw new Error(`${rel} changed on disk since it was generated — re-generate and review the diff again.`);
      }
    }

    let content = write.proposedCode;
    if (write.edits && write.edits.length > 0 && current != null) {
      const patched = applyEdits(current, write.edits);
      if (patched != null && write.action === 'modify') content = patched;
    }
    plans.push({ write, abs, rel, current, content });
  }

  // Phase 2 — timestamped backups + manifest.
  ensureDirSync(backupDirAbs);
  const manifestFiles: Array<{ rel: string; bak: string | null; created: boolean }> = [];
  for (const plan of plans) {
    if (plan.current != null) {
      const flat = plan.rel.replace(/[\\/]/g, '__') + '.bak';
      fs.writeFileSync(path.join(backupDirAbs, flat), plan.current, 'utf-8');
      manifestFiles.push({ rel: plan.rel, bak: path.relative(root, path.join(backupDirAbs, flat)).replace(/\\/g, '/'), created: false });
    } else {
      manifestFiles.push({ rel: plan.rel, bak: null, created: true });
    }
  }
  fs.writeFileSync(
    path.join(backupDirAbs, 'manifest.json'),
    JSON.stringify({ label, createdAt: new Date().toISOString(), files: manifestFiles }, null, 2),
    'utf-8'
  );

  // Phase 3 — write.
  const appliedFiles: string[] = [];
  try {
    for (const plan of plans) {
      ensureDirSync(path.dirname(plan.abs));
      fs.writeFileSync(plan.abs, plan.content, 'utf-8');
      appliedFiles.push(plan.rel);
    }
  } catch (err: any) {
    throw new Error(`Write failed after ${appliedFiles.length} file(s); backups are in ${backupDirRel}: ${err?.message || err}`);
  }

  return { appliedFiles, backupDir: backupDirRel.replace(/\\/g, '/') };
}
