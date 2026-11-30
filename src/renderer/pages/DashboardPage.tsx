import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ComposedChart,
  Area,
  ReferenceLine,
  LabelList,
} from 'recharts';
import {
  Play,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Activity,
  ExternalLink,
  RefreshCw,
  Loader2,
  Info,
  Filter,
  X,
  Rocket,
  FolderTree,
  Sparkles,
  FlaskConical,
  RotateCcw,
  FileBarChart2,
  ChevronRight,
  Timer,
} from 'lucide-react';
import { DiscoveredTest, ExecutionBatch, FailureAnalysisRecord, ProjectConfig, BrowserType, TestStatus } from '@shared/types';
import { batchAxisLabel, batchFullLabel, batchShortLabel } from '../utils/batchFormat';
import { formatMinutes, toMinutes } from '@shared/format';
import { WorkersModal } from '../components/WorkersModal';

interface DashboardPageProps {
  project: ProjectConfig | null;
  tests: DiscoveredTest[];
  batches: ExecutionBatch[];
  failures: FailureAnalysisRecord[];
  onQuickRun: (workers: number, browsers: BrowserType[]) => void;
  onRefresh: () => Promise<void>;
}

/* ── Motion helpers ────────────────────────────────────────────────────────── */

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Spring-like count-up (easeOutExpo) that re-animates whenever `target` changes. */
const useCountUp = (target: number, durationMs = 750): number => {
  const [value, setValue] = useState(target);
  const valueRef = useRef(target);
  useEffect(() => {
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function' || !Number.isFinite(target)) {
      valueRef.current = target;
      setValue(target);
      return;
    }
    const from = valueRef.current;
    if (from === target) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = t === 1 ? 1 : 1 - Math.pow(2, -10 * t) / (1 - Math.pow(2, -10));
      const v = from + (target - from) * eased;
      valueRef.current = v;
      setValue(v);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return value;
};

const fmtInt = (v: number) => Math.round(v).toLocaleString();
const fmtFixed = (v: number, digits = 1) => v.toFixed(digits);

/* ── Shared SVG defs ───────────────────────────────────────────────────────── */

const ChartDefs: React.FC = () => (
  <svg aria-hidden="true" width="0" height="0" style={{ position: 'absolute' }}>
    <defs>
      {/* Rounded column gradients — batch history */}
      <linearGradient id="histGradPassed" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#34d399" />
        <stop offset="100%" stopColor="#059669" />
      </linearGradient>
      <linearGradient id="histGradFailed" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#fb7185" />
        <stop offset="100%" stopColor="#e11d48" />
      </linearGradient>
      <linearGradient id="histGradFlaky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#fcd34d" />
        <stop offset="100%" stopColor="#d97706" />
      </linearGradient>

      {/* Trend area: emerald fade + neon glow */}
      <linearGradient id="trendAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#34d399" stopOpacity={0.44} />
        <stop offset="55%" stopColor="#34d399" stopOpacity={0.12} />
        <stop offset="100%" stopColor="#34d399" stopOpacity={0.02} />
      </linearGradient>
      <linearGradient id="durBarGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#64748b" stopOpacity={0.75} />
        <stop offset="100%" stopColor="#1e293b" stopOpacity={0.55} />
      </linearGradient>
      <filter id="trendGlowEmerald" x="-15%" y="-60%" width="130%" height="220%">
        <feDropShadow dx="0" dy="0" stdDeviation="5" floodColor="#34d399" floodOpacity="0.5" />
      </filter>

      {/* Pass-rate ring gradient */}
      <linearGradient id="passRingGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#6ee7b7" /><stop offset="100%" stopColor="#10b981" />
      </linearGradient>
    </defs>
  </svg>
);

const ChartTooltip: React.FC<any> = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  return (
    <div className="rounded-lg border border-pw-border bg-slate-950/95 backdrop-blur px-3 py-2 text-[11px] shadow-2xl min-w-[148px]">
      <div className="font-semibold text-slate-100 mb-1 whitespace-nowrap">{row?.fullLabel ?? label}</div>
      {payload.map((p: any, i: number) => (
        <div key={i} className="flex items-center gap-2 text-slate-300 leading-5">
          <span className="w-2 h-2 rounded-[3px] shrink-0" style={{ background: p.color || p.fill || p.stroke || '#64748b' }} />
          <span className="text-slate-400">{p.name}</span>
          <span className="ml-auto tabular-nums text-slate-100 pl-3">
            {typeof p.value === 'number' ? p.value.toLocaleString() : p.value}
            {String(p.name).includes('s)') ? ' s' : ''}
          </span>
        </div>
      ))}
    </div>
  );
};

const PulseDot: React.FC<any> = ({ cx, cy, stroke }) => {
  if (cx == null || cy == null) return <g />;
  return (
    <g pointerEvents="none">
      <circle cx={cx} cy={cy} r={7} fill={stroke} opacity={0.35}>
        <animate attributeName="r" values="6;12;6" dur="1.7s" repeatCount="indefinite" />
        <animate attributeName="opacity" values="0.4;0.08;0.4" dur="1.7s" repeatCount="indefinite" />
      </circle>
      <circle cx={cx} cy={cy} r={4} fill={stroke} stroke="#0b1120" strokeWidth={2} />
    </g>
  );
};

/* ── Drill-down drawer ─────────────────────────────────────────────────────── */

type DrawerTone = 'sky' | 'emerald' | 'rose' | 'amber' | 'slate';

interface DrawerModel {
  title: string;
  subtitle: string;
  tone: DrawerTone;
  mode: 'tests' | 'failures';
  tests?: DiscoveredTest[];
  failures?: FailureAnalysisRecord[];
  statsStrip?: string;
  reportPath?: string;
}

