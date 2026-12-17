import React, { useCallback, useEffect, useState, useRef } from 'react';
import {
  BrowserType,
  DiscoveredTest,
  ExecutionBatch,
  FailureAnalysisRecord,
  FailureScope,
  FolderNode,
  HealingProposal,
  NavRoute,
  ProjectConfig,
  TerminalLogChunk,
} from '@shared/types';
import { Square, X, AlertTriangle } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { TeamPage } from './pages/TeamPage';
import { fetchCapabilities, DESKTOP_CAPS, type WebCapabilities } from './webMode';
import { LiveTerminalPanel } from './components/LiveTerminalPanel';
import { AiProfileSwitcher } from './components/AiProfileSwitcher';
import { DashboardPage } from './pages/DashboardPage';
import { TestExplorerPage } from './pages/TestExplorerPage';
import { ReportsCenterPage } from './pages/ReportsCenterPage';
import { ExecutionHistoryPage } from './pages/ExecutionHistoryPage';
import { ArtifactsPage } from './pages/ArtifactsPage';

const ProjectConfigPage = React.lazy(() => import('./pages/ProjectConfigPage').then(({ ProjectConfigPage }) => ({ default: ProjectConfigPage })));
const FailureAndHealingPage = React.lazy(() => import('./pages/FailureAndHealingPage').then(({ FailureAndHealingPage }) => ({ default: FailureAndHealingPage })));
const ExecutionCenterPage = React.lazy(() => import('./pages/ExecutionAndReportsPages').then(({ ExecutionCenterPage }) => ({ default: ExecutionCenterPage })));
const FlakyAndPerformancePage = React.lazy(() => import('./pages/IntelligenceAndSchedulerPages').then(({ FlakyAndPerformancePage }) => ({ default: FlakyAndPerformancePage })));
const SchedulerPage = React.lazy(() => import('./pages/IntelligenceAndSchedulerPages').then(({ SchedulerPage }) => ({ default: SchedulerPage })));
const SettingsPage = React.lazy(() => import('./pages/IntelligenceAndSchedulerPages').then(({ SettingsPage }) => ({ default: SettingsPage })));
const FrameworkAuditPage = React.lazy(() => import('./pages/FrameworkAuditPage').then(({ FrameworkAuditPage }) => ({ default: FrameworkAuditPage })));
const FlowImpactBuilderPage = React.lazy(() => import('./pages/FlowImpactBuilderPage').then(({ FlowImpactBuilderPage }) => ({ default: FlowImpactBuilderPage })));
const AgentHubPage = React.lazy(() => import('./pages/AgentHubPage').then(({ AgentHubPage }) => ({ default: AgentHubPage })));

async function safeInvoke<T>(label: string, promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (err: any) {
    console.error(`[ControlCenter] ${label} failed:`, err);
    return fallback;
  }
}

