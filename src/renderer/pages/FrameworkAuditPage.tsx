import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardCheck,
  RefreshCw,
  Loader2,
  AlertOctagon,
  AlertTriangle,
  Info,
  ShieldCheck,
  Boxes,
  Crosshair,
  Timer,
  FolderTree,
  Settings2,
  FileCode2,
  ChevronDown,
  ChevronRight,
  Download,
  Wand2,
  Undo2,
  CheckCircle2,
  ListChecks,
  TrendingUp,
  Gauge,
  Wrench,
  FileJson,
  FileText,
  Sparkles,
  Wrench as WrenchIcon,
  GitCompareArrows,
} from 'lucide-react';
import type {
  ApplyAuditFixRequest,
  AuditCategory,
  AuditFinding,
  AuditSeverity,
  FrameworkAuditReport,
  ProjectConfig,
} from '@shared/types';

/* ── Meta ─────────────────────────────────────────────────────────────────── */
const SEVERITY_META: Record<AuditSeverity, { label: string; chip: string; stripe: string; icon: React.ReactNode; weight: number }> = {
  critical: {
    label: 'Critical',
    chip: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
    stripe: 'bg-rose-500',
    icon: <AlertOctagon className="w-4 h-4 text-rose-400" />,
    weight: 4,
  },
  high: {
    label: 'High',
    chip: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    stripe: 'bg-amber-400',
    icon: <AlertTriangle className="w-4 h-4 text-amber-400" />,
    weight: 3,
  },
  medium: {
    label: 'Medium',
    chip: 'bg-yellow-500/15 text-yellow-300 border-yellow-500/40',
    stripe: 'bg-yellow-400',
    icon: <AlertTriangle className="w-4 h-4 text-yellow-400" />,
    weight: 2,
  },
  low: {
    label: 'Low',
    chip: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
    stripe: 'bg-sky-400',
    icon: <Info className="w-4 h-4 text-sky-400" />,
    weight: 1,
  },
};

const CATEGORY_META: Record<AuditCategory, { label: string; short: string; icon: React.ReactNode }> = {
  pom: { label: 'POM architecture', short: 'POM', icon: <Boxes className="w-4 h-4" /> },
  locators: { label: 'Locator strategy', short: 'Locators', icon: <Crosshair className="w-4 h-4" /> },
  sync: { label: 'Waits & synchronization', short: 'Waits & Sync', icon: <Timer className="w-4 h-4" /> },
  structure: { label: 'Structure & naming', short: 'Structure', icon: <FolderTree className="w-4 h-4" /> },
  config: { label: 'Configuration & execution', short: 'Config', icon: <Settings2 className="w-4 h-4" /> },
  typescript: { label: 'TypeScript & maintainability', short: 'TypeScript', icon: <FileCode2 className="w-4 h-4" /> },
};

type FilterTab = 'all' | AuditCategory;

const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: 'all', label: 'All Findings' },
  { id: 'pom', label: 'POM Violations' },
  { id: 'locators', label: 'Locator Issues' },
  { id: 'sync', label: 'Waits & Sync' },
  { id: 'structure', label: 'Structure & Naming' },
  { id: 'config', label: 'Config' },
  { id: 'typescript', label: 'TypeScript' },
];

const scoreColor = (score: number): string =>
  score >= 85 ? 'text-emerald-400' : score >= 70 ? 'text-amber-300' : 'text-rose-400';
const scoreBar = (score: number): string =>
  score >= 85 ? 'bg-emerald-500' : score >= 70 ? 'bg-amber-400' : 'bg-rose-500';
const scoreRing = (score: number): string =>
  score >= 85 ? 'stroke-emerald-500' : score >= 70 ? 'stroke-amber-400' : 'stroke-rose-500';

const severityOrder = (f: AuditFinding): number => {
  const statusBoost = f.status === 'open' ? 1000 : 0;
  return statusBoost + SEVERITY_META[f.severity].weight * 10 + (f.isAutoFixable ? 1 : 0);
};

