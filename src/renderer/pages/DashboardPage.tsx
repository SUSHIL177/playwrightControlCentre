import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  AreaChart,
  Area,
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

/* ── SVG geometry helpers (donut) ─────────────────────────────────────────── */

const DONUT_CX = 110;
const DONUT_CY = 108;
const R_OUT = 74;
const R_IN = 45;

const polarPoint = (r: number, angleDeg: number) => {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return { x: DONUT_CX + r * Math.cos(a), y: DONUT_CY + r * Math.sin(a) };
};

const annularSector = (rOuter: number, rInner: number, startAngle: number, endAngle: number) => {
  const large = endAngle - startAngle > 180 ? 1 : 0;
  const p0 = polarPoint(rOuter, endAngle);
  const p1 = polarPoint(rOuter, startAngle);
  const p2 = polarPoint(rInner, startAngle);
  const p3 = polarPoint(rInner, endAngle);
  return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${rOuter} ${rOuter} 0 ${large} 0 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} L ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} A ${rInner} ${rInner} 0 ${large} 1 ${p3.x.toFixed(2)} ${p3.y.toFixed(2)} Z`;
};

const topArc = (r: number, fromAngle: number, toAngle: number) => {
  const p0 = polarPoint(r, fromAngle);
  const p1 = polarPoint(r, toAngle);
  return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${r} ${r} 0 0 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
};

/* ── 3D isometric stacked pillars (Recharts custom Bar shape) ────────────── */

const ISO_DX = 9;
const ISO_DY = -7;

const ISO_PALETTE = {
  passed: { grad: 'isoGradPassed', side: '#053d2b', top: '#6ee7b7', stroke: '#a7f3d0' },
  failed: { grad: 'isoGradFailed', side: '#5b0e26', top: '#fda4af', stroke: '#fecdd3' },
  flaky: { grad: 'isoGradFlaky', side: '#5f3a05', top: '#fde68a', stroke: '#fef3c7' },
} as const;

type IsoTone = keyof typeof ISO_PALETTE;

const makeIsoPillar = (tone: IsoTone): React.FC<any> =>
  function IsoPillar(props: any) {
    const { x = 0, y = 0, width = 0, height = 0, payload } = props;
    if (!Number.isFinite(height) || height <= 0 || width <= 0) return <g />;
    const P = ISO_PALETTE[tone];
    // Only the top-most non-zero segment of the stack gets a cap face.
    const topKey: IsoTone = (payload?.flaky ?? 0) > 0 ? 'flaky' : (payload?.failed ?? 0) > 0 ? 'failed' : 'passed';
    const showCap = topKey === tone;
    const x2 = x + width;
    return (
      <g className="iso-pillar">
        {/* shaded right side face */}
        <polygon
          points={`${x2},${y} ${x2 + ISO_DX},${y + ISO_DY} ${x2 + ISO_DX},${y + height + ISO_DY} ${x2},${y + height}`}
          fill={P.side}
        />
        {/* neon gradient front face */}
        <rect x={x} y={y} width={width} height={height} fill={`url(#${P.grad})`} />
        {/* vertical light stripe for depth */}
        <rect x={x + width * 0.18} y={y + 3} width={Math.max(2, width * 0.16)} height={Math.max(0, height - 6)} fill="#ffffff" opacity={0.16} rx={2} />
        {/* isometric top cap */}
        {showCap && (
          <polygon
            points={`${x},${y} ${x2},${y} ${x2 + ISO_DX},${y + ISO_DY} ${x + ISO_DX},${y + ISO_DY}`}
            fill={P.top}
            stroke={P.stroke}
            strokeWidth={1.1}
            strokeLinejoin="round"
          />
        )}
      </g>
    );
  };

const PassedPillar = makeIsoPillar('passed');
const FailedPillar = makeIsoPillar('failed');
const FlakyPillar = makeIsoPillar('flaky');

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
        <animate attributeName="r" values="6;13;6" dur="1.7s" repeatCount="indefinite" />
        <animate attributeName="opacity" values="0.4;0.08;0.4" dur="1.7s" repeatCount="indefinite" />
      </circle>
      <circle cx={cx} cy={cy} r={4.2} fill={stroke} stroke="#0b1120" strokeWidth={2} />
    </g>
  );
};

