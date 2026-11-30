import React, { useCallback, useEffect, useState } from 'react';
import {
  BrowserType,
  DiscoveredTest,
  ExecutionBatch,
  FailureAnalysisRecord,
  FolderNode,
  HealingProposal,
  NavRoute,
  ProjectConfig,
  TerminalLogChunk,
  PublicShareStatus,
} from '@shared/types';
import { Square, Share2, Copy, Check, Unlink, Loader2, X, AlertTriangle } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { TeamPage } from './pages/TeamPage';
import { fetchCapabilities, DESKTOP_CAPS, type WebCapabilities } from './webMode';
import { LiveTerminalPanel } from './components/LiveTerminalPanel';
import { DashboardPage } from './pages/DashboardPage';
import { ProjectConfigPage } from './pages/ProjectConfigPage';
import { TestExplorerPage } from './pages/TestExplorerPage';
import { FailureAndHealingPage } from './pages/FailureAndHealingPage';
import { ExecutionCenterPage } from './pages/ExecutionAndReportsPages';
import { ReportsCenterPage } from './pages/ReportsCenterPage';
import { ExecutionHistoryPage } from './pages/ExecutionHistoryPage';
import { ArtifactsPage } from './pages/ArtifactsPage';
import { FlakyAndPerformancePage, SchedulerPage, SettingsPage } from './pages/IntelligenceAndSchedulerPages';
import { FrameworkAuditPage } from './pages/FrameworkAuditPage';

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
  const [proposals, setProposals] = useState<HealingProposal[]>([]);
  const [logs, setLogs] = useState<TerminalLogChunk[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [executionVersion, setExecutionVersion] = useState(0);
  const [shareStatus, setShareStatus] = useState<PublicShareStatus | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [runWarning, setRunWarning] = useState<string | null>(null);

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
    const [tree, tests, batchList, failureList, proposalList] = await Promise.all([
      safeInvoke('getTestTree', window.pwControlCenter.getTestTree(projectId), [] as FolderNode[]),
      safeInvoke('listTests', window.pwControlCenter.listTests(projectId), [] as DiscoveredTest[]),
      safeInvoke('listExecutionBatches', window.pwControlCenter.listExecutionBatches(projectId), [] as ExecutionBatch[]),
      safeInvoke('listFailures', window.pwControlCenter.listFailures(projectId), [] as FailureAnalysisRecord[]),
      safeInvoke('listProposals', window.pwControlCenter.listProposals(projectId), [] as HealingProposal[]),
    ]);
    setTestTree(tree);
    setAllTests(tests);
    setBatches(batchList);
    setFailures(failureList);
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

  // Read current share status once on mount so an already-running tunnel is visible.
  useEffect(() => {
    window.pwControlCenter.getShareStatus().then(setShareStatus).catch(() => undefined);
  }, []);

  const handleStartShare = useCallback(async () => {
    setShareBusy(true);
    setShareError(null);
    try {
      const status = await window.pwControlCenter.startPublicShare();
      setShareStatus(status);
      if (status?.error) setShareError(status.error);
    } catch (err: any) {
      setShareError(err?.message || String(err));
    } finally {
      setShareBusy(false);
    }
  }, []);

  const handleStopShare = useCallback(async () => {
    setShareBusy(true);
    setShareError(null);
    try {
      setShareStatus(await window.pwControlCenter.stopPublicShare());
    } catch (err: any) {
      setShareError(err?.message || String(err));
    } finally {
      setShareBusy(false);
    }
  }, []);

  const handleCopyShareLink = useCallback(async () => {
    const url = shareStatus?.publicUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Fallback for non-secure contexts (e.g. plain http on a LAN).
      const textarea = document.createElement('textarea');
      textarea.value = url;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
      } catch {
        /* clipboard unavailable — the badge text can still be selected */
      }
      document.body.removeChild(textarea);
    }
    setShareCopied(true);
    window.setTimeout(() => setShareCopied(false), 2000);
  }, [shareStatus?.publicUrl]);

  useEffect(() => {
    const unsubLog = window.pwControlCenter.onTerminalLog((chunk) => {
      setLogs((prev) => [...prev.slice(-2000), chunk]);
    });
    const unsubDone = window.pwControlCenter.onExecutionCompleted(async (completedBatch: ExecutionBatch | undefined) => {
      setIsRunning(false);
      setRunWarning(null);
      // Failure analysis now happens server-side BEFORE the completion event is broadcast
      // (ExecutionEngineService auto-analyzes when failed > 0), so failure_analyses is
      // already persisted — this reload picks it up along with batches/tests.
      void completedBatch;
      if (activeProject) {
        await loadProjectData(activeProject.id);
      }
      // Bump a version counter so analytics modules (Flaky / Cross-Browser / Performance /
      // Scheduler) re-fetch their telemetry instead of showing stale, mount-time data.
      setExecutionVersion((v) => v + 1);
    });
    const unsubStarted = window.pwControlCenter.onExecutionStarted((startedBatch: any) => {
      setIsRunning(true);
      setRunWarning(null);
      // Optimistically show the new batch so every connected session sees EXECUTING at once.
      if (startedBatch?.id) {
        setBatches((prev) => [startedBatch, ...prev.filter((b: ExecutionBatch) => b.id !== startedBatch.id)]);
      }
    });
    // Teammate opened the link mid-run: sync global lock state from the backend on load.
    window.pwControlCenter
      .getActiveExecutionStatus()
      .then((status) => setIsRunning(Boolean(status?.isRunning)))
      .catch(() => undefined);
    return () => {
      unsubLog();
      unsubDone();
      unsubStarted();
    };
  }, [activeProject, loadProjectData]);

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
        // Re-sync from the authoritative backend (a teammate probably started first).
        window.pwControlCenter
          .getActiveExecutionStatus()
          .then((status) => setIsRunning(Boolean(status?.isRunning)))
          .catch(() => undefined);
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

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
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
            {!caps.webMode &&
              (shareStatus?.active && shareStatus.publicUrl ? (
                <div
                  className="flex items-center gap-1.5 pl-1.5 pr-1 py-0.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10"
                  title={`This desktop instance is shared at ${shareStatus.publicUrl}`}
                >
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                  <code className="hidden md:inline font-mono text-[11px] text-emerald-300 max-w-[220px] truncate">
                    {shareStatus.publicUrl.replace(/^https?:\/\//, '')}
                  </code>
                  <button
                    onClick={handleCopyShareLink}
                    title="Copy the public link to your clipboard"
                    className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    {shareCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {shareCopied ? 'Copied!' : 'Copy Link'}
                  </button>
                  <button
                    onClick={handleStopShare}
                    disabled={shareBusy}
                    title="Stop sharing — the public link will stop working immediately"
                    className="px-2 py-1 rounded bg-rose-600/80 hover:bg-rose-500 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <Unlink className="w-3 h-3" /> Stop Sharing
                  </button>
                </div>
              ) : (
                <button
                  onClick={handleStartShare}
                  disabled={shareBusy}
                  title="Expose this app at a public HTTPS link (Cloudflare Quick Tunnel) — teammates anywhere can open it, no VPN or router settings needed"
                  className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-60 disabled:cursor-wait text-white font-semibold inline-flex items-center gap-1.5"
                >
                  {shareBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Share2 className="w-3.5 h-3.5" />}
                  {shareBusy ? 'Starting…' : 'Share Public URL'}
                </button>
              ))}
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
        {shareError && (
          <div
            role="alert"
            className="shrink-0 px-4 sm:px-5 py-2 bg-rose-500/15 border-b border-rose-500/40 text-rose-200 text-[11px] sm:text-xs font-medium flex items-center gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
            <span className="min-w-0 break-words">{shareError}</span>
            <button
              onClick={() => setShareError(null)}
              title="Dismiss"
              className="ml-auto p-1 rounded hover:bg-rose-500/20 text-rose-300"
              aria-label="Dismiss share error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <main className="flex-1 overflow-y-auto">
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
              onClear={() => setLogs([])}
              onStopExecution={() => window.pwControlCenter.stopExecution()}
              fullPage
            />
          )}

          {(route === 'failures' || route === 'healing' || route === 'code-fix') && (
            <FailureAndHealingPage
              mode={route}
              failures={failures}
              proposals={proposals}
              latestBatchId={batches[0]?.id}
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
        </main>

        {route !== 'terminal' && (
          <LiveTerminalPanel
            logs={logs}
            isRunning={isRunning}
            onClear={() => setLogs([])}
            onStopExecution={() => window.pwControlCenter.stopExecution()}
          />
        )}
      </div>
    </div>
  );
}