/* ── Main page ─────────────────────────────────────────────────────────────── */
export const FrameworkAuditPage: React.FC<{
  project: ProjectConfig | null;
  /** Bumped by the app whenever an execution batch completes. */
  refreshKey?: number;
}> = ({ project, refreshKey = 0 }) => {
  const [report, setReport] = useState<FrameworkAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [applyAllBusy, setApplyAllBusy] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (mode: 'get' | 'run') => {
    if (!project) return;
    if (mode === 'run') setAnalyzing(true); else setLoading(true);
    setError(null);
    try {
      const result: FrameworkAuditReport | null =
        mode === 'run'
          ? await window.pwControlCenter.runFrameworkAudit(project.id)
          : await window.pwControlCenter.getFrameworkAudit(project.id);
      setReport(result ?? null);
    } catch (err: any) {
      console.error('[ControlCenter] Framework audit failed:', err);
      setError(err?.message || 'Framework audit failed.');
    } finally {
      setLoading(false);
      setAnalyzing(false);
    }
  }, [project?.id]);

  useEffect(() => {
    load('get');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, refreshKey]);

  // Close the export dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!exportMenuRef.current?.contains(e.target as Node)) setExportOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const refresh = useCallback(() => load('get'), [load]);

  const handleApplyAll = useCallback(async () => {
    if (!project) return;
    setApplyAllBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await window.pwControlCenter.applyAllAuditFixes(project.id);
      setNotice(res?.message || `Applied ${res?.applied ?? 0} fix(es).`);
      await refresh();
    } catch (err: any) {
      setError(err?.message || 'Batch apply failed.');
    } finally {
      setApplyAllBusy(false);
    }
  }, [project?.id, refresh]);

  const handleExport = useCallback(async (format: 'md' | 'json') => {
    if (!project) return;
    setExportOpen(false);
    setError(null);
    setNotice(null);
    try {
      const res = await window.pwControlCenter.exportAuditReport(project.id, format);
      if (res?.browserDownload && res.content) {
        const blob = new Blob([res.content], {
          type: format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.fileName || `framework-audit-${new Date().toISOString().slice(0, 10)}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setNotice('Report downloaded.');
        return;
      }
      if (res?.ok) {
        setNotice(res.message || `Exported to ${res.filePath}`);
      } else if (res?.cancelled) {
        setNotice('Export cancelled.');
      } else {
        setError(res?.message || 'Export failed.');
      }
    } catch (err: any) {
      setError(err?.message || 'Export failed.');
    }
  }, [project?.id]);

  const visibleFindings = useMemo(() => {
    if (!report) return [];
    const sorted = [...report.findings].sort((a, b) => severityOrder(b) - severityOrder(a));
    return filter === 'all' ? sorted : sorted.filter((f) => f.category === filter);
  }, [report, filter]);

  const tabCounts = useMemo(() => {
    const counts: Record<FilterTab, number> = { all: report?.findings.length ?? 0, pom: 0, locators: 0, sync: 0, structure: 0, config: 0, typescript: 0 };
    for (const f of report?.findings ?? []) counts[f.category] += 1;
    return counts;
  }, [report]);

  const safeFixCount = report?.findings.filter((f) => f.status === 'open' && f.isAutoFixable).length ?? 0;

  if (!project) {
    return <div className="p-8 text-slate-400">Import a project first — the audit runs automatically when a project lands.</div>;
  }

  const summary = report?.summary;

  return (
    <div className="p-6 space-y-5 max-w-[1280px]">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <ClipboardCheck className="w-5 h-5 text-cyan-400" />
            Framework Auditor
          </h1>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl">
            Static analysis of the imported project — package.json, tsconfig, playwright.config.ts, page objects and
            every spec — against framework best practices: POM architecture, locator stability, sync hygiene, structure,
            configuration and TypeScript. Deterministic analysis with optional AI enrichment. Every code finding ships a
            POM-strict refactor (readonly locators in the page object, atomic methods, assertions stay in the spec);
            review the diff, edit it, then apply it — backups and one-click rollback included.
          </p>
          <p className="text-[10px] mt-1.5 inline-flex items-center gap-1.5 font-semibold text-cyan-300/90 bg-cyan-500/10 border border-cyan-500/25 rounded-md px-2 py-0.5">
            <Gauge className="w-3 h-3" />
            {report
              ? `Persisted in SQLite — ${report.summary.total} findings · ${report.summary.autoFixable} auto-fixable · runs on import + on demand`
              : 'Runs automatically when a project is imported'}
          </p>
        </div>

        <div className="flex items-start gap-2 shrink-0 flex-wrap justify-end">
          {/* Export dropdown */}
          <div className="relative" ref={exportMenuRef}>
            <button
              onClick={() => setExportOpen((v) => !v)}
              disabled={!report}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
              title="Export the audit as a Markdown PR doc or machine-readable JSON"
            >
              <Download className="w-3.5 h-3.5" />
              Export Audit Report
              <ChevronDown className="w-3 h-3 text-slate-500" />
            </button>
            {exportOpen && (
              <div className="absolute right-0 mt-1.5 w-56 rounded-lg border border-pw-border bg-pw-panel shadow-xl shadow-black/40 z-30 overflow-hidden">
                <button
                  onClick={() => handleExport('md')}
                  className="w-full text-left px-3 py-2.5 hover:bg-slate-800 flex items-start gap-2.5"
                >
                  <FileText className="w-4 h-4 text-violet-300 mt-0.5 shrink-0" />
                  <span>
                    <span className="block text-xs font-semibold text-slate-100">Markdown (.md)</span>
                    <span className="block text-[10px] text-slate-500">PR-ready review doc — score breakdown, impact table, diffs</span>
                  </span>
                </button>
                <button
                  onClick={() => handleExport('json')}
                  className="w-full text-left px-3 py-2.5 hover:bg-slate-800 flex items-start gap-2.5 border-t border-pw-border/60"
                >
                  <FileJson className="w-4 h-4 text-sky-300 mt-0.5 shrink-0" />
                  <span>
                    <span className="block text-xs font-semibold text-slate-100">JSON (.json)</span>
                    <span className="block text-[10px] text-slate-500">Machine-readable report for CI gates & tooling</span>
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Apply all safe fixes */}
          <button
            onClick={handleApplyAll}
            disabled={!report || safeFixCount === 0 || applyAllBusy}
            className="px-3 py-1.5 rounded-lg bg-cyan-700 hover:bg-cyan-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
            title="Applies every open auto-fixable finding (POM refactors first, then selector/wait fixes) — each file is backed up before it is written"
          >
            {applyAllBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
            {applyAllBusy ? 'Applying…' : `Apply All Safe POM Fixes${safeFixCount > 0 ? ` (${safeFixCount})` : ''}`}
          </button>

          {/* Re-analyze */}
          <div className="flex flex-col items-end gap-1">
            <button
              onClick={() => load('run')}
              disabled={analyzing || loading}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 border border-cyan-500/30"
            >
              {analyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {analyzing ? 'Re-analyzing…' : 'Re-Analyze Project'}
            </button>
            {report && (
              <span className="text-[9px] text-slate-500 tabular-nums">
                Last scan {new Date(report.generatedAt).toLocaleString()}
              </span>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-rose-200 hover:text-white font-semibold">Dismiss</button>
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="text-emerald-200 hover:text-white font-semibold">Dismiss</button>
        </div>
      )}

      {/* ── Health gauge + category scores ─────────────────────────────── */}
      <div className="grid lg:grid-cols-[auto_1fr] gap-4 items-stretch">
        <div className="bg-pw-panel border border-pw-border rounded-2xl p-5 flex items-center gap-5 pacc-lift">
          <HealthGauge score={report?.healthScore ?? null} />
          <div className="space-y-1 min-w-[150px]">
            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Framework Health</div>
            <div className="text-[11px] text-slate-400 leading-snug">
              {report
                ? report.healthScore >= 85
                  ? 'Healthy framework — keep the standards you have.'
                  : report.healthScore >= 70
                    ? 'Solid base, with findings worth fixing before the next merge.'
                    : 'Structural issues are compounding — prioritize the critical findings.'
                : 'No audit yet — it runs on import, or hit Re-Analyze.'}
            </div>
            {summary && (
              <div className="text-[10px] text-slate-500 pt-1">
                <span className="font-semibold text-rose-300">{summary.critical} critical</span> ·{' '}
                <span className="font-semibold text-amber-300">{summary.high} high</span> · {summary.medium} medium ·{' '}
                {summary.low} low
                <br />
                {summary.applied} applied · <span className="text-slate-300">{summary.open} open</span>
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
          {(Object.keys(CATEGORY_META) as AuditCategory[]).map((cat) => {
            const meta = CATEGORY_META[cat];
            const score = report?.categoryScores?.[cat];
            return (
              <div key={cat} className="bg-pw-panel border border-pw-border rounded-xl p-3 flex flex-col min-w-0">
                <div className="flex items-center gap-1.5 text-slate-400">
                  {meta.icon}
                  <span className="text-[9px] font-bold uppercase tracking-wider truncate" title={meta.label}>{meta.short}</span>
                </div>
                <div className={`text-xl font-bold tabular-nums mt-1.5 leading-none ${score == null ? 'text-slate-600' : scoreColor(score)}`}>
                  {score == null ? '—' : score}
                  <span className="text-[10px] font-semibold text-slate-600">/100</span>
                </div>
                <div className="mt-1.5 h-1 rounded-full bg-slate-800 overflow-hidden">
                  <div className={`h-full ${score == null ? 'bg-slate-800' : scoreBar(score)}`} style={{ width: `${score ?? 0}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Filter tabs ─────────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 text-[11px] flex-wrap">
        <span className="text-slate-500 font-semibold uppercase tracking-wide">Show:</span>
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              className={`px-2.5 py-1 rounded-full border font-semibold transition-colors ${
                active
                  ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                  : 'border-pw-border text-slate-400 hover:text-slate-100'
              }`}
            >
              {tab.label} ({tabCounts[tab.id]})
            </button>
          );
        })}
      </div>

      {/* ── Findings ─────────────────────────────────────────────────────── */}
      {loading && !report && (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="pacc-shimmer h-24 border border-pw-border" />
          ))}
        </div>
      )}

      {!loading && !report && (
        <div className="p-10 text-center border border-cyan-500/25 rounded-2xl bg-cyan-500/5">
          <ClipboardCheck className="w-10 h-10 text-cyan-400 mx-auto mb-3" />
          <h2 className="text-base font-bold text-cyan-300">No audit yet</h2>
          <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
            The audit runs automatically on import; for older projects, trigger it now. It re-reads every file from disk.
          </p>
          <button
            onClick={() => load('run')}
            disabled={analyzing}
            className="mt-4 px-4 py-2 rounded-lg bg-cyan-700 hover:bg-cyan-600 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60"
          >
            {analyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            {analyzing ? 'Analyzing…' : 'Run the audit'}
          </button>
        </div>
      )}

      {report && visibleFindings.length === 0 && (
        <div className="p-10 text-center border border-emerald-500/30 rounded-2xl bg-emerald-500/5">
          <ShieldCheck className="w-10 h-10 text-emerald-400 mx-auto mb-3" />
          <h2 className="text-base font-bold text-emerald-300">
            {filter === 'all' ? 'Framework is clean' : 'No findings in this category'}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {filter === 'all' ? 'Every checked best practice passes on the current source.' : 'Try another category tab.'}
          </p>
        </div>
      )}

      <div className={`space-y-3 transition-opacity duration-200 ${analyzing || loading ? 'opacity-50 pointer-events-none' : ''}`} aria-busy={analyzing || loading}>
        {visibleFindings.map((finding) => (
          <FindingCard
            key={finding.id}
            projectId={project.id}
            finding={finding}
            expanded={expandedId === finding.id}
            onToggle={() => setExpandedId((prev) => (prev === finding.id ? null : finding.id))}
            onChanged={refresh}
            onNotice={setNotice}
            onError={setError}
          />
        ))}
      </div>

      {report && (
        <p className="text-[10px] text-slate-600 flex items-center gap-1.5 pt-1">
          <Gauge className="w-3.5 h-3.5" />
          Health score — every finding deducts points from 100 (critical −20 · high −10 · medium −5 · low −2), floored at 0.
          Applied findings keep their deduction until the next audit. Scanned at {new Date(report.generatedAt).toLocaleString()}.
        </p>
      )}
    </div>
  );
};