/** Hidden defs shared by the SVG charts (gradients, glows, speculars). */
const ChartDefs: React.FC = () => (
  <svg aria-hidden="true" width="0" height="0" style={{ position: 'absolute' }}>
    <defs>
      {/* Isometric pillar gradients */}
      <linearGradient id="isoGradPassed" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#34d399" />
        <stop offset="52%" stopColor="#10b981" />
        <stop offset="100%" stopColor="#065f46" />
      </linearGradient>
      <linearGradient id="isoGradFailed" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#fb7185" />
        <stop offset="52%" stopColor="#f43f5e" />
        <stop offset="100%" stopColor="#9f1239" />
      </linearGradient>
      <linearGradient id="isoGradFlaky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#fde68a" />
        <stop offset="52%" stopColor="#f59e0b" />
        <stop offset="100%" stopColor="#92400e" />
      </linearGradient>

      {/* Donut slice gradients (specular top → saturated core → deep base) */}
      <linearGradient id="donutGradPassed" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#6ee7b7" /><stop offset="48%" stopColor="#10b981" /><stop offset="100%" stopColor="#065f46" />
      </linearGradient>
      <linearGradient id="donutGradFailed" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#fda4af" /><stop offset="48%" stopColor="#f43f5e" /><stop offset="100%" stopColor="#881337" />
      </linearGradient>
      <linearGradient id="donutGradSkipped" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#cbd5e1" /><stop offset="48%" stopColor="#64748b" /><stop offset="100%" stopColor="#1e293b" />
      </linearGradient>
      <linearGradient id="donutGradFlaky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#fde68a" /><stop offset="48%" stopColor="#f59e0b" /><stop offset="100%" stopColor="#78350f" />
      </linearGradient>

      {/* Pass-rate ring gradient */}
      <linearGradient id="passRingGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#6ee7b7" /><stop offset="100%" stopColor="#10b981" />
      </linearGradient>

      {/* Trend area fills (multi-stop vertical fade) */}
      <linearGradient id="trendGradSky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#38bdf8" stopOpacity={0.48} />
        <stop offset="55%" stopColor="#38bdf8" stopOpacity={0.13} />
        <stop offset="100%" stopColor="#38bdf8" stopOpacity={0.02} />
      </linearGradient>
      <linearGradient id="trendGradIndigo" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#a5b4fc" stopOpacity={0.48} />
        <stop offset="55%" stopColor="#818cf8" stopOpacity={0.13} />
        <stop offset="100%" stopColor="#818cf8" stopOpacity={0.02} />
      </linearGradient>

      {/* Donut centre HUD glow */}
      <radialGradient id="hudGlow" cx="0.5" cy="0.42" r="0.75">
        <stop offset="0%" stopColor="#164e63" stopOpacity={0.9} />
        <stop offset="72%" stopColor="#0b1120" stopOpacity={0.95} />
        <stop offset="100%" stopColor="#020617" stopOpacity={1} />
      </radialGradient>

      {/* Trend stroke neon glows */}
      <filter id="trendGlowSky" x="-15%" y="-60%" width="130%" height="220%">
        <feDropShadow dx="0" dy="0" stdDeviation="5" floodColor="#38bdf8" floodOpacity="0.55" />
      </filter>
      <filter id="trendGlowIndigo" x="-15%" y="-60%" width="130%" height="220%">
        <feDropShadow dx="0" dy="0" stdDeviation="5" floodColor="#a5b4fc" floodOpacity="0.55" />
      </filter>
    </defs>
  </svg>
);