export default function App() {
  const [caps, setCaps] = useState<WebCapabilities>(DESKTOP_CAPS);
  const [route, setRoute] = useState<NavRoute>('dashboard');
  const [projects, setProjects] = useState<ProjectConfig[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectConfig | null>(null);
  const [testTree, setTestTree] = useState<FolderNode[]>([]);
  const [allTests, setAllTests] = useState<DiscoveredTest[]>([]);
  const [batches, setBatches] = useState<ExecutionBatch[]>([]);
  const [failures, setFailures] = useState<FailureAnalysisRecord[]>([]);
  /** Latest-execution scope — Failure Intelligence is strictly bound to this batch. */
  const [failureScope, setFailureScope] = useState<FailureScope | null>(null);
  const [proposals, setProposals] = useState<HealingProposal[]>([]);
  const [logs, setLogs] = useState<TerminalLogChunk[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [executionVersion, setExecutionVersion] = useState(0);
  const [runWarning, setRunWarning] = useState<string | null>(null);
  const [activeExecutionId, setActiveExecutionId] = useState<string | null>(null);
  /** Bumped when this client hydrates into a live run — forces the terminal dock to expand. */
  const [terminalAutoExpandKey, setTerminalAutoExpandKey] = useState(0);

  useEffect(() => {
    fetchCapabilities().then(setCaps).catch(() => undefined);
  }, []);

  const handleSignOut = useCallback(async () => {
    try {
      await fetch('/api/logout', { method: 'POST', headers: { 'x-pacc-web': '1' }, credentials: 'same-origin' });
    } catch {
      // still redirect — the cookie may already be gone
    }
    window.location.assign('/login');
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const list: ProjectConfig[] = await window.pwControlCenter.listProjects();
      setProjects(list);
      setActiveProject((current) => {
        if (current && list.some((p: ProjectConfig) => p.id === current.id)) {
          return current;
        }
        if (list.length > 0) return list[0];
        setRoute('projects');
        return null;
      });
    } catch (err) {
      console.error('[ControlCenter] Failed to load projects:', err);
    }
  }, []);

  const loadProjectData = useCallback(async (projectId: string) => {
    // Load each feed independently so one failing module never blocks the rest
    // (Dashboard, Test Explorer, Reports & History all share this refresh path).
    const [tree, tests, batchList, scope, proposalList] = await Promise.all([
      safeInvoke('getTestTree', window.pwControlCenter.getTestTree(projectId), [] as FolderNode[]),
      safeInvoke('listTests', window.pwControlCenter.listTests(projectId), [] as DiscoveredTest[]),
      safeInvoke('listExecutionBatches', window.pwControlCenter.listExecutionBatches(projectId), [] as ExecutionBatch[]),
      // Older/shared clients without the latest-execution scope fall back to the flat list.
      typeof (window.pwControlCenter as any).getFailureScope === 'function'
        ? safeInvoke<FailureScope | null>('getFailureScope', window.pwControlCenter.getFailureScope(projectId), null)
        : Promise.resolve(null),
      safeInvoke('listProposals', window.pwControlCenter.listProposals(projectId), [] as HealingProposal[]),
    ]);
    setTestTree(tree);
    setAllTests(tests);
    setBatches(batchList);
    // The backend resolves the newest batch and returns ONLY its failures — never older runs.
    setFailureScope(scope);
    if (scope) {
      setFailures(scope.failures);
    } else {
      const legacy = await safeInvoke(
        'listFailures',
        window.pwControlCenter.listFailures(projectId),
        [] as FailureAnalysisRecord[]
      );
      setFailures(legacy);
    }
    setProposals(proposalList);
  }, []);

  // Called by ProjectConfigPage after a successful re-scan: swap in the fresh project
  // metadata (lastScannedAt, browsers, scripts...) and force a full data refresh so the
  // Dashboard, Test Explorer and Reports all reflect the re-discovered suite.
  const handleRescanComplete = useCallback(async (projectId: string) => {
    try {
      const list: ProjectConfig[] = await window.pwControlCenter.listProjects();
      setProjects(list);
      const fresh = list.find((p: ProjectConfig) => p.id === projectId);
      if (fresh) {
        // New object reference even for the same id -> effect below reloads tree/tests/batches/failures.
        setActiveProject(fresh);
      } else {
        await loadProjectData(projectId);
      }
    } catch (err) {
      console.error('[ControlCenter] Failed to refresh projects after re-scan:', err);
      await loadProjectData(projectId);
    }
  }, [loadProjectData]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    if (!activeProject) return;
    loadProjectData(activeProject.id);
    window.pwControlCenter.startWatchingTests(activeProject.id);

    const unsubChanged = window.pwControlCenter.onTestsChanged((pid) => {
      if (pid === activeProject.id) loadProjectData(pid);
    });
    return () => {
      unsubChanged();
    };
  }, [activeProject, loadProjectData]);

  // Refs keep the one-time event subscription free of stale closures and of
  // unsubscribe/resubscribe churn (which could drop lines arriving right after exec:started-event).
  const loadProjectDataRef = useRef(loadProjectData);
  useEffect(() => {
    loadProjectDataRef.current = loadProjectData;
  }, [loadProjectData]);
  const activeProjectRef = useRef(activeProject);
  useEffect(() => {
    activeProjectRef.current = activeProject;
  }, [activeProject]);

  // Mid-run join (link opened during an execution) or SSE reconnect after a tunnel blip:
  // mirror the server's authoritative state — flip EXECUTING, restore the full scrollback
  // captured server-side, and open the terminal dock so the run is visible immediately.
  const applyActiveStatus = useCallback((status: any) => {
    const running = Boolean(status?.isRunning);
    setIsRunning(running);
    setActiveExecutionId(running ? status?.activeExecutionId ?? null : null);
    if (running) {
      setRunWarning(null);
      if (Array.isArray(status?.logs)) setLogs(status.logs);
      setTerminalAutoExpandKey((k) => k + 1);
    }
  }, []);

  useEffect(() => {
    const unsubLog = window.pwControlCenter.onTerminalLog((chunk) => {
      // Functional update — safe even when chunks arrive in a burst right after exec:started-event.
      setLogs((prev) => [...prev.slice(-2000), chunk]);
    });
    const unsubDone = window.pwControlCenter.onExecutionCompleted(async (completedBatch: ExecutionBatch | undefined) => {
      setIsRunning(false);
      setRunWarning(null);
      setActiveExecutionId(null);
      // Failure analysis now happens server-side BEFORE the completion event is broadcast
      // (ExecutionEngineService auto-analyzes when failed > 0), so failure_analyses is
      // already persisted — this reload picks it up along with batches/tests.
      void completedBatch;
      const currentProject = activeProjectRef.current;
      if (currentProject) {
        await loadProjectDataRef.current(currentProject.id);
      }
      // Bump a version counter so analytics modules (Flaky / Cross-Browser / Performance /
      // Scheduler) re-fetch their telemetry instead of showing stale, mount-time data.
      setExecutionVersion((v) => v + 1);
    });
    const unsubStarted = window.pwControlCenter.onExecutionStarted((startedBatch: any) => {
      setIsRunning(true);
      setRunWarning(null);
      setActiveExecutionId(startedBatch?.id ?? null);
      // Teammates watching from another tab/machine should see the dock light up immediately.
      setTerminalAutoExpandKey((k) => k + 1);
      // Optimistically show the new batch so every connected session sees EXECUTING at once.
      if (startedBatch?.id) {
        setBatches((prev) => [startedBatch, ...prev.filter((b: ExecutionBatch) => b.id !== startedBatch.id)]);
      }
    });
    // Teammate opened the link mid-run: sync global lock state + scrollback from the backend.
    window.pwControlCenter.getActiveExecutionStatus().then(applyActiveStatus).catch(() => undefined);
    // Browser bridge only: re-fires after every EventSource (re)connect (tunnel blip recovery).
    const unsubscribeStatusSync = (window.pwControlCenter as any).onActiveStatusSync?.(applyActiveStatus);
    return () => {
      unsubLog();
      unsubDone();
      unsubStarted();
      unsubscribeStatusSync?.();
    };
    // Registered once per mount — callbacks read refs, never stale state.
  }, [applyActiveStatus]);

  const handleStartExecution = async (opts: any) => {
    if (!activeProject) return;
    // Strict single-execution lock — fast client-side guard (the backend enforces it atomically too).
    if (isRunning) {
      setRunWarning(
        'Execution is already in progress. Only one execution is allowed at a time—please wait for the current run to complete.'
      );
      return;
    }
    // Flip the UI to EXECUTING synchronously so Run buttons disable immediately; the
    // backend's atomic lock is the source of truth and exec:started-event confirms.
    setIsRunning(true);
    setRunWarning(null);
    // A new execution starts with a clean terminal — the previous run's output
    // must not bleed into this one (the error path still appends its own message).
    setLogs([]);
    try {
      const started = await window.pwControlCenter.startExecution({
        projectId: activeProject.id,
        ...opts,
      });
      // Optimistically show the freshly created (running) batch so Reports & Dashboard
      // reflect the new run immediately; the completion event re-syncs with real totals.
      if (started && started.id) {
        setBatches((prev) => [started, ...prev.filter((b) => b.id !== started.id)]);
      }
    } catch (err: any) {
      setIsRunning(false);
      const message = err?.message || String(err);
      if (/already in progress|execution already/i.test(message)) {
        setRunWarning(
          'Execution is already in progress. Only one execution is allowed at a time—please wait for the current run to complete.'
        );
        // Re-sync from the authoritative backend (a teammate probably started first) — pulls
        // the full log buffer too so the terminal fills in instantly.
        window.pwControlCenter.getActiveExecutionStatus().then(applyActiveStatus).catch(() => undefined);
      }
      setLogs((prev) => [
        ...prev,
        {
          executionId: 'ERR',
          stream: 'stderr',
          text: `[Execution Error] ${message}\n`,
          timestamp: new Date().toISOString(),
        },
      ]);
    }
  };

  return (
    <div className="flex h-screen w-screen bg-pw-navy text-slate-100 overflow-hidden">
      <Sidebar
        activeRoute={route}
        onSelectRoute={setRoute}
        failureCount={failures.length}
        proposalCount={proposals.filter((p) => p.status === 'pending').length}
        reportCount={batches.length}
        webMode={caps.webMode}
        isAdmin={caps.role === 'admin'}
        username={caps.username}
        onSignOut={handleSignOut}
      />

      <div className="flex h-screen flex-1 flex-col min-w-0 overflow-hidden">
        <header className="min-h-14 px-4 sm:px-5 py-2 bg-pw-slate/90 border-b border-pw-border flex flex-wrap gap-y-2 items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-wrap">
            <span className="text-xs text-slate-400 hidden sm:inline">Active Framework:</span>
            <select
              value={activeProject?.id || ''}
              onChange={(e) => {
                const found = projects.find((p) => p.id === e.target.value) || null;
                setActiveProject(found);
              }}
              className="bg-pw-navy border border-pw-border rounded-lg px-3 py-1.5 text-xs font-semibold text-white min-w-0 w-44 sm:w-auto sm:min-w-[240px] max-w-[60vw] truncate"
            >
              {projects.length === 0 && <option value="">No project imported</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.playwrightVersion})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 text-xs flex-wrap">
            <span className="px-2.5 py-1 rounded bg-slate-800 text-slate-300 font-mono whitespace-nowrap">
              Tests: {allTests.length}
            </span>
            <span className="px-2.5 py-1 rounded bg-slate-800 text-sky-300 font-mono whitespace-nowrap">
              Reports: {batches.length}
            </span>
            <AiProfileSwitcher compact />
            <span
              className={`px-2.5 py-1 rounded font-semibold ${
                isRunning ? 'bg-emerald-500/20 text-emerald-300 animate-pulse' : 'bg-slate-800 text-slate-400'
              }`}
            >
              {isRunning ? 'EXECUTING' : 'IDLE'}
            </span>
            {isRunning && (
              <button
                onClick={async () => {
                  if (!window.confirm('Stop the running batch? Tests that already finished will be kept.')) return;
                  try {
                    await window.pwControlCenter.stopExecution();
                  } catch (err: any) {
                    console.error('[ControlCenter] Stop failed:', err);
                  }
                }}
                title="Stop the running batch (SIGTERM — partial results are kept)"
                className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold flex items-center gap-1.5"
              >
                <Square className="w-3.5 h-3.5 fill-current" /> Stop
              </button>
            )}
          </div>
        </header>

        {runWarning && (
          <div
            role="alert"
            aria-live="assertive"
            className="shrink-0 px-4 sm:px-5 py-2 bg-amber-500/15 border-b border-amber-500/40 text-amber-200 text-[11px] sm:text-xs font-semibold flex items-center gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            <span className="min-w-0">{runWarning}</span>
            <button
              onClick={() => setRunWarning(null)}
              title="Dismiss"
              className="ml-auto p-1 rounded hover:bg-amber-500/20 text-amber-300"
              aria-label="Dismiss warning"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <main className="flex-1 min-h-0 overflow-y-auto">
          <React.Suspense fallback={<div className="flex min-h-[50vh] items-center justify-center p-6 text-xs text-slate-400" role="status" aria-live="polite">Loading page…</div>}>
          {route === 'dashboard' && (
            <DashboardPage
              project={activeProject}
              tests={allTests}
              batches={batches}
              failures={failures}
              onRefresh={async () => {
                if (activeProject) await loadProjectData(activeProject.id);
              }}
              isRunning={isRunning}
              onQuickRun={(workers: number, browsers: BrowserType[]) =>
                handleStartExecution({
                  mode: 'full',
                  browsers,
                  headed: false,
                  workers,
                  description: 'Full Regression Suite',
                })
              }
            />
          )}

          {route === 'projects' && (
            <ProjectConfigPage
              projects={projects}
              activeProject={activeProject}
              onSelectProject={setActiveProject}
              onRefreshProjects={loadProjects}
              onRescanComplete={handleRescanComplete}
            />
          )}

          {route === 'explorer' && (
            <TestExplorerPage
              project={activeProject}
              tree={testTree}
              allTests={allTests}
              onRefreshData={async () => {
                if (activeProject) await loadProjectData(activeProject.id);
              }}
              onExecute={handleStartExecution}
              isRunning={isRunning}
            />
          )}

          {route === 'execution' && (
            <ExecutionCenterPage
              project={activeProject}
              batches={batches}
              onStartExecution={handleStartExecution}
              isRunning={isRunning}
              onStopExecution={() => window.pwControlCenter.stopExecution()}
            />
          )}

          {route === 'terminal' && (
            <LiveTerminalPanel
              logs={logs}
              isRunning={isRunning}
              activeExecutionId={activeExecutionId}
              autoExpandKey={terminalAutoExpandKey}
              onClear={() => setLogs([])}
              onStopExecution={() => window.pwControlCenter.stopExecution()}
              fullPage
            />
          )}

          {(route === 'failures' || route === 'healing') && (
            <FailureAndHealingPage
              mode={route}
              failures={failures}
              proposals={proposals}
              latestBatchId={failureScope?.latestBatch?.id ?? batches[0]?.id}
              latestBatch={failureScope?.latestBatch ?? null}
              onRefresh={async () => {
                if (activeProject) await loadProjectData(activeProject.id);
              }}
              onNavigate={setRoute}
              onRunHeadedSpec={(specPath) =>
                handleStartExecution({
                  mode: 'spec',
                  targetPaths: [specPath],
                  headed: true,
                  workers: 1,
                  retries: 0,
                  browsers: ['chromium'],
                  description: 'Headed Verification Run',
                })
              }
            />
          )}

          {(route === 'flaky' || route === 'cross-browser') && (
            <FlakyAndPerformancePage mode={route} project={activeProject} refreshKey={executionVersion} />
          )}

          {route === 'code-audit' && (
            <FrameworkAuditPage project={activeProject} refreshKey={executionVersion} />
          )}

          {route === 'flow-builder' && (
            <FlowImpactBuilderPage
              project={activeProject}
              isRunning={isRunning}
              onRunImpacted={(specPaths: string[]) =>
                handleStartExecution({
                  mode: 'spec',
                  targetPaths: specPaths,
                  browsers: ['chromium'],
                  headed: false,
                  workers: 4,
                  description: `Impacted tests (${specPaths.length} spec${specPaths.length === 1 ? '' : 's'})`,
                })
              }
              onRefreshData={async () => {
                if (activeProject) await loadProjectData(activeProject.id);
              }}
            />
          )}

          {route === 'agent-hub' && (
            <AgentHubPage
              project={activeProject}
              isRunning={isRunning}
              onOpenSettings={() => setRoute('settings')}
              onRefreshData={async () => {
                if (activeProject) await loadProjectData(activeProject.id);
              }}
            />
          )}

          {route === 'scheduler' && <SchedulerPage project={activeProject} refreshKey={executionVersion} />}

          {route === 'reports' && (
            <ReportsCenterPage
              batches={batches}
              isRunning={isRunning}
              onRefresh={async () => {
                if (activeProject) await loadProjectData(activeProject.id);
              }}
              onRunSuite={(workers: number, browsers: BrowserType[]) =>
                handleStartExecution({
                  mode: 'full',
                  browsers,
                  headed: false,
                  workers,
                  description: 'Full Regression Suite',
                })
              }
            />
          )}

          {route === 'history' && (
            <ExecutionHistoryPage
              batches={batches}
              isRunning={isRunning}
              projectId={activeProject?.id}
              onRefresh={async () => {
                if (activeProject) await loadProjectData(activeProject.id);
              }}
              onRerunFailed={(batchId) =>
                handleStartExecution({
                  mode: 'failed',
                  parentExecutionId: batchId,
                  browsers: ['chromium'],
                  headed: false,
                  workers: 4,
                  description: `Rerun Failed from ${batchId}`,
                })
              }
            />
          )}

          {route === 'artifacts' && <ArtifactsPage project={activeProject} refreshKey={executionVersion} />}

          {route === 'settings' && <SettingsPage />}
          {route === 'team' && <TeamPage />}
          </React.Suspense>
        </main>

        {route !== 'terminal' && (
          <div data-testid="live-terminal-dock-wrapper" className="shrink-0 w-full border-t border-slate-800 bg-slate-950 z-20">
            <LiveTerminalPanel
              logs={logs}
              isRunning={isRunning}
              activeExecutionId={activeExecutionId}
              autoExpandKey={terminalAutoExpandKey}
              onClear={() => setLogs([])}
              onStopExecution={() => window.pwControlCenter.stopExecution()}
            />
          </div>
        )}
      </div>
    </div>
  );
}