/* ── Health gauge (SVG) ───────────────────────────────────────────────────── */
const HealthGauge: React.FC<{ score: number | null }> = ({ score }) => {
  const R = 56;
  const C = 2 * Math.PI * R;
  const pct = score == null ? 0 : Math.max(0, Math.min(100, score)) / 100;
  return (
    <div className="relative w-[132px] h-[132px] shrink-0">
      <svg viewBox="0 0 132 132" className="w-full h-full -rotate-90">
        <circle cx="66" cy="66" r={R} strokeWidth="12" fill="none" className="stroke-slate-800" />
        <circle
          cx="66"
          cy="66"
          r={R}
          strokeWidth="12"
          fill="none"
          strokeLinecap="round"
          className={`${scoreRing(score ?? 0)} transition-all duration-700`}
          strokeDasharray={C}
          strokeDashoffset={C * (1 - pct)}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className={`text-3xl font-extrabold tabular-nums leading-none ${score == null ? 'text-slate-600' : scoreColor(score)}`}>
          {score == null ? '—' : score}
        </span>
        <span className="text-[8px] font-bold uppercase tracking-widest text-slate-500 mt-1">/ 100</span>
      </div>
    </div>
  );
};

/* ── One audit finding ─────────────────────────────────────────────────────── */
const FindingCard: React.FC<{
  projectId: string;
  finding: AuditFinding;
  expanded: boolean;
  onToggle: () => void;
  onChanged: () => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}> = ({ projectId, finding, expanded, onToggle, onChanged, onNotice, onError }) => {
  const sev = SEVERITY_META[finding.severity];
  const cat = CATEGORY_META[finding.category];
  const isApplied = finding.status === 'applied';
  const isRolledBack = finding.status === 'rolledback';

  // Editable proposed code per file change (diff viewer edits land here).
  const [edited, setEdited] = useState<Record<number, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rollbackConfirm, setRollbackConfirm] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    // Re-seed edits from the finding whenever a fresh audit result arrives.
    setEdited({});
    setConfirming(false);
    setRollbackConfirm(false);
    setLocalError(null);
  }, [finding.id, finding.status, finding.fileChanges.map((c) => c.proposedCode.length).join(',')]);

  const changeCount = finding.fileChanges.length;
  const editedCount = Object.entries(edited).filter(([i, v]) => finding.fileChanges[Number(i)]?.proposedCode !== v).length;

  const applyNow = async () => {
    setBusy(true);
    setLocalError(null);
    const editedChanges = Object.entries(edited)
      .filter(([i, v]) => finding.fileChanges[Number(i)]?.proposedCode !== v)
      .map(([i, v]) => ({ index: Number(i), proposedCode: v }));
    const req: ApplyAuditFixRequest = { projectId, findingId: finding.id, ...(editedChanges.length ? { editedChanges } : {}) };
    try {
      const res = await window.pwControlCenter.applyAuditFix(req);
      if (res?.ok) {
        setConfirming(false);
        onNotice(res.message || 'Fix applied.');
        onChanged();
      } else {
        setLocalError(res?.message || 'The fix was refused.');
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Apply failed.');
    } finally {
      setBusy(false);
    }
  };

  const rollbackNow = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      const res = await window.pwControlCenter.rollbackAuditFix(projectId, finding.id);
      if (res?.ok) {
        setRollbackConfirm(false);
        onNotice(res.message || 'Rolled back.');
        onChanged();
      } else {
        setLocalError(res?.message || 'Rollback failed.');
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Rollback failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`bg-pw-panel border rounded-xl overflow-hidden pacc-animate-in ${isApplied ? 'border-emerald-500/30' : 'border-pw-border'}`}>
      <button onClick={onToggle} className="w-full text-left flex items-stretch" aria-expanded={expanded}>
        <div className={`w-1.5 shrink-0 ${isApplied ? 'bg-emerald-500' : sev.stripe}`} />
        <div className="flex-1 min-w-0 p-4">
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <span className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase tracking-wide ${sev.chip} shrink-0`}>
              {SEVERITY_META[finding.severity].label}
            </span>
            <span className="inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wide text-slate-500 shrink-0">
              {cat.icon}
              <span className="hidden sm:inline">{cat.short}</span>
            </span>
            {finding.isAutoFixable && (
              <span className="inline-flex items-center gap-1 text-[8px] font-bold uppercase tracking-wide text-cyan-300/90 bg-cyan-500/10 border border-cyan-500/25 rounded px-1.5 py-0.5 shrink-0">
                <Wand2 className="w-2.5 h-2.5" /> Auto-fixable
              </span>
            )}
            {finding.aiEnriched && (
              <span className="inline-flex items-center gap-1 text-[8px] font-bold uppercase tracking-wide text-violet-300/90 bg-violet-500/10 border border-violet-500/25 rounded px-1.5 py-0.5 shrink-0" title="Refined by the configured AI provider; structure verified deterministically">
                <Sparkles className="w-2.5 h-2.5" /> AI-enriched
              </span>
            )}
            {isApplied && (
              <span className="inline-flex items-center gap-1 text-[8px] font-bold uppercase tracking-wide text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded px-1.5 py-0.5 shrink-0">
                <CheckCircle2 className="w-2.5 h-2.5" /> Applied{finding.appliedAt ? ` · ${new Date(finding.appliedAt).toLocaleTimeString()}` : ''}
              </span>
            )}
            {isRolledBack && (
              <span className="inline-flex items-center gap-1 text-[8px] font-bold uppercase tracking-wide text-slate-400 bg-slate-500/10 border border-pw-border rounded px-1.5 py-0.5 shrink-0">
                <Undo2 className="w-2.5 h-2.5" /> Rolled back
              </span>
            )}
            <span className="text-[9px] font-mono text-slate-600 shrink-0 hidden md:inline">{finding.ruleId}</span>
            <span className="ml-auto shrink-0 text-slate-500">
              {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </span>
          </div>
          <div className="mt-1.5 text-xs font-semibold text-slate-100 leading-snug">{finding.title}</div>
          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-500 min-w-0">
            {finding.file && (
              <span className="font-mono truncate" title={finding.file}>{finding.file}{finding.line ? `:${finding.line}` : ''}</span>
            )}
          </div>
          <p className="mt-1.5 text-[11px] text-emerald-100/80 leading-snug line-clamp-2">
            <span className="font-semibold text-emerald-400">Impact: </span>{finding.impactSummary}
          </p>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-pw-border/70 p-4 space-y-3">
          <p className="text-[11px] text-slate-400 leading-snug">{finding.detail}</p>

          {finding.fileChanges.length > 0 ? (
            <>
              {/* ── POM-strict file changes with editable side-by-side diff ── */}
              {finding.fileChanges.map((change, idx) => {
                const current = edited[idx] ?? change.proposedCode;
                const isCreate = change.action === 'create';
                const added = diffLineCount(change.originalCode, current);
                return (
                  <div key={idx} className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 overflow-hidden">
                    <div className="px-3 pt-2.5 flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`text-[8px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded border shrink-0 ${isCreate ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10' : 'text-amber-300 border-amber-500/30 bg-amber-500/10'}`}>
                          {isCreate ? 'Create file' : 'Modify file'}
                        </span>
                        <span className="text-[10px] font-mono text-cyan-200 truncate" title={change.targetRelativePath}>{change.targetRelativePath}</span>
                      </div>
                      <span className="text-[9px] text-slate-500 shrink-0 inline-flex items-center gap-1">
                        <GitCompareArrows className="w-3 h-3" /> {added.added} addition{added.added === 1 ? '' : 's'} · {added.removed} removal{added.removed === 1 ? '' : 's'}
                      </span>
                    </div>
                    <p className="px-3 pt-1 text-[9px] text-cyan-200/60 leading-snug">{change.diffExplanation}</p>

                    <div className="grid lg:grid-cols-2 gap-2 p-2.5">
                      {/* Original */}
                      <div className="rounded-lg border border-rose-500/20 bg-slate-950/50 overflow-hidden min-w-0">
                        <div className="px-2 py-1 text-[8px] font-bold uppercase tracking-widest text-rose-300/80 border-b border-rose-500/10 bg-rose-500/5 flex items-center justify-between">
                          <span>Original</span>
                          <span className="text-slate-600 normal-case font-mono">{change.originalCode ? `${change.originalCode.split('\n').length} lines` : 'new file'}</span>
                        </div>
                        <pre className="max-h-80 overflow-auto text-[10px] leading-snug font-mono text-rose-100/80 p-2 whitespace-pre-wrap break-all">
                          {change.originalCode || '(file does not exist yet — it will be created)'}
                        </pre>
                      </div>
                      {/* Proposed — editable */}
                      <div className="rounded-lg border border-emerald-500/20 bg-slate-950/50 overflow-hidden min-w-0">
                        <div className="px-2 py-1 text-[8px] font-bold uppercase tracking-widest text-emerald-300/80 border-b border-emerald-500/10 bg-emerald-500/5 flex items-center justify-between gap-2">
                          <span>Proposed — editable</span>
                          {edited[idx] !== undefined && edited[idx] !== change.proposedCode && (
                            <button
                              onClick={() => setEdited((prev) => { const next = { ...prev }; delete next[idx]; return next; })}
                              className="text-[8px] normal-case text-slate-400 hover:text-white font-semibold"
                            >
                              Reset edits
                            </button>
                          )}
                        </div>
                        <textarea
                          value={current}
                          onChange={(e) => setEdited((prev) => ({ ...prev, [idx]: e.target.value }))}
                          spellCheck={false}
                          className="w-full h-80 resize-y bg-transparent text-[10px] leading-snug font-mono text-emerald-100/90 p-2 outline-none whitespace-pre overflow-auto"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Apply / rollback row */}
              <div className="flex flex-wrap items-center gap-2">
                {!isApplied && finding.isAutoFixable && (
                  <>
                    {!confirming ? (
                      <button
                        onClick={() => { setConfirming(true); setLocalError(null); }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-700 hover:bg-cyan-600 text-white text-[11px] font-semibold"
                      >
                        <Wand2 className="w-3.5 h-3.5" /> Apply Fix
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2">
                        <span className="text-[10px] text-cyan-100/90 max-w-xl">
                          Write {changeCount} file{changeCount === 1 ? '' : 's'}{editedCount > 0 ? ` (with your ${editedCount} edit${editedCount === 1 ? '' : 's'})` : ''}? Originals are backed up into <span className="font-mono">.pw-control-center-backups/</span> inside the project first — rollback restores byte-identically.
                        </span>
                        <button
                          onClick={applyNow}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-[10px] font-semibold disabled:opacity-60"
                        >
                          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                          {busy ? 'Applying…' : 'Confirm & write'}
                        </button>
                        <button
                          onClick={() => { setConfirming(false); setLocalError(null); }}
                          disabled={busy}
                          className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </>
                )}
                {isApplied && (
                  <>
                    {!rollbackConfirm ? (
                      <button
                        onClick={() => setRollbackConfirm(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] font-semibold border border-pw-border"
                      >
                        <Undo2 className="w-3.5 h-3.5" /> Rollback
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                        <span className="text-[10px] text-amber-100/90 max-w-xl">
                          Restore the backed-up original{changeCount > 1 ? 's' : ''}? Files created by the apply are removed (your post-apply edits are preserved as .user-edits.keep alongside the backup).
                        </span>
                        <button
                          onClick={rollbackNow}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-semibold disabled:opacity-60"
                        >
                          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Undo2 className="w-3 h-3" />}
                          {busy ? 'Rolling back…' : 'Confirm rollback'}
                        </button>
                        <button
                          onClick={() => setRollbackConfirm(false)}
                          disabled={busy}
                          className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold disabled:opacity-60"
                        >
                          Keep as-is
                        </button>
                      </div>
                    )}
                    {finding.backupDir && (
                      <span className="text-[9px] text-slate-500 font-mono" title="Pre-apply backup directory inside the project">
                        backup: {finding.backupDir}
                      </span>
                    )}
                  </>
                )}
                {!finding.isAutoFixable && !isApplied && (
                  <span className="text-[10px] text-slate-500 inline-flex items-center gap-1.5">
                    <WrenchIcon className="w-3.5 h-3.5" /> Advisory — no safe mechanical edit; follow the steps on the right.
                  </span>
                )}
              </div>
            </>
          ) : (
            /* ── Non-code architectural card ── */
            <div className="grid md:grid-cols-2 gap-2.5">
              <div className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-3">
                <div className="text-[9px] font-bold uppercase tracking-widest text-rose-400 mb-1.5">Current state</div>
                <p className="text-[11px] text-rose-100/85 leading-snug">{finding.currentState ?? 'See detail above.'}</p>
              </div>
              <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3">
                <div className="text-[9px] font-bold uppercase tracking-widest text-emerald-400 mb-1.5">Recommended best practice</div>
                <p className="text-[11px] text-emerald-100/85 leading-snug font-mono">{finding.recommendedPractice ?? finding.recommendation ?? 'See detail above.'}</p>
              </div>
              {finding.actionChecklist && finding.actionChecklist.length > 0 && (
                <div className="rounded-lg border border-pw-border bg-slate-950/40 p-3 md:col-span-2">
                  <div className="text-[9px] font-bold uppercase tracking-widest text-slate-400 mb-1.5 flex items-center gap-1.5">
                    <ListChecks className="w-3.5 h-3.5" /> Action checklist
                  </div>
                  <ol className="space-y-1">
                    {finding.actionChecklist.map((step, i) => (
                      <li key={i} className="flex items-start gap-2 text-[11px] text-slate-300 leading-snug">
                        <span className="text-[9px] font-mono text-slate-500 mt-0.5 shrink-0 w-4">{i + 1}.</span>
                        <span>{step}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {finding.impactBadge && (
                <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 md:col-span-2 flex flex-wrap items-center gap-3">
                  <div className="text-[9px] font-bold uppercase tracking-widest text-cyan-400 flex items-center gap-1.5">
                    <TrendingUp className="w-3.5 h-3.5" /> Expected impact
                  </div>
                  <ImpactChip label="Stability" value={finding.impactBadge.stability} tone="emerald" />
                  <ImpactChip label="Maintenance effort" value={finding.impactBadge.maintenance} tone="violet" />
                  <ImpactChip label="Execution speed" value={finding.impactBadge.speed} tone="sky" />
                </div>
              )}
            </div>
          )}

          {localError && (
            <p className="text-[10px] text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-2.5 py-1.5">{localError}</p>
          )}
        </div>
      )}
    </div>
  );
};

/* ── Impact badge chip ─────────────────────────────────────────────────── */
const ImpactChip: React.FC<{ label: string; value: string; tone: 'emerald' | 'violet' | 'sky' }> = ({ label, value, tone }) => {
  const tones = {
    emerald: 'border-emerald-500/30 text-emerald-300 bg-emerald-500/10',
    violet: 'border-violet-500/30 text-violet-300 bg-violet-500/10',
    sky: 'border-sky-500/30 text-sky-300 bg-sky-500/10',
  } as const;
  return (
    <div className={`rounded-lg border ${tones[tone]} px-2.5 py-1.5`}>
      <div className="text-[8px] font-bold uppercase tracking-widest opacity-80">{label}</div>
      <div className="text-sm font-extrabold tabular-nums leading-tight">{value}</div>
    </div>
  );
};

/** Naive multiset line diff for the +/- counter. */
function diffLineCount(before: string, after: string): { added: number; removed: number } {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const line of s.split('\n')) m.set(line, (m.get(line) ?? 0) + 1);
    return m;
  };
  const a = count(before ?? '');
  const b = count(after ?? '');
  let removed = 0;
  for (const [line, n] of a) {
    const inB = b.get(line) ?? 0;
    if (inB < n) removed += n - inB;
  }
  let added = 0;
  for (const [line, n] of b) {
    const inA = a.get(line) ?? 0;
    if (inA < n) added += n - inA;
  }
  return { added, removed };
}