/* ── Drill-down drawer model ──────────────────────────────────────────────── */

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

  // ── Filters ───────────────────────────────────────────────────────────────
  const [timeRange, setTimeRange] = useState<'last5' | 'last15' | 'all'>('last5');
  const [browser, setBrowser] = useState<'all' | BrowserType>('all');
  const [environment, setEnvironment] = useState<'all' | string>('all');
  const [trendMode, setTrendMode] = useState<'stability' | 'duration'>('stability');
  const [deepDive, setDeepDive] = useState<'folders' | 'ai'>('folders');
  const [explodedSlice, setExplodedSlice] = useState<string | null>(null);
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
  const filtersActive = timeRange !== 'last5' || browser !== 'all' || environment !== 'all';
  const filteredBatches = useMemo(() => {
    let out = sortedBatches.filter(
      (b) => (browser === 'all' || b.browsers?.includes(browser)) && (environment === 'all' || b.environment === environment)
    );
    if (timeRange === 'last5') out = out.slice(0, 5);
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
  const donutSlices = useMemo(() => {
    if (!latest) return [];
    const raw = [
      { name: 'Passed' as const, value: latest.passed, grad: 'donutGradPassed', dark: '#053d2b' },
      { name: 'Failed' as const, value: latest.failed, grad: 'donutGradFailed', dark: '#4c0519' },
      { name: 'Skipped' as const, value: latest.skipped, grad: 'donutGradSkipped', dark: '#0f172a' },
      { name: 'Flaky' as const, value: latest.flaky, grad: 'donutGradFlaky', dark: '#451a03' },
    ].filter((s) => s.value > 0);
    const total = raw.reduce((s, x) => s + x.value, 0);
    let angle = 0;
    const pad = raw.length > 1 ? 2.4 : 0;
    return raw.map((s) => {
      const sweep = (s.value / total) * 360;
      const start = angle + pad / 2;
      // A full-circle single slice must clamp below 360° or the arc collapses to a point.
      const rawEnd = angle + sweep - pad / 2;
      const end = sweep >= 360 ? start + 359.9 : Math.max(rawEnd, start + 0.1);
      const mid = angle + sweep / 2;
      angle += sweep;
      const midRad = ((mid - 90) * Math.PI) / 180;
      return {
        ...s,
        start,
        end,
        explodeX: Math.cos(midRad) * 10,
        explodeY: Math.sin(midRad) * 10,
        pct: Math.round((s.value / total) * 100),
      };
    });
  }, [latest]);
  const donutTotal = donutSlices.reduce((s, x) => s + x.value, 0);

  const pillarData = useMemo(
    () =>
      chronological.map((b) => ({
        label: batchAxisLabel(b),
        fullLabel: batchFullLabel(b),
        passed: b.passed,
        failed: b.failed,
        flaky: b.flaky,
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
    <div className="relative p-6 space-y-6 overflow-x-hidden">
      <ChartDefs />
      {/* ambient backdrop glows */}
      <div aria-hidden="true" className="pointer-events-none absolute -top-40 left-1/4 w-[540px] h-[380px] rounded-full" style={{ background: 'radial-gradient(ellipse at center, rgba(56,189,248,0.09) 0%, transparent 70%)' }} />
      <div aria-hidden="true" className="pointer-events-none absolute top-64 -right-40 w-[480px] h-[420px] rounded-full" style={{ background: 'radial-gradient(ellipse at center, rgba(52,211,153,0.07) 0%, transparent 70%)' }} />

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="relative flex flex-wrap items-center justify-between gap-3 pacc-animate-in">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold text-white tracking-tight">QA Automation Intelligence Overview</h1>
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[9px] font-bold tracking-[0.18em] text-emerald-300 border border-emerald-500/40 bg-emerald-500/10 rounded-full px-2.5 py-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 pacc-pulse-dot" /> LIVE TELEMETRY
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Executive dashboard — live telemetry from <span className="text-sky-400 font-mono">{project.name}</span>
            {' '}({batches.length} stored batch{batches.length === 1 ? '' : 'es'} • {filteredBatches.reduce((s, b) => s + b.totalTests, 0).toLocaleString()} test runs in view)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            title="Refresh Dashboard Telemetry"
            aria-label="Refresh Dashboard Telemetry"
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-60 disabled:cursor-wait text-slate-200 transition-colors"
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
              className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-[0_0_18px_-6px_rgba(56,189,248,0.55)]"
            >
              <ExternalLink className="w-3.5 h-3.5" /> Open Latest HTML Report
            </button>
          )}
          <button
            onClick={() => setWorkersModalOpen(true)}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2 shadow-[0_0_18px_-6px_rgba(52,211,153,0.55)] transition-colors"
          >
            <Play className="w-3.5 h-3.5 fill-current" /> Run Full Regression
          </button>
        </div>
      </div>

      {reportError && (
        <div className="px-4 py-2 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs">{reportError}</div>
      )}
      {refreshError && (
        <div className="px-4 py-2 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs">
          Unable to refresh telemetry: {refreshError}
        </div>
      )}

      {/* ── Filter bar ─────────────────────────────────────────────────────── */}
      <div className="relative bg-pw-panel/80 backdrop-blur border border-pw-border rounded-xl px-4 py-3 flex flex-wrap items-center gap-x-5 gap-y-3 pacc-animate-in-delay-1">
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">
          <Filter className="w-3.5 h-3.5 text-sky-400" /> Filters
        </div>

        {/* Time range */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-500 uppercase tracking-wide hidden lg:inline">Time</span>
          <div className="flex items-center rounded-lg border border-pw-border overflow-hidden bg-pw-navy/60">
            {([
              ['last5', 'Last 5 Runs'],
              ['last15', 'Last 15 Runs'],
              ['all', 'All Time'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setTimeRange(key)}
                aria-pressed={timeRange === key}
                className={`telemetry-pill px-2.5 py-1.5 text-[11px] font-semibold text-slate-400 hover:text-slate-100 ${timeRange === key ? 'active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Browser */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-500 uppercase tracking-wide hidden lg:inline">Browser</span>
          <div className="flex items-center rounded-lg border border-pw-border overflow-hidden bg-pw-navy/60">
            {([
              ['all', 'All'],
              ['chromium', 'Chromium'],
              ['firefox', 'Firefox'],
              ['webkit', 'WebKit'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setBrowser(key as 'all' | BrowserType)}
                aria-pressed={browser === key}
                className={`telemetry-pill px-2.5 py-1.5 text-[11px] font-semibold text-slate-400 hover:text-slate-100 ${browser === key ? 'active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Environment */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-500 uppercase tracking-wide hidden lg:inline">Env</span>
          <select
            value={environment}
            onChange={(e) => setEnvironment(e.target.value)}
            aria-label="Environment filter"
            className="bg-pw-navy border border-pw-border rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 focus:outline-none focus:border-sky-500 max-w-[150px]"
          >
            <option value="all">All environments</option>
            {environments.map((env) => (
              <option key={env} value={env}>
                {env}
              </option>
            ))}
          </select>
        </div>

        <div className="ml-auto flex items-center gap-3">
          <span className="text-[10px] text-slate-500 tabular-nums">
            {filteredBatches.length} batch{filteredBatches.length === 1 ? '' : 'es'} in view
          </span>
          {filtersActive && (
            <button
              onClick={() => {
                setTimeRange('last5');
                setBrowser('all');
                setEnvironment('all');
              }}
              className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-400 hover:text-sky-300 transition-colors"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          )}
        </div>
      </div>

      {/* ── Empty states ───────────────────────────────────────────────────── */}
      {!hasAnyBatches ? (
        <div className="relative rounded-2xl border border-sky-500/25 bg-gradient-to-br from-sky-950/40 via-pw-panel to-emerald-950/30 overflow-hidden pacc-animate-in-delay-2">
          <div aria-hidden="true" className="absolute -top-24 left-1/2 -translate-x-1/2 w-[560px] h-[320px] rounded-full" style={{ background: 'radial-gradient(ellipse at center, rgba(56,189,248,0.16) 0%, transparent 70%)' }} />
          <div className="relative flex flex-col items-center text-center px-6 py-14">
            <div className="w-20 h-20 rounded-2xl border border-sky-500/40 bg-sky-500/10 flex items-center justify-center pacc-halo">
              <Rocket className="w-9 h-9 text-sky-300" />
            </div>
            <h2 className="mt-6 text-2xl font-bold text-white tracking-tight">No telemetry yet — let&apos;s light up this dashboard</h2>
            <p className="mt-2 text-sm text-slate-400 max-w-md">
              <span className="text-sky-400 font-mono">{project.name}</span> is imported and scanned, but no execution has been recorded. Your first run will populate every KPI and chart here with real data.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-300">
              {[
                'Project imported & scanned',
                'Run the full regression',
                'Watch KPIs come alive',
              ].map((step, i) => (
                <React.Fragment key={i}>
                  <span className="flex items-center gap-1.5 border border-pw-border bg-pw-navy/70 rounded-full px-3 py-1.5">
                    <span className="w-4 h-4 rounded-full bg-sky-500/25 text-sky-300 text-[9px] font-bold flex items-center justify-center">{i + 1}</span>
                    {step}
                  </span>
                  {i < 2 && <ChevronRight className="w-4 h-4 text-slate-600" />}
                </React.Fragment>
              ))}
            </div>
            <button
              onClick={() => setWorkersModalOpen(true)}
              className="mt-8 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold flex items-center gap-2 shadow-[0_0_32px_-8px_rgba(52,211,153,0.65)] transition-all hover:scale-[1.03]"
            >
              <Play className="w-4 h-4 fill-current" /> Run Full Regression
            </button>
          </div>
        </div>
      ) : filteredBatches.length === 0 ? (
        <div className="bg-pw-panel border border-pw-border rounded-2xl p-10 text-center pacc-animate-in-delay-2">
          <FlaskConical className="w-8 h-8 text-slate-600 mx-auto" />
          <h3 className="mt-3 text-base font-semibold text-slate-200">No batches match the current filters</h3>
          <p className="mt-1 text-xs text-slate-500">Try widening the time range, or clearing the browser / environment filter.</p>
          <button
            onClick={() => {
              setTimeRange('all');
              setBrowser('all');
              setEnvironment('all');
            }}
            className="mt-4 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Show all batches
          </button>
        </div>
      ) : (
        <>
          {/* ── KPI cards (3D tilt, glassmorphic, spring count-up) ─────────── */}
          <p className="text-[10px] text-slate-500 -mb-3 flex items-center gap-1.5 px-0.5">
            <Info className="w-3 h-3" /> Figures are the latest run in the current filter scope — tilt a card with your cursor — all-time totals pinned below each value.
          </p>
          <div className="grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-6 gap-4">
            <KpiCard tone="kpi-tone-sky" label="Discovered Tests" delayMs={0}
              icon={<CheckCircle2 className="w-4 h-4 text-sky-400" />}
              latestValue={animDiscovered} latestFormat={fmtInt}
              allTimeValue={fmtInt(animExecuted)} allTimeCaption="executions recorded" />
            <KpiPassRateCard latestRate={animRate} allTimeRate={animTotalRate} allTimeCaption={`${fmtInt(animExecuted)} runs`} delayMs={70} />
            <KpiCard tone="kpi-tone-emerald" label="Total Passed" delayMs={140}
              icon={<CheckCircle2 className="w-4 h-4 text-emerald-400" />}
              latestValue={animPassed} latestFormat={fmtInt}
              allTimeValue={fmtInt(animTotalPassed)} allTimeCaption={`${filteredBatches.length} batch${filteredBatches.length === 1 ? '' : 'es'}`} />
            <KpiCard tone="kpi-tone-rose" label="Total Failed" delayMs={210}
              icon={<AlertTriangle className="w-4 h-4 text-rose-400" />}
              latestValue={animFailed} latestFormat={fmtInt}
              allTimeValue={fmtInt(animTotalFailed)} allTimeCaption={`${filteredBatches.length} batch${filteredBatches.length === 1 ? '' : 'es'}`} />
            <KpiCard tone="kpi-tone-amber" label="Flaky / Skipped" delayMs={280}
              icon={<Activity className="w-4 h-4 text-amber-400" />}
              latestValue={animFlaky} latestFormat={fmtInt} latestSuffix={<span className="text-[11px] font-semibold text-slate-400"> / {latestSkipped} skipped</span>}
              allTimeValue={fmtInt(animTotalFlaky)} allTimeCaption={`${totalSkipped} skipped all-time`} />
            <KpiCard tone="kpi-tone-indigo" label="Avg Duration" delayMs={350}
              icon={<Clock className="w-4 h-4 text-indigo-400" />}
              latestValue={animDuration} latestFormat={(v) => fmtFixed(v, 1)} latestSuffix={<span className="text-[11px] font-semibold text-slate-400"> min</span>}
              allTimeValue={`${fmtFixed(animAvgDuration, 1)} min`} allTimeCaption="mean per run" />
          </div>

          {/* ── Centrepiece charts: donut + isometric pillars ─────────────── */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* (a) 3D extruded donut — latest batch composition */}
            <section className="xl:col-span-5 bg-pw-panel border border-pw-border rounded-2xl p-4 flex flex-col shadow-[0_18px_44px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-1">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[11px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-[3px] bg-gradient-to-br from-sky-400 to-sky-700 shadow-[0_0_8px_rgba(56,189,248,0.6)]" />
                  Latest Batch Composition
                </h2>
                {latest && (
                  <button onClick={() => openReport(latest.htmlReportPath)} title="Open native Playwright HTML report"
                    className="text-[10px] font-semibold text-sky-300 border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 rounded-full px-2.5 py-1 transition-colors flex items-center gap-1">
                    {batchShortLabel(latest)} <ChevronRight className="w-3 h-3" />
                  </button>
                )}
              </div>
              <div className="flex-1 flex items-center justify-center py-2">
                {donutSlices.length === 0 ? (
                  <p className="text-xs text-slate-500">Latest batch recorded 0 parsed test items.</p>
                ) : (
                  <svg viewBox="0 0 220 236" className="w-full max-w-[330px]" role="img" aria-label={`Latest batch breakdown: ${latestPassed} passed, ${latestFailed} failed, ${latestFlaky} flaky, ${latestSkipped} skipped`}>
                    {/* ground shadow */}
                    <ellipse cx={DONUT_CX} cy={222} rx={80} ry={9} fill="#020617" opacity={0.6} />
                    {/* extrusion layer (bottom thickness) */}
                    <g transform="translate(0,10)">
                      {donutSlices.map((s) => (
                        <path key={`ex-${s.name}`} d={annularSector(R_OUT, R_IN, s.start, s.end)} fill={s.dark} stroke="#020617" strokeWidth={1} />
                      ))}
                    </g>
                    {/* top faces */}
                    <g>
                      {donutSlices.map((s) => {
                        const exploded = explodedSlice === s.name;
                        return (
                          <path
                            key={s.name}
                            d={annularSector(R_OUT, R_IN, s.start, s.end)}
                            fill={`url(#${s.grad})`}
                            stroke="#0b1120"
                            strokeWidth={2}
                            strokeLinejoin="round"
                            role="button"
                            tabIndex={0}
                            aria-label={`${s.name}: ${s.value} tests (${s.pct}%) — open details`}
                            className={`donut-slice ${explodedSlice && !exploded ? 'dimmed' : ''}`}
                            style={{ transform: exploded ? `translate(${s.explodeX}px, ${s.explodeY}px)` : undefined }}
                            onMouseEnter={() => setExplodedSlice(s.name)}
                            onMouseLeave={() => setExplodedSlice(null)}
                            onFocus={() => setExplodedSlice(s.name)}
                            onBlur={() => setExplodedSlice(null)}
                            onClick={() => openSegmentDrawer(s.name)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openSegmentDrawer(s.name);
                              }
                            }}
                          />
                        );
                      })}
                      {/* specular highlight arc across the top of the ring */}
                      <path d={topArc(R_OUT - 7, 296, 64)} fill="none" stroke="#ffffff" strokeOpacity={0.4} strokeWidth={3.5} strokeLinecap="round" pointerEvents="none" />
                    </g>
                    {/* centre HUD */}
                    <circle cx={DONUT_CX} cy={DONUT_CY} r={R_IN - 7} fill="url(#hudGlow)" stroke="rgba(56,189,248,0.35)" strokeWidth={1} />
                    <text x={DONUT_CX} y={DONUT_CY - 8} textAnchor="middle" fill="#e2e8f0" fontSize={25} fontWeight={800} className="tabular-nums">
                      {latestPassRate}%
                    </text>
                    <text x={DONUT_CX} y={DONUT_CY + 5} textAnchor="middle" fill="#7dd3fc" fontSize={7.5} fontWeight={700} letterSpacing={2.2}>
                      PASS RATE
                    </text>
                    <text x={DONUT_CX} y={DONUT_CY + 19} textAnchor="middle" fill="#94a3b8" fontSize={8.5} className="tabular-nums">
                      {latestTotal} tests
                    </text>
                  </svg>
                )}
              </div>
              {/* legend */}
              {donutSlices.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5">
                  {donutSlices.map((s) => (
                    <button
                      key={s.name}
                      onMouseEnter={() => setExplodedSlice(s.name)}
                      onMouseLeave={() => setExplodedSlice(null)}
                      onClick={() => openSegmentDrawer(s.name)}
                      className="flex items-center gap-2 rounded-lg border border-pw-border/70 bg-pw-navy/60 hover:border-sky-500/40 hover:bg-sky-500/5 px-2.5 py-1.5 text-left transition-colors"
                    >
                      <span className="w-2.5 h-2.5 rounded-[4px] shrink-0" style={{ backgroundColor: ({ Passed: '#10b981', Failed: '#f43f5e', Skipped: '#64748b', Flaky: '#f59e0b' } as Record<string, string>)[s.name] }} />
                      <span className="text-[11px] text-slate-300 truncate">{s.name}</span>
                      <span className="ml-auto text-[11px] font-semibold text-slate-100 tabular-nums">{s.value}</span>
                      <span className="text-[9px] text-slate-500 tabular-nums w-8 text-right">{s.pct}%</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* (b) 3D isometric stacked pillars — batch history */}
            <section className="xl:col-span-7 bg-pw-panel border border-pw-border rounded-2xl p-4 flex flex-col shadow-[0_18px_44px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[11px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-[3px] bg-gradient-to-br from-emerald-400 to-emerald-800 shadow-[0_0_8px_rgba(52,211,153,0.55)]" />
                  Batch History — 3D Pillars
                </h2>
                <div className="flex items-center gap-3 text-[9px] font-semibold text-slate-400">
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-[2px] bg-emerald-400" />Passed</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-[2px] bg-rose-400" />Failed</span>
                  <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-[2px] bg-amber-400" />Flaky</span>
                </div>
              </div>
              <p className="text-[10px] text-slate-500 mt-1">Stacked per stored batch ({timeRange === 'all' ? 'all time' : timeRange === 'last15' ? 'last 15 runs' : 'last 5 runs'} in scope) — hover a pillar to elevate it.</p>
              <div className="flex-1 min-h-[248px] mt-1">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={pillarData} margin={{ top: 18, right: 14, left: 0, bottom: 0 }} barCategoryGap="30%">
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                    <XAxis dataKey="label" stroke="#5b6b83" fontSize={10} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={12} />
                    <YAxis stroke="#475569" fontSize={10} width={26} tickLine={false} axisLine={false} allowDecimals={false} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: 'rgba(148,163,184,0.07)' }} />
                    <Bar dataKey="passed" name="Passed" stackId="pillar" fill="#10b981" maxBarSize={56} shape={<PassedPillar />} />
                    <Bar dataKey="failed" name="Failed" stackId="pillar" fill="#f43f5e" maxBarSize={56} shape={<FailedPillar />} />
                    <Bar dataKey="flaky" name="Flaky" stackId="pillar" fill="#f59e0b" maxBarSize={56} shape={<FlakyPillar />} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* ── Trend + folder/AI deep dive ────────────────────────────────── */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* (c) glowing 3D-depth spline trend with toggle */}
            <section className="xl:col-span-7 bg-pw-panel border border-pw-border rounded-2xl p-4 flex flex-col shadow-[0_18px_44px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[11px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-2">
                  <span className="w-2 h-2 rounded-[3px] bg-gradient-to-br from-sky-400 to-indigo-700 shadow-[0_0_8px_rgba(56,189,248,0.6)]" />
                  Stability Trend
                </h2>
                <div className="flex items-center rounded-lg border border-pw-border overflow-hidden bg-pw-navy/60" role="tablist" aria-label="Trend metric">
                  <button role="tab" aria-selected={trendMode === 'stability'}
                    onClick={() => setTrendMode('stability')}
                    className={`telemetry-pill px-3 py-1.5 text-[10px] font-bold text-slate-400 hover:text-slate-100 ${trendMode === 'stability' ? 'active' : ''}`}>
                    Pass % Stability
                  </button>
                  <button role="tab" aria-selected={trendMode === 'duration'}
                    onClick={() => setTrendMode('duration')}
                    className={`telemetry-pill px-3 py-1.5 text-[10px] font-bold text-slate-400 hover:text-slate-100 ${trendMode === 'duration' ? 'active' : ''}`}>
                    Batch Duration (s)
                  </button>
                </div>
              </div>
              <div className="flex-1 min-h-[248px] mt-2">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={trendData} margin={{ top: 16, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                    <XAxis dataKey="label" stroke="#5b6b83" fontSize={10} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={14} />
                    {trendMode === 'stability' ? (
                      <YAxis domain={[0, 100]} stroke="#475569" fontSize={10} width={26} tickLine={false} axisLine={false} />
                    ) : (
                      <YAxis domain={[0, (max: number) => Math.max(10, Math.ceil(max * 1.25))]} stroke="#475569" fontSize={10} width={30} tickLine={false} axisLine={false} />
                    )}
                    <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'rgba(125,211,252,0.45)', strokeWidth: 1.2, strokeDasharray: '4 3' }} />
                    <Area
                      type="monotone"
                      dataKey={trendMode === 'stability' ? 'passPct' : 'durationSec'}
                      name={trendMode === 'stability' ? 'Pass %' : 'Duration (s)'}
                      stroke={trendMode === 'stability' ? '#38bdf8' : '#a5b4fc'}
                      strokeWidth={2.5}
                      fill={trendMode === 'stability' ? 'url(#trendGradSky)' : 'url(#trendGradIndigo)'}
                      filter={trendMode === 'stability' ? 'url(#trendGlowSky)' : 'url(#trendGlowIndigo)'}
                      dot={false}
                      activeDot={<PulseDot stroke={trendMode === 'stability' ? '#38bdf8' : '#a5b4fc'} />}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* (d) module/folder density ⇄ AI root-cause depth bars */}
            <section className="xl:col-span-5 bg-pw-panel border border-pw-border rounded-2xl p-4 flex flex-col shadow-[0_18px_44px_-22px_rgba(0,0,0,0.8)] pacc-animate-in-delay-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[11px] font-bold text-slate-300 uppercase tracking-[0.16em] flex items-center gap-2">
                  {deepDive === 'folders'
                    ? <><FolderTree className="w-3.5 h-3.5 text-sky-400" /> Folder Health</>
                    : <><Sparkles className="w-3.5 h-3.5 text-rose-400" /> AI Failure Root-Cause</>}
                </h2>
                <div className="flex items-center rounded-lg border border-pw-border overflow-hidden bg-pw-navy/60" role="tablist" aria-label="Deep-dive dataset">
                  <button role="tab" aria-selected={deepDive === 'folders'} onClick={() => setDeepDive('folders')}
                    className={`telemetry-pill px-2.5 py-1.5 text-[10px] font-bold text-slate-400 hover:text-slate-100 ${deepDive === 'folders' ? 'active' : ''}`}>
                    Folders
                  </button>
                  <button role="tab" aria-selected={deepDive === 'ai'} onClick={() => setDeepDive('ai')}
                    className={`telemetry-pill px-2.5 py-1.5 text-[10px] font-bold text-slate-400 hover:text-slate-100 ${deepDive === 'ai' ? 'active' : ''}`}>
                    AI Root-Cause
                  </button>
                </div>
              </div>
              <p className="text-[10px] text-slate-500 mt-1">
                {deepDive === 'folders'
                  ? 'Pass density per spec folder — click a row to inspect its tests.'
                  : 'Failure categories assigned by failure intelligence — click a row to inspect them.'}
              </p>

              <div className="flex-1 mt-2 overflow-y-auto max-h-[300px] pr-0.5">
                {deepDive === 'folders' ? (
                  folderHealth.length === 0 ? (
                    <p className="text-xs text-slate-500 text-center pt-10">No discovered tests yet — rescan the project to populate folder health.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {folderHealth.map((f) => (
                        <button key={f.folder} onClick={() => openFolderDrawer(f.folder)}
                          className="w-full text-left rounded-xl border border-transparent hover:border-pw-border hover:bg-pw-navy/60 px-2.5 py-2 transition-colors group"
                          title={f.folder}>
                          <div className="flex items-center gap-3">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${f.passPct >= 90 ? 'bg-emerald-400' : f.passPct >= 70 ? 'bg-amber-400' : 'bg-rose-400'}`} />
                            <span className="font-mono text-[11px] text-slate-200 truncate">{folderDisplay(f.folder)}</span>
                            <span className="ml-auto flex items-baseline gap-2 shrink-0">
                              <span className="text-[12px] font-bold text-slate-100 tabular-nums">{f.passPct}<span className="text-[9px] text-slate-500">%</span></span>
                              <span className="text-[9px] text-rose-400/90 tabular-nums w-14 text-right">{f.failed} failing</span>
                            </span>
                          </div>
                          <div className="mt-1.5 flex items-center gap-2">
                            <div className="bevel-track h-[9px] flex-1">
                              <div
                                className={`bevel-fill h-full ${f.passPct < 70 ? 'bevel-fill-rose' : ''}`}
                                style={{ width: `${Math.max(f.passPct, 2)}%`, background: f.passPct < 70
                                  ? 'linear-gradient(180deg,#fda4af 0%,#f43f5e 45%,#be123d 100%)'
                                  : f.passPct < 90
                                    ? 'linear-gradient(180deg,#fde68a 0%,#f59e0b 45%,#b45309 100%)'
                                    : 'linear-gradient(180deg,#6ee7b7 0%,#10b981 45%,#047857 100%)' }}
                              />
                            </div>
                            <span className="text-[9px] text-slate-500 tabular-nums w-14 text-right">{f.total} tests</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )
                ) : aiRootCause.length === 0 ? (
                  <div className="flex flex-col items-center justify-center text-center gap-2 pt-8 px-4">
                    <AlertTriangle className="w-7 h-7 text-slate-600" />
                    <p className="text-xs text-slate-400">No analyzed failures in this filter scope.</p>
                    <p className="text-[10px] text-slate-500 leading-relaxed">Failures are auto-analyzed after each run when the offline engine is active. Open <strong className="text-slate-300">Failure Intelligence</strong> and Analyze a batch — its category distribution will appear here.</p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {aiRootCause.map((r) => (
                      <button key={r.name} onClick={() => openCategoryDrawer(r.name, r.list)}
                        className="w-full text-left rounded-xl border border-transparent hover:border-pw-border hover:bg-pw-navy/60 px-2.5 py-2 transition-colors">
                        <div className="flex items-center gap-3">
                          <span className="text-[11px] text-slate-200 truncate">{r.name}</span>
                          <span className="ml-auto text-[11px] font-bold text-rose-200 tabular-nums">{r.count}</span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="bevel-track h-[9px] flex-1">
                            <div className="bevel-fill bevel-fill-rose h-full" style={{ width: `${Math.max((r.count / Math.max(maxAiCount, 1)) * 100, 4)}%`, background: 'linear-gradient(180deg,#fda4af 0%,#f43f5e 45%,#9f1239 100%)' }} />
                          </div>
                          <span className="text-[9px] text-slate-500 w-14 text-right">failures</span>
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
      <p className="relative text-[9px] text-slate-600 flex items-center gap-1.5 px-0.5">
        <Info className="w-3 h-3 shrink-0" /> Every figure on this page is bound to stored execution data — SQLite <span className="font-mono text-slate-500">batches · discovered_tests · failure_analyses</span>. No sample or hard-coded values.
      </p>

      {/* ── Drill-down drawer ─────────────────────────────────────────────── */}
      {drawer && (
        <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={drawer.title}>
          <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-[2px] pacc-backdrop-in" onClick={() => setDrawer(null)} />
          <aside className="absolute right-0 top-0 h-full w-full max-w-md bg-pw-panel border-l border-pw-border flex flex-col shadow-2xl pacc-drawer-in">
            <div className="flex items-start justify-between gap-3 p-5 border-b border-pw-border bg-gradient-to-br from-slate-800/60 to-transparent">
              <div className="min-w-0">
                <div className={`flex items-center gap-2 text-[9px] font-bold uppercase tracking-[0.18em] ${DRAWER_TONE[drawer.tone].icon}`}>
                  <FileBarChart2 className="w-3.5 h-3.5" /> Drill-down
                </div>
                <h3 className="mt-1 text-base font-bold text-white truncate" title={drawer.title}>{drawer.title}</h3>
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

            <div className="flex-1 overflow-y-auto p-4">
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

            <div className="p-4 border-t border-pw-border space-y-2">
              <button
                onClick={() => openReport(drawer.reportPath)}
                disabled={!drawer.reportPath}
                title={drawer.reportPath ? 'Open the native Playwright HTML report for the latest batch in scope' : 'No HTML report stored for the latest batch'}
                className="w-full px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <ExternalLink className="w-4 h-4" /> Open Native Playwright HTML Report
              </button>
              <p className="text-[8px] text-slate-600 text-center">Esc or click outside to close · report belongs to the latest batch in the current filter scope</p>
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

/* ── 3D tilt KPI card ───────────────────────────────────────────────────────── */

interface KpiCardProps {
  tone: string;
  label: string;
  icon: React.ReactNode;
  delayMs?: number;
  latestValue: number;
  latestFormat: (v: number) => string;
  latestSuffix?: React.ReactNode;
  allTimeValue: string;
  allTimeCaption: string;
  extra?: React.ReactNode;
}

const KpiCard: React.FC<KpiCardProps> = ({ tone, label, icon, delayMs = 0, latestValue, latestFormat, latestSuffix, allTimeValue, allTimeCaption, extra }) => {
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });
  const onMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ry = ((e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)) * 9;
    const rx = -((e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)) * 7;
    setTilt({ rx, ry });
  };
  const onMouseLeave = () => setTilt({ rx: 0, ry: 0 });

  return (
    <div className="kpi-scene h-36 pacc-animate-in" style={{ animationDelay: `${delayMs}ms` }}>
      <div
        className={`kpi-tilt ${tone}`}
        style={{ transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)` }}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
      >
        <div className="kpi-glass h-full">
          <div className="kpi-face-pad p-3 flex flex-col h-full">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[10px] leading-none text-slate-400 min-w-0" title={label}>
                <span className="shrink-0">{icon}</span>
                <span className="truncate font-semibold">{label}</span>
              </div>
              <span className="text-[7px] font-bold tracking-[0.2em] text-sky-300/90 bg-sky-500/10 border border-sky-500/25 rounded px-1.5 py-0.5 shrink-0">LATEST</span>
            </div>
            <div className="mt-auto flex items-end justify-between gap-2">
              <div className="text-[26px] leading-none font-extrabold text-white tabular-nums tracking-tight">
                {latestFormat(latestValue)}
                {latestSuffix}
              </div>
              {extra}
            </div>
            <div className="mt-1.5 pt-1.5 border-t border-white/5 flex items-center justify-between gap-2 min-w-0">
              <span className="text-[7px] font-bold tracking-[0.2em] shrink-0" style={{ color: 'var(--tone-text)' }}>ALL TIME</span>
              <span className="text-[10px] font-semibold text-slate-300 tabular-nums truncate" title={`All-time: ${allTimeValue} · ${allTimeCaption}`}>
                {allTimeValue} <span className="font-normal text-slate-500">· {allTimeCaption}</span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/** Pass-rate variant with the live radial arc gauge. */
const KpiPassRateCard: React.FC<{ latestRate: number; allTimeRate: number; allTimeCaption: string; delayMs?: number }> = ({
  latestRate,
  allTimeRate,
  allTimeCaption,
  delayMs = 0,
}) => {
  const R = 17;
  const CIRC = 2 * Math.PI * R;
  const offset = CIRC * (1 - Math.min(Math.max(latestRate, 0), 100) / 100);
  const healthy = latestRate >= 90;
  return (
    <KpiCard
      tone="kpi-tone-emerald"
      label="Pass Rate"
      delayMs={delayMs}
      icon={<Activity className="w-4 h-4 text-emerald-400" />}
      latestValue={latestRate}
      latestFormat={(v) => `${Math.round(v)}%`}
      allTimeValue={`${Math.round(allTimeRate)}%`}
      allTimeCaption={allTimeCaption}
      extra={
        <svg viewBox="0 0 48 48" className="w-12 h-12 shrink-0" role="img" aria-label={`Pass rate ring ${Math.round(latestRate)}%`}>
          <g transform="rotate(-90 24 24)">
            <circle cx="24" cy="24" r={R} fill="none" stroke="#1e293b" strokeWidth="5.5" />
            <circle
              cx="24" cy="24" r={R} fill="none"
              stroke={healthy ? 'url(#passRingGrad)' : '#f59e0b'}
              strokeWidth="5.5" strokeLinecap="round"
              strokeDasharray={CIRC}
              strokeDashoffset={offset}
              style={{ transition: 'stroke-dashoffset 0.75s cubic-bezier(0.22, 1, 0.36, 1)' }}
            />
          </g>
          <text x="24" y="25" textAnchor="middle" dominantBaseline="central" fill="#a7f3d0" fontSize={10.5} fontWeight={800} className="tabular-nums">
            {Math.round(latestRate)}
          </text>
        </svg>
      }
    />
  );
};