const DRAWER_TONE: Record<DrawerTone, { dot: string; chip: string; icon: string }> = {
  sky: { dot: 'bg-sky-400', chip: 'text-sky-300 border-sky-500/40 bg-sky-500/10', icon: 'text-sky-400' },
  emerald: { dot: 'bg-emerald-400', chip: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10', icon: 'text-emerald-400' },
  rose: { dot: 'bg-rose-400', chip: 'text-rose-300 border-rose-500/40 bg-rose-500/10', icon: 'text-rose-400' },
  amber: { dot: 'bg-amber-400', chip: 'text-amber-300 border-amber-500/40 bg-amber-500/10', icon: 'text-amber-400' },
  slate: { dot: 'bg-slate-400', chip: 'text-slate-300 border-slate-600 bg-slate-800/60', icon: 'text-slate-400' },
};

const STATUS_DOT: Record<TestStatus, string> = {
  passed: 'bg-emerald-400',
  failed: 'bg-rose-400',
  timedOut: 'bg-rose-400',
  flaky: 'bg-amber-400',
  skipped: 'bg-slate-500',
  pending: 'bg-slate-500',
  running: 'bg-sky-400',
};

const folderDisplay = (folder: string) => {
  const parts = folder.split('/').filter(Boolean);
  return parts.slice(-2).join('/') || folder;
};

const fmtDrawerTime = (ms?: number) => {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return formatMinutes(ms);
};

const fmtDateTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

type TimeScope = 'latest' | 'last5' | 'last15' | 'all';

const TIME_SCOPES: Array<{ key: TimeScope; label: string }> = [
  { key: 'latest', label: 'Latest Run (1)' },
  { key: 'last5', label: 'Last 5 Runs' },
  { key: 'last15', label: 'Last 15 Runs' },
  { key: 'all', label: 'All Runs' },
];

/* ════════════════════════════════════════════════════════════════════════════ */

export const DashboardPage: React.FC<DashboardPageProps> = ({
  project,
  tests,
  batches,
  failures,
  onQuickRun,
  onRefresh,
}) => {
  const [reportError, setReportError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [workersModalOpen, setWorkersModalOpen] = useState(false);

  // ── Filters — Latest Run (1) is the default lens ─────────────────────────
  const [timeRange, setTimeRange] = useState<TimeScope>('latest');
  const [browser, setBrowser] = useState<'all' | BrowserType>('all');
  const [environment, setEnvironment] = useState<'all' | string>('all');
  const [deepDive, setDeepDive] = useState<'folders' | 'ai'>('folders');
  const [drawer, setDrawer] = useState<DrawerModel | null>(null);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      await onRefresh();
      setRefreshedAt(new Date());
    } catch (err: any) {
      setRefreshError(err?.message || 'Failed to refresh telemetry.');
    } finally {
      setRefreshing(false);
    }
  };

  // ── Filtered batch window (newest first → chronological for charts) ───────
  const sortedBatches = useMemo(
    () => [...batches].sort((a, b) => b.startTime.localeCompare(a.startTime)),
    [batches]
  );
  const environments = useMemo(
    () => Array.from(new Set(batches.map((b) => b.environment).filter(Boolean))).sort(),
    [batches]
  );
  const filtersActive = timeRange !== 'latest' || browser !== 'all' || environment !== 'all';
  const filteredBatches = useMemo(() => {
    let out = sortedBatches.filter(
      (b) => (browser === 'all' || b.browsers?.includes(browser)) && (environment === 'all' || b.environment === environment)
    );
    if (timeRange === 'latest') out = out.slice(0, 1);
    else if (timeRange === 'last5') out = out.slice(0, 5);
    else if (timeRange === 'last15') out = out.slice(0, 15);
    return out;
  }, [sortedBatches, browser, environment, timeRange]);
  const chronological = useMemo(() => [...filteredBatches].reverse(), [filteredBatches]);
  const latest = filteredBatches[0];

  // ── Scoped KPIs ───────────────────────────────────────────────────────────
  const totalExecuted = filteredBatches.reduce((s, b) => s + b.totalTests, 0);
  const totalPassed = filteredBatches.reduce((s, b) => s + b.passed, 0);
  const totalFailed = filteredBatches.reduce((s, b) => s + b.failed, 0);
  const totalSkipped = filteredBatches.reduce((s, b) => s + b.skipped, 0);
  const totalFlaky = filteredBatches.reduce((s, b) => s + b.flaky, 0);
  const passRate = totalExecuted > 0 ? Math.round((totalPassed / totalExecuted) * 100) : 0;
  const avgDurationMs = filteredBatches.length > 0 ? filteredBatches.reduce((s, b) => s + b.durationMs, 0) / filteredBatches.length : 0;

  const latestPassed = latest?.passed ?? 0;
  const latestFailed = latest?.failed ?? 0;
  const latestFlaky = latest?.flaky ?? 0;
  const latestSkipped = latest?.skipped ?? 0;
  const latestTotal = latest?.totalTests ?? 0;
  const latestPassRate = latest && latest.totalTests > 0 ? Math.round((latest.passed / latest.totalTests) * 100) : 0;
  const latestDurationMin = latest ? toMinutes(latest.durationMs, 1) : 0;
  const avgDurationMin = avgDurationMs > 0 ? toMinutes(avgDurationMs, 1) : 0;

  const animDiscovered = useCountUp(tests.length);
  const animPassed = useCountUp(latestPassed);
  const animFailed = useCountUp(latestFailed);
  const animRate = useCountUp(latestPassRate);
  const animFlaky = useCountUp(latestFlaky);
  const animDuration = useCountUp(latestDurationMin);

  const animTotalPassed = useCountUp(totalPassed);
  const animTotalFailed = useCountUp(totalFailed);
  const animTotalRate = useCountUp(passRate);
  const animTotalFlaky = useCountUp(totalFlaky);
  const animAvgDuration = useCountUp(avgDurationMin);
  const animExecuted = useCountUp(totalExecuted);

  // ── Chart datasets ────────────────────────────────────────────────────────
  const composition = useMemo(() => {
    if (!latest) return { segments: [], total: 0 };
    const raw = [
      { name: 'Passed' as const, value: latest.passed, hex: '#10b981', light: '#34d399', onDark: '#052e1f' },
      { name: 'Failed' as const, value: latest.failed, hex: '#f43f5e', light: '#fb7185', onDark: '#3f0713' },
      { name: 'Flaky' as const, value: latest.flaky, hex: '#f59e0b', light: '#fcd34d', onDark: '#3a2503' },
      { name: 'Skipped' as const, value: latest.skipped, hex: '#64748b', light: '#94a3b8', onDark: '#f1f5f9' },
    ];
    const total = raw.reduce((s, x) => s + x.value, 0);
    const segments = raw
      .filter((s) => s.value > 0)
      .map((s) => ({ ...s, pct: total > 0 ? (s.value / total) * 100 : 0 }));
    return { segments, total };
  }, [latest]);

  const columnData = useMemo(
    () =>
      chronological.map((b) => ({
        label: batchAxisLabel(b),
        fullLabel: batchFullLabel(b),
        passed: b.passed,
        failed: b.failed,
        flaky: b.flaky,
        total: b.totalTests,
      })),
    [chronological]
  );

  const trendData = useMemo(
    () =>
      chronological.map((b) => ({
        label: batchAxisLabel(b),
        fullLabel: batchFullLabel(b),
        passPct: b.totalTests > 0 ? Math.round((b.passed / b.totalTests) * 100) : 0,
        durationSec: Number((b.durationMs / 1000).toFixed(1)),
      })),
    [chronological]
  );

  const folderHealth = useMemo(() => {
    const map = new Map<string, { folder: string; total: number; passed: number; failed: number; flaky: number }>();
    for (const t of tests) {
      const key = t.folderPath || '(root)';
      const entry = map.get(key) ?? { folder: key, total: 0, passed: 0, failed: 0, flaky: 0 };
      entry.total += 1;
      if (t.lastStatus === 'passed') entry.passed += 1;
      else if (t.lastStatus === 'failed' || t.lastStatus === 'timedOut') entry.failed += 1;
      else if (t.lastStatus === 'flaky') entry.flaky += 1;
      map.set(key, entry);
    }
    return [...map.values()]
      .map((m) => {
        const decided = m.passed + m.failed + m.flaky;
        return { ...m, decided, passPct: decided > 0 ? Math.round((m.passed / decided) * 100) : 100 };
      })
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);
  }, [tests]);

  const scopedFailures = useMemo(
    () => failures.filter((f) => (browser === 'all' || f.browser === browser) && (environment === 'all' || f.environment === environment)),
    [failures, browser, environment]
  );
  const aiRootCause = useMemo(() => {
    const map = new Map<string, FailureAnalysisRecord[]>();
    for (const f of scopedFailures) {
      const key = f.category || 'Unclassified';
      const list = map.get(key) ?? [];
      list.push(f);
      map.set(key, list);
    }
    return [...map.entries()].map(([name, list]) => ({ name, count: list.length, list })).sort((a, b) => b.count - a.count).slice(0, 8);
  }, [scopedFailures]);
  const maxAiCount = aiRootCause.reduce((m, r) => Math.max(m, r.count), 0);

  // ── Drawer openers ────────────────────────────────────────────────────────
  const reportPath = latest?.htmlReportPath;
  const openReport = async (path?: string) => {
    if (!path) return;
    setReportError(null);
    try {
      await window.pwControlCenter.openReportInBrowser(path);
    } catch (e: any) {
      setReportError(e?.message || 'HTML report not found for this batch.');
    }
  };

  const openSegmentDrawer = (name: 'Passed' | 'Failed' | 'Skipped' | 'Flaky') => {
    const preds: Record<string, (t: DiscoveredTest) => boolean> = {
      Passed: (t) => t.lastStatus === 'passed',
      Failed: (t) => t.lastStatus === 'failed' || t.lastStatus === 'timedOut',
      Skipped: (t) => t.lastStatus === 'skipped' || t.lastStatus === 'pending',
      Flaky: (t) => t.lastStatus === 'flaky',
    };
    const tone: DrawerTone = name === 'Passed' ? 'emerald' : name === 'Failed' ? 'rose' : name === 'Flaky' ? 'amber' : 'slate';
    const list = tests.filter(preds[name]);
    setDrawer({
      title: `${name} tests`,
      subtitle: `Discovered tests whose latest recorded status is "${name.toLowerCase()}" — suite-scan view, not an isolated replay of the batch.`,
      tone,
      mode: 'tests',
      tests: list,
      statsStrip: latest ? `${batchShortLabel(latest)} — ${latest.passed} passed · ${latest.failed} failed · ${latest.flaky} flaky · ${latest.skipped} skipped` : undefined,
      reportPath,
    });
  };

  const openFolderDrawer = (folder: string) => {
    const list = tests.filter((t) => (t.folderPath || '(root)') === folder);
    setDrawer({
      title: `Folder · ${folderDisplay(folder)}`,
      subtitle: `Specs under "${folder}" and their latest recorded status (${list.length} test${list.length === 1 ? '' : 's'}).`,
      tone: 'sky',
      mode: 'tests',
      tests: list,
      reportPath,
    });
  };

  const openCategoryDrawer = (name: string, list: FailureAnalysisRecord[]) => {
    setDrawer({
      title: `AI Root Cause · ${name}`,
      subtitle: `Failures classified as "${name}" by the offline failure-intelligence engine (${list.length} record${list.length === 1 ? '' : 's'} in the current filter scope).`,
      tone: 'rose',
      mode: 'failures',
      failures: list,
      reportPath,
    });
  };

  const passBadgeTone = latestPassRate >= 90
    ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
    : latestPassRate >= 70
      ? 'text-amber-300 border-amber-500/40 bg-amber-500/10'
      : 'text-rose-300 border-rose-500/40 bg-rose-500/10';

  /* ══════════════════════════ render ══════════════════════════════════════ */

  if (!project) {
    return (
      <div className="p-8 text-center text-slate-400">
        Import a local Playwright project in <strong className="text-sky-400">Project Configuration</strong> to view real analytics.
      </div>
    );
  }

  const hasAnyBatches = batches.length > 0;

  return (
    <div className="relative p-4 space-y-4 overflow-x-hidden">
      <ChartDefs />
      {/* ambient backdrop glows */}
      <div aria-hidden="true" className="pointer-events-none absolute -top-32 left-1/4 w-[520px] h-[320px] rounded-full" style={{ background: 'radial-gradient(ellipse at center, rgba(56,189,248,0.08) 0%, transparent 70%)' }} />
      <div aria-hidden="true" className="pointer-events-none absolute top-48 -right-40 w-[440px] h-[380px] rounded-full" style={{ background: 'radial-gradient(ellipse at center, rgba(52,211,153,0.06) 0%, transparent 70%)' }} />

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 pacc-animate-in">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-bold text-white tracking-tight leading-6">QA Automation Intelligence Overview</h1>
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[8px] font-bold tracking-[0.18em] text-emerald-300 border border-emerald-500/40 bg-emerald-500/10 rounded-full px-2 py-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 pacc-pulse-dot" /> LIVE
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate">
            Executive dashboard — telemetry from <span className="text-sky-400 font-mono">{project.name}</span>
            {' '}({filteredBatches.length} run{filteredBatches.length === 1 ? '' : 's'} in view · {totalExecuted.toLocaleString()} test executions)
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            title="Refresh Dashboard Telemetry"
            aria-label="Refresh Dashboard Telemetry"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-60 disabled:cursor-wait text-slate-200 transition-colors"
          >
            {refreshing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          </button>
          {refreshing ? (
            <span className="text-[10px] text-sky-300">Refreshing…</span>
          ) : refreshedAt ? (
            <span className="text-[10px] text-slate-500 hidden md:inline">
              Telemetry refreshed at {refreshedAt.toLocaleTimeString(undefined, { hour12: false })}
            </span>
          ) : null}
          {latest && (
            <button
              onClick={() => openReport(latest.htmlReportPath)}
              className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold flex items-center gap-1.5 transition-colors shadow-[0_0_16px_-6px_rgba(56,189,248,0.55)]"
            >
              <ExternalLink className="w-3.5 h-3.5" /> Open Latest HTML Report
            </button>
          )}
          <button
            onClick={() => setWorkersModalOpen(true)}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center gap-1.5 shadow-[0_0_16px_-6px_rgba(52,211,153,0.55)] transition-colors"
          >
            <Play className="w-3.5 h-3.5 fill-current" /> Run Full Regression
          </button>
        </div>
      </div>

      {reportError && (
        <div className="px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[11px]">{reportError}</div>
      )}
      {refreshError && (
        <div className="px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[11px]">
          Unable to refresh telemetry: {refreshError}
        </div>
      )}

      {/* ── Execution Scope toolbar (glassmorphic strip) ──────────────────── */}
      <div className="relative flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-white/10 bg-pw-panel/70 backdrop-blur-md px-3 py-1.5 text-[10px] shadow-[0_10px_30px_-18px_rgba(2,6,23,0.9),inset_0_1px_0_rgba(255,255,255,0.06)] pacc-animate-in-delay-1" aria-label="Execution Scope">
        <div className="flex items-center gap-1.5 text-slate-400 shrink-0">
          <Filter className="w-3.5 h-3.5 text-sky-400" />
          <span className="text-[9px] font-bold uppercase tracking-[0.16em] hidden md:inline">Execution Scope</span>
        </div>

        {/* Segmented scope pills — Latest Run is first and default */}
        <div className="flex items-center rounded-md border border-pw-border overflow-hidden bg-pw-navy/70 shrink-0" role="group" aria-label="Time range">
          {TIME_SCOPES.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setTimeRange(key)}
              aria-pressed={timeRange === key}
              className={`telemetry-pill px-2 py-1 text-[10px] font-semibold whitespace-nowrap text-slate-400 hover:text-slate-100 transition-colors ${timeRange === key ? 'active' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>

        <span aria-hidden="true" className="hidden lg:block w-px h-4 bg-pw-border" />

        {/* Compact Browser dropdown */}
        <label className="flex items-center gap-1.5 text-slate-500 shrink-0">
          <span className="text-[8px] font-bold uppercase tracking-[0.14em] hidden xl:inline">Browser</span>
          <select
            value={browser}
            onChange={(e) => setBrowser(e.target.value as 'all' | BrowserType)}
            aria-label="Browser filter"
            className="h-6 bg-pw-navy/80 border border-pw-border rounded-md px-1.5 text-[10px] font-semibold text-slate-200 focus:outline-none focus:border-sky-500 max-w-[118px]"
          >
            <option value="all">All browsers</option>
            <option value="chromium">Chromium</option>
            <option value="firefox">Firefox</option>
            <option value="webkit">WebKit</option>
          </select>
        </label>

        {/* Compact Environment dropdown */}
        <label className="flex items-center gap-1.5 text-slate-500 shrink-0">
          <span className="text-[8px] font-bold uppercase tracking-[0.14em] hidden xl:inline">Env</span>
          <select
            value={environment}
            onChange={(e) => setEnvironment(e.target.value)}
            aria-label="Environment filter"
            className="h-6 bg-pw-navy/80 border border-pw-border rounded-md px-1.5 text-[10px] font-semibold text-slate-200 focus:outline-none focus:border-sky-500 max-w-[128px]"
          >
            <option value="all">All environments</option>
            {environments.map((env) => (
              <option key={env} value={env}>
                {env}
              </option>
            ))}
          </select>
        </label>

        {/* Inline filtered-run badge + reset */}
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1 text-[9px] font-bold text-sky-300 bg-sky-500/10 border border-sky-500/30 rounded-full px-2 py-0.5 tabular-nums">
            <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
            {filteredBatches.length} run{filteredBatches.length === 1 ? '' : 's'}
          </span>
          {filtersActive && (
            <button
              onClick={() => {
                setTimeRange('latest');
                setBrowser('all');
                setEnvironment('all');
              }}
              className="flex items-center gap-1 text-[9px] font-semibold text-slate-400 hover:text-sky-300 transition-colors"
              title="Reset to Latest Run · all browsers · all environments"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          )}
        </div>
      </div>

      {/* ── Empty states ───────────────────────────────────────────────────── */}
      {!hasAnyBatches ? (
        <div className="relative rounded-2xl border border-sky-500/25 bg-gradient-to-br from-sky-950/40 via-pw-panel to-emerald-950/30 overflow-hidden pacc-animate-in-delay-2">
          <div aria-hidden="true" className="absolute -top-20 left-1/2 -translate-x-1/2 w-[520px] h-[280px] rounded-full" style={{ background: 'radial-gradient(ellipse at center, rgba(56,189,248,0.15) 0%, transparent 70%)' }} />
          <div className="relative flex flex-col items-center text-center px-6 py-10">
            <div className="w-16 h-16 rounded-2xl border border-sky-500/40 bg-sky-500/10 flex items-center justify-center pacc-halo">
              <Rocket className="w-8 h-8 text-sky-300" />
            </div>
            <h2 className="mt-5 text-xl font-bold text-white tracking-tight">No telemetry yet — let&apos;s light up this dashboard</h2>
            <p className="mt-1.5 text-xs text-slate-400 max-w-md">
              <span className="text-sky-400 font-mono">{project.name}</span> is imported and scanned, but nothing has executed yet. Your first run will populate every KPI and chart here.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-300">
              {['Project imported & scanned', 'Run the full regression', 'Watch KPIs come alive'].map((step, i) => (
                <React.Fragment key={i}>
                  <span className="flex items-center gap-1.5 border border-pw-border bg-pw-navy/70 rounded-full px-3 py-1">
                    <span className="w-4 h-4 rounded-full bg-sky-500/25 text-sky-300 text-[9px] font-bold flex items-center justify-center">{i + 1}</span>
                    {step}
                  </span>
                  {i < 2 && <ChevronRight className="w-3.5 h-3.5 text-slate-600" />}
                </React.Fragment>
              ))}
            </div>
            <button
              onClick={() => setWorkersModalOpen(true)}
              className="mt-6 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2 shadow-[0_0_28px_-8px_rgba(52,211,153,0.65)] transition-all hover:scale-[1.03]"
            >
              <Play className="w-4 h-4 fill-current" /> Run Full Regression
            </button>
          </div>
        </div>
      ) : filteredBatches.length === 0 ? (
        <div className="bg-pw-panel border border-pw-border rounded-2xl p-8 text-center pacc-animate-in-delay-2">
          <FlaskConical className="w-7 h-7 text-slate-600 mx-auto" />
          <h3 className="mt-2.5 text-sm font-semibold text-slate-200">No batches match the current scope</h3>
          <p className="mt-1 text-[11px] text-slate-500">Try widening the time range, or clearing the browser / environment filter.</p>
          <button
            onClick={() => {
              setTimeRange('all');
              setBrowser('all');
              setEnvironment('all');
            }}
            className="mt-3 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold inline-flex items-center gap-2 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Show all runs
          </button>
        </div>
      ) : (
        <>
          {/* ── KPI tiles — compact single-row horizontal strips ───────────── */}
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2 pacc-animate-in">
            <KpiTile tone="kpi-tone-sky" label="Discovered Tests" delayMs={0}
              icon={<CheckCircle2 className="w-4 h-4 text-sky-400" />}
              latestValue={animDiscovered} latestFormat={fmtInt}
              scopeValue={fmtInt(animExecuted)} scopeCaption="executions" />
            <KpiPassRateTile latestRate={animRate} scopeRate={animTotalRate} scopeCaption={`${fmtInt(animExecuted)} runs`} delayMs={60} />
            <KpiTile tone="kpi-tone-emerald" label="Total Passed" delayMs={120}
              icon={<CheckCircle2 className="w-4 h-4 text-emerald-400" />}
              latestValue={animPassed} latestFormat={fmtInt}
              scopeValue={fmtInt(animTotalPassed)} scopeCaption={`${filteredBatches.length} run${filteredBatches.length === 1 ? '' : 's'}`} />
            <KpiTile tone="kpi-tone-rose" label="Total Failed" delayMs={180}
              icon={<AlertTriangle className="w-4 h-4 text-rose-400" />}
              latestValue={animFailed} latestFormat={fmtInt}
              scopeValue={fmtInt(animTotalFailed)} scopeCaption={`${filteredBatches.length} run${filteredBatches.length === 1 ? '' : 's'}`} />
            <KpiTile tone="kpi-tone-amber" label="Flaky / Skipped" delayMs={240}
              icon={<Activity className="w-4 h-4 text-amber-400" />}
              latestValue={animFlaky} latestFormat={fmtInt} latestSuffix={<span className="text-[10px] font-semibold text-slate-500">/{latestSkipped}</span>}
              scopeValue={fmtInt(animTotalFlaky)} scopeCaption={`${totalSkipped} skipped`} />
            <KpiTile tone="kpi-tone-indigo" label="Avg Duration" delayMs={300}
              icon={<Clock className="w-4 h-4 text-indigo-400" />}
              latestValue={animDuration} latestFormat={(v) => fmtFixed(v, 1)} latestSuffix={<span className="text-[9px] font-semibold text-slate-500"> min</span>}
              scopeValue={`${fmtFixed(animAvgDuration, 1)} min`} scopeCaption="mean per run" />
          </div>

          {/* ── Composition bar + history columns ──────────────────────────── */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
            {/* Segmented horizontal proportion bar + stat grid */}
            <section className="xl:col-span-5 bg-pw-panel border border-pw-border rounded-xl p-3.5 flex flex-col shadow-[0_14px_36px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-1">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[10px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-[3px] bg-gradient-to-br from-sky-400 to-sky-700 shadow-[0_0_8px_rgba(56,189,248,0.6)]" />
                  Latest Batch Composition
                </h2>
                {latest && (
                  <button onClick={() => openReport(latest.htmlReportPath)} title="Open native Playwright HTML report"
                    className="flex items-center gap-1 text-[9px] font-semibold text-sky-300 border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 rounded-full pl-2.5 pr-1.5 py-0.5 transition-colors">
                    {batchShortLabel(latest)} <ChevronRight className="w-3 h-3" />
                  </button>
                )}
              </div>

              {composition.total === 0 ? (
                <p className="text-xs text-slate-500 mt-6 text-center">Latest run recorded 0 parsed test items.</p>
              ) : (
                <>
                  {/* Proportion bar — exact counts always legible */}
                  <div
                    className="mt-3 h-4 rounded-full overflow-hidden flex bg-slate-800/80 ring-1 ring-inset ring-white/10"
                    role="img"
                    aria-label={`Latest run composition: ${composition.segments.map((s) => `${s.name} ${s.value} (${Math.round(s.pct)}%)`).join(', ')}`}
                  >
                    {composition.segments.map((s) => (
                      <div
                        key={s.name}
                        className="seg-fill h-full flex items-center justify-center overflow-hidden"
                        style={{ width: `${s.pct}%`, background: `linear-gradient(180deg, ${s.light} 0%, ${s.hex} 100%)` }}
                        title={`${s.name}: ${s.value} (${Math.round(s.pct)}%)`}
                      >
                        {s.pct >= 9 && (
                          <span className="text-[8px] font-extrabold leading-none tabular-nums" style={{ color: s.onDark }}>
                            {Math.round(s.pct)}%
                          </span>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Stat pill grid — counts + percentages, no hover required */}
                  <div className="mt-2 grid grid-cols-4 gap-1.5">
                    {composition.segments.map((s) => (
                      <button
                        key={s.name}
                        onClick={() => openSegmentDrawer(s.name)}
                        title={`Open ${s.name.toLowerCase()} tests`}
                        className="group rounded-lg border border-pw-border/70 bg-pw-navy/60 hover:border-sky-500/40 hover:bg-sky-500/5 px-2 py-1.5 text-left transition-colors"
                      >
                        <span className="flex items-center gap-1 text-[8px] font-bold uppercase tracking-wider text-slate-500">
                          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: s.hex }} />
                          {s.name}
                        </span>
                        <span className="mt-0.5 flex items-baseline gap-1">
                          <span className="text-sm font-extrabold text-white tabular-nums leading-4">{s.value}</span>
                          <span className="text-[8px] font-semibold text-slate-500 tabular-nums">{Math.round(s.pct)}%</span>
                        </span>
                      </button>
                    ))}
                  </div>

                  {/* Footer strip: duration + pass-rate badge */}
                  <div className="mt-auto flex items-center justify-between gap-2 pt-2 border-t border-white/5">
                    <span className="flex items-center gap-1.5 text-[10px] text-slate-400" title="Wall-clock duration of the latest run">
                      <Timer className="w-3.5 h-3.5 text-indigo-400" />
                      <span className="tabular-nums text-slate-200 font-semibold">{latest ? formatMinutes(latest.durationMs) : '—'}</span>
                      <span className="text-slate-600">· {latest ? batchFullLabel(latest) : ''}</span>
                    </span>
                    <span className={`inline-flex items-center gap-1 text-[9px] font-extrabold tracking-wide border rounded-full px-2 py-0.5 tabular-nums ${passBadgeTone}`}>
                      <Activity className="w-3 h-3" /> {latestPassRate}% PASS
                    </span>
                  </div>
                </>
              )}
            </section>

            {/* Batch Execution History — rounded stacked columns, counts always visible */}
            <section className="xl:col-span-7 bg-pw-panel border border-pw-border rounded-xl p-3.5 flex flex-col shadow-[0_14px_36px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[10px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-[3px] bg-gradient-to-br from-emerald-400 to-emerald-800 shadow-[0_0_8px_rgba(52,211,153,0.55)]" />
                  Batch Execution History
                </h2>
                <div className="flex items-center gap-2 text-[8px] font-semibold text-slate-500">
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-[2px] bg-emerald-400" />Passed</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-[2px] bg-rose-400" />Failed</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-[2px] bg-amber-400" />Flaky</span>
                </div>
              </div>
              <div className="h-48 mt-1.5">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={columnData} margin={{ top: 16, right: 4, left: 0, bottom: 0 }} barCategoryGap="30%">
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                    <XAxis dataKey="label" stroke="#5b6b83" fontSize={9} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} />
                    <YAxis stroke="#475569" fontSize={9} width={22} tickLine={false} axisLine={false} allowDecimals={false} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: 'rgba(148,163,184,0.07)' }} />
                    <Bar dataKey="passed" name="Passed" stackId="col" fill="url(#histGradPassed)" radius={[4, 4, 0, 0]} maxBarSize={44}>
                      <LabelList dataKey="passed" position="insideTop" formatter={(v: unknown) => (typeof v === 'number' && v > 0 ? String(v) : '')} fill="#052e1f" fontSize={10} fontWeight={800} />
                    </Bar>
                    <Bar dataKey="failed" name="Failed" stackId="col" fill="url(#histGradFailed)" radius={[4, 4, 0, 0]} maxBarSize={44}>
                      <LabelList dataKey="failed" position="insideTop" formatter={(v: unknown) => (typeof v === 'number' && v > 0 ? String(v) : '')} fill="#3f0713" fontSize={10} fontWeight={800} />
                    </Bar>
                    <Bar dataKey="flaky" name="Flaky" stackId="col" fill="url(#histGradFlaky)" radius={[4, 4, 0, 0]} maxBarSize={44}>
                      <LabelList dataKey="total" position="top" formatter={(v: unknown) => (typeof v === 'number' && v > 0 ? String(v) : '')} fill="#e2e8f0" fontSize={10} fontWeight={800} />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* ── Trend vs SLA + folder/AI deep dive ─────────────────────────── */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
            {/* Composed gradient area (pass %) + background duration bars + 95% SLA line */}
            <section className="xl:col-span-7 bg-pw-panel border border-pw-border rounded-xl p-3.5 flex flex-col shadow-[0_14px_36px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[10px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-[3px] bg-gradient-to-br from-emerald-400 to-indigo-800 shadow-[0_0_8px_rgba(52,211,153,0.6)]" />
                  Pass Rate vs SLA
                </h2>
                <span className="text-[8px] font-bold tracking-wider text-sky-300/90 border border-sky-500/30 bg-sky-500/10 rounded-full px-2 py-0.5">
                  SLA 95%
                </span>
              </div>
              <div className="h-48 mt-1.5">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={trendData} margin={{ top: 14, right: 4, left: 0, bottom: 0 }} barCategoryGap="36%">
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                    <XAxis dataKey="label" stroke="#5b6b83" fontSize={9} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={14} />
                    <YAxis yAxisId="pct" domain={[0, 100]} stroke="#475569" fontSize={9} width={24} tickLine={false} axisLine={false} tickFormatter={(v: number) => `${v}%`} />
                    <YAxis yAxisId="dur" orientation="right" hide domain={[0, (max: number) => Math.max(10, max * 3.2)]} />
                    <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'rgba(125,211,252,0.45)', strokeWidth: 1.2, strokeDasharray: '4 3' }} />
                    <ReferenceLine
                      yAxisId="pct"
                      y={95}
                      stroke="#38bdf8"
                      strokeDasharray="6 4"
                      strokeOpacity={0.75}
                      label={{ value: '95% SLA Target', position: 'insideTopRight', fill: '#7dd3fc', fontSize: 9, fontWeight: 700 }}
                    />
                    <Bar
                      yAxisId="dur"
                      dataKey="durationSec"
                      name="Duration (s)"
                      fill="url(#durBarGrad)"
                      radius={[3, 3, 0, 0]}
                      maxBarSize={26}
                    />
                    <Area
                      yAxisId="pct"
                      type="monotone"
                      dataKey="passPct"
                      name="Pass %"
                      stroke="#34d399"
                      strokeWidth={2.5}
                      fill="url(#trendAreaGrad)"
                      filter="url(#trendGlowEmerald)"
                      dot={{ r: 3, fill: '#34d399', stroke: '#0b1120', strokeWidth: 1.5 }}
                      activeDot={<PulseDot stroke="#34d399" />}
                    >
                      <LabelList dataKey="passPct" position="top" formatter={(v: unknown) => (typeof v === 'number' ? `${v}%` : '')} fill="#a7f3d0" fontSize={9} fontWeight={800} />
                    </Area>
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Folder health ⇄ AI root-cause — bevel bars with drill-down */}
            <section className="xl:col-span-5 bg-pw-panel border border-pw-border rounded-xl p-3.5 flex flex-col shadow-[0_14px_36px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[10px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-1.5">
                  {deepDive === 'folders'
                    ? <><FolderTree className="w-3.5 h-3.5 text-sky-400" /> Folder Health</>
                    : <><Sparkles className="w-3.5 h-3.5 text-rose-400" /> AI Failure Root-Cause</>}
                </h2>
                <div className="flex items-center rounded-md border border-pw-border overflow-hidden bg-pw-navy/60" role="tablist" aria-label="Deep-dive dataset">
                  <button role="tab" aria-selected={deepDive === 'folders'} onClick={() => setDeepDive('folders')}
                    className={`telemetry-pill px-2 py-1 text-[9px] font-bold text-slate-400 hover:text-slate-100 ${deepDive === 'folders' ? 'active' : ''}`}>
                    Folders
                  </button>
                  <button role="tab" aria-selected={deepDive === 'ai'} onClick={() => setDeepDive('ai')}
                    className={`telemetry-pill px-2 py-1 text-[9px] font-bold text-slate-400 hover:text-slate-100 ${deepDive === 'ai' ? 'active' : ''}`}>
                    AI Root-Cause
                  </button>
                </div>
              </div>

              <div className="flex-1 mt-1.5 overflow-y-auto max-h-48 pr-0.5">
                {deepDive === 'folders' ? (
                  folderHealth.length === 0 ? (
                    <p className="text-xs text-slate-500 text-center pt-8">Rescan the project to populate folder health.</p>
                  ) : (
                    <div className="space-y-1">
                      {folderHealth.map((f) => (
                        <button key={f.folder} onClick={() => openFolderDrawer(f.folder)}
                          className="w-full text-left rounded-lg border border-transparent hover:border-pw-border hover:bg-pw-navy/60 px-2 py-1.5 transition-colors"
                          title={f.folder}>
                          <div className="flex items-center gap-2">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${f.passPct >= 90 ? 'bg-emerald-400' : f.passPct >= 70 ? 'bg-amber-400' : 'bg-rose-400'}`} />
                            <span className="font-mono text-[10px] text-slate-200 truncate">{folderDisplay(f.folder)}</span>
                            <span className="ml-auto flex items-baseline gap-2 shrink-0">
                              <span className="text-[11px] font-extrabold text-slate-100 tabular-nums">{f.passPct}<span className="text-[8px] text-slate-500">%</span></span>
                              <span className="text-[8px] text-rose-400/90 tabular-nums w-11 text-right">{f.failed} failing</span>
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <div className="bevel-track h-[7px] flex-1">
                              <div
                                className={`bevel-fill h-full ${f.passPct < 70 ? 'bevel-fill-rose' : ''}`}
                                style={{ width: `${Math.max(f.passPct, 2)}%`, background: f.passPct < 70
                                  ? 'linear-gradient(180deg,#fda4af 0%,#f43f5e 45%,#be123d 100%)'
                                  : f.passPct < 90
                                    ? 'linear-gradient(180deg,#fde68a 0%,#f59e0b 45%,#b45309 100%)'
                                    : 'linear-gradient(180deg,#6ee7b7 0%,#10b981 45%,#047857 100%)' }}
                              />
                            </div>
                            <span className="text-[8px] text-slate-500 tabular-nums w-11 text-right">{f.total} tests</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )
                ) : aiRootCause.length === 0 ? (
                  <div className="flex flex-col items-center justify-center text-center gap-1.5 pt-6 px-4">
                    <AlertTriangle className="w-6 h-6 text-slate-600" />
                    <p className="text-[11px] text-slate-400">No analyzed failures in this scope.</p>
                    <p className="text-[9px] text-slate-500 leading-relaxed">Analyze a batch in <strong className="text-slate-300">Failure Intelligence</strong> — its category distribution will appear here.</p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    {aiRootCause.map((r) => (
                      <button key={r.name} onClick={() => openCategoryDrawer(r.name, r.list)}
                        className="w-full text-left rounded-lg border border-transparent hover:border-pw-border hover:bg-pw-navy/60 px-2 py-1.5 transition-colors">
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-slate-200 truncate">{r.name}</span>
                          <span className="ml-auto text-[10px] font-extrabold text-rose-200 tabular-nums">{r.count}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <div className="bevel-track h-[7px] flex-1">
                            <div className="bevel-fill bevel-fill-rose h-full" style={{ width: `${Math.max((r.count / Math.max(maxAiCount, 1)) * 100, 4)}%`, background: 'linear-gradient(180deg,#fda4af 0%,#f43f5e 45%,#9f1239 100%)' }} />
                          </div>
                          <span className="text-[8px] text-slate-500 w-11 text-right">failures</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        </>
      )}

      {/* ── Data provenance footnote ─────────────────────────────────────── */}
      <p className="relative text-[8px] text-slate-600 flex items-center gap-1.5 px-0.5">
        <Info className="w-2.5 h-2.5 shrink-0" /> Every figure is bound to stored execution data — SQLite <span className="font-mono text-slate-500">batches · discovered_tests · failure_analyses</span>. No sample values.
      </p>

      {/* ── Drill-down drawer ─────────────────────────────────────────────── */}
      {drawer && (
        <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={drawer.title}>
          <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-[2px] pacc-backdrop-in" onClick={() => setDrawer(null)} />
          <aside className="absolute right-0 top-0 h-full w-full max-w-md bg-pw-panel border-l border-pw-border flex flex-col shadow-2xl pacc-drawer-in">
            <div className="flex items-start justify-between gap-3 p-4 border-b border-pw-border bg-gradient-to-br from-slate-800/60 to-transparent">
              <div className="min-w-0">
                <div className={`flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-[0.18em] ${DRAWER_TONE[drawer.tone].icon}`}>
                  <FileBarChart2 className="w-3.5 h-3.5" /> Drill-down
                </div>
                <h3 className="mt-0.5 text-sm font-bold text-white truncate" title={drawer.title}>{drawer.title}</h3>
                <p className="mt-1 text-[10px] text-slate-400 leading-snug">{drawer.subtitle}</p>
                {drawer.statsStrip && (
                  <p className="mt-1.5 inline-flex text-[9px] font-semibold text-sky-300 bg-sky-500/10 border border-sky-500/30 rounded px-2 py-0.5 tabular-nums">{drawer.statsStrip}</p>
                )}
              </div>
              <button onClick={() => setDrawer(null)} aria-label="Close details"
                className="p-2 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {drawer.mode === 'tests' ? (
                (drawer.tests ?? []).length === 0 ? (
                  <p className="text-center text-xs text-slate-500 pt-10">No tests match this segment in the current scan.</p>
                ) : (
                  <div className="space-y-1.5">
                    {(drawer.tests ?? []).map((t) => (
                      <div key={t.id} className="rounded-lg border border-pw-border/70 bg-pw-navy/60 px-3 py-2 flex items-start gap-2.5">
                        <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${STATUS_DOT[t.lastStatus ?? 'pending']}`} title={t.lastStatus ?? 'unknown'} />
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-medium text-slate-100 leading-snug">{t.fullTitle || t.title}</p>
                          <p className="mt-0.5 text-[9px] font-mono text-slate-500 truncate" title={t.relativePath}>{t.relativePath}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-[10px] text-slate-300 tabular-nums">{fmtDrawerTime(t.lastDurationMs)}</p>
                          {(t.retryCount ?? 0) > 0 && <p className="text-[8px] font-semibold text-amber-400">retry ×{t.retryCount}</p>}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                (drawer.failures ?? []).length === 0 ? (
                  <p className="text-center text-xs text-slate-500 pt-10">No failure records in this category.</p>
                ) : (
                  <div className="space-y-1.5">
                    {(drawer.failures ?? []).map((f) => (
                      <div key={f.id} className="rounded-lg border border-pw-border/70 bg-pw-navy/60 px-3 py-2">
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-[11px] font-medium text-slate-100 leading-snug">{f.testTitle}</p>
                          <span className="shrink-0 text-[8px] font-bold uppercase tracking-wide text-rose-300 border border-rose-500/40 bg-rose-500/10 rounded px-1.5 py-0.5">{f.browser || 'browser'}</span>
                        </div>
                        <p className="mt-1 text-[9px] font-mono text-slate-500 truncate" title={f.filePath}>{f.folderPath || f.filePath}</p>
                        {f.errorMessage && <p className="mt-1 text-[9px] text-rose-200/80 leading-snug line-clamp-2">{f.errorMessage}</p>}
                        <p className="mt-1 text-[8px] text-slate-500 tabular-nums">{fmtDateTime(f.createdAt)}{f.environment ? ` · ${f.environment}` : ''}</p>
                      </div>
                    ))}
                  </div>
                )
              )}
            </div>

            <div className="p-3.5 border-t border-pw-border space-y-1.5">
              <button
                onClick={() => openReport(drawer.reportPath)}
                disabled={!drawer.reportPath}
                title={drawer.reportPath ? 'Open the native Playwright HTML report for the latest batch in scope' : 'No HTML report stored for the latest batch'}
                className="w-full px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-[11px] font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <ExternalLink className="w-4 h-4" /> Open Native Playwright HTML Report
              </button>
              <p className="text-[8px] text-slate-600 text-center">Esc or click outside to close · report belongs to the latest batch in scope</p>
            </div>
          </aside>
        </div>
      )}

      <WorkersModal
        open={workersModalOpen}
        title="Run Full Regression Suite"
        description="Pick the browsers (overrides playwright.config.ts) and parallel workers for this batch."
        confirmLabel="Start Regression Run"
        defaultWorkers={4}
        onConfirm={(workers, browsers) => {
          setWorkersModalOpen(false);
          onQuickRun(workers, browsers);
        }}
        onClose={() => setWorkersModalOpen(false)}
      />
    </div>
  );
};

/* ── Compact 3D-tilt KPI tile (horizontal strip) ────────────────────────────── */

interface KpiTileProps {
  tone: string;
  label: string;
  icon: React.ReactNode;
  delayMs?: number;
  latestValue: number;
  latestFormat: (v: number) => string;
  latestSuffix?: React.ReactNode;
  scopeValue: string;
  scopeCaption: string;
}

const KpiTile: React.FC<KpiTileProps> = ({ tone, label, icon, delayMs = 0, latestValue, latestFormat, latestSuffix, scopeValue, scopeCaption }) => {
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });
  const onMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ry = ((e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)) * 6;
    const rx = -((e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)) * 5;
    setTilt({ rx, ry });
  };
  const onMouseLeave = () => setTilt({ rx: 0, ry: 0 });

  return (
    <div className="kpi-scene h-[4.5rem] pacc-animate-in" style={{ animationDelay: `${delayMs}ms` }}>
      <div
        className={`kpi-tilt ${tone} h-full`}
        style={{ transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)` }}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        role="group"
        aria-label={`${label}: latest ${latestFormat(latestValue)}, scope ${scopeValue}`}
      >
        <div className="kpi-glass h-full">
          <div className="kpi-face-pad h-full flex items-center gap-2 px-2.5 py-2">
            <span className="kpi-tile-badge w-8 h-8 shrink-0 rounded-lg border border-white/10 bg-slate-900/60 flex items-center justify-center">
              {icon}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1">
                <span className="text-[7px] font-bold uppercase tracking-[0.14em] text-slate-400 truncate">{label}</span>
                <span className="ml-auto text-[6px] font-extrabold tracking-[0.18em] shrink-0" style={{ color: 'var(--tone-text)' }}>LATEST</span>
              </div>
              <div className="text-xl leading-6 font-extrabold text-white tabular-nums tracking-tight">
                {latestFormat(latestValue)}
                {latestSuffix}
              </div>
            </div>
            <div className="shrink-0 text-right border-l border-white/5 pl-2">
              <div className="text-[6px] font-extrabold tracking-[0.18em] text-slate-500">IN SCOPE</div>
              <div className="text-[10px] font-bold text-slate-200 tabular-nums leading-3.5 mt-0.5">{scopeValue}</div>
              <div className="text-[6px] text-slate-600 max-w-[56px] leading-tight truncate" title={scopeCaption}>{scopeCaption}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/** Pass-rate tile — mini radial arc gauge instead of the icon badge. */
const KpiPassRateTile: React.FC<{ latestRate: number; scopeRate: number; scopeCaption: string; delayMs?: number }> = ({
  latestRate,
  scopeRate,
  scopeCaption,
  delayMs = 0,
}) => {
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });
  const onMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ry = ((e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)) * 6;
    const rx = -((e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)) * 5;
    setTilt({ rx, ry });
  };
  const R = 14;
  const CIRC = 2 * Math.PI * R;
  const offset = CIRC * (1 - Math.min(Math.max(latestRate, 0), 100) / 100);
  const healthy = latestRate >= 90;

  return (
    <div className="kpi-scene h-[4.5rem] pacc-animate-in" style={{ animationDelay: `${delayMs}ms` }}>
      <div
        className="kpi-tilt kpi-tone-emerald h-full"
        style={{ transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)` }}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setTilt({ rx: 0, ry: 0 })}
        role="group"
        aria-label={`Pass Rate: latest ${Math.round(latestRate)}%, scope ${Math.round(scopeRate)}%`}
      >
        <div className="kpi-glass h-full">
          <div className="kpi-face-pad h-full flex items-center gap-2 px-2.5 py-2">
            <svg viewBox="0 0 40 40" className="w-9 h-9 shrink-0" role="img" aria-label={`Pass rate ring ${Math.round(latestRate)}%`}>
              <g transform="rotate(-90 20 20)">
                <circle cx="20" cy="20" r={R} fill="none" stroke="#1e293b" strokeWidth="4.5" />
                <circle
                  cx="20" cy="20" r={R} fill="none"
                  stroke={healthy ? 'url(#passRingGrad)' : '#f59e0b'}
                  strokeWidth="4.5" strokeLinecap="round"
                  strokeDasharray={CIRC}
                  strokeDashoffset={offset}
                  style={{ transition: 'stroke-dashoffset 0.75s cubic-bezier(0.22, 1, 0.36, 1)' }}
                />
              </g>
              <text x="20" y="21" textAnchor="middle" dominantBaseline="central" fill="#a7f3d0" fontSize={9.5} fontWeight={800} className="tabular-nums">
                {Math.round(latestRate)}
              </text>
            </svg>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1">
                <span className="text-[7px] font-bold uppercase tracking-[0.14em] text-slate-400 truncate">Pass Rate</span>
                <span className="ml-auto text-[6px] font-extrabold tracking-[0.18em] text-emerald-300 shrink-0">LATEST</span>
              </div>
              <div className="text-xl leading-6 font-extrabold text-white tabular-nums tracking-tight">{Math.round(latestRate)}%</div>
            </div>
            <div className="shrink-0 text-right border-l border-white/5 pl-2">
              <div className="text-[6px] font-extrabold tracking-[0.18em] text-slate-500">IN SCOPE</div>
              <div className="text-[10px] font-bold text-slate-200 tabular-nums leading-3.5 mt-0.5">{Math.round(scopeRate)}%</div>
              <div className="text-[6px] text-slate-600 max-w-[56px] leading-tight truncate" title={scopeCaption}>{scopeCaption}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
