import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

if (!window.pwControlCenter) {
  // Browser (desktop bridge on :17890, hosted web mode, or a public tunnel in front of
  // either): route every RPC/SSE call to the exact origin the SPA was served from —
  // works from home, mobile or another office without touching the network config.
  // Electron (file://) falls back to the loopback bridge.
  const BRIDGE_URL = window.location.protocol.startsWith('http') ? window.location.origin : 'http://127.0.0.1:17890';
  // Tell the UI it is running in a real browser. The protocol alone cannot be trusted: the
  // Electron window loads http://localhost:5173 in dev, but its shell is still the preload IPC
  // bridge (archived reports belong to the OS default browser there, not to a URL).
  window.__PACC_BROWSER_SHELL__ = true;
  const rpc = async (method: string, ...args: any[]) => {
    const resp = await fetch(`${BRIDGE_URL}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-pacc-web': '1' },
      body: JSON.stringify({ method, args }),
    });
    if (resp.status === 401) {
      window.location.assign('/login');
      throw new Error('Authentication required');
    }
    const data = await resp.json();
    if (!data.ok) throw new Error(data.error || 'Bridge RPC failed');
    return data.result;
  };
  // Hosted mode answers these methods with a same-origin URL instead of a native action — open it.
  const openIfUrl = (result: any) => {
    if (typeof result === 'string' && result.startsWith('/')) {
      window.open(result, '_blank', 'noopener');
    }
    return result;
  };

  const listeners = new Map<string, Set<(payload: any) => void>>();

  // ── Shared delivery pipeline ────────────────────────────────────────────────
  // A single cursor (logCursor) + a content-key watermark (lastSeenLogKey) are shared
  // by BOTH transport paths (SSE push and the 1s polling fallback) so a line is never
  // delivered twice and never lost — regardless of tunnel/proxy buffering quirks.
  let logCursor = 0;
  let lastSeenLogKey = '';
  /** The run id the bridge has observed — the single source of truth for run transitions. */
  let lastRunId: string | null = null;
  let baselined = false;
  /** Mirrors publish()-observed run state for the poll gate (getter, not a stale copy). */
  const wasRunningRef = {
    get current() {
      return lastRunId !== null;
    },
  };

  const entryKey = (e: any) => `${e?.executionId ?? ''}|${e?.timestamp ?? ''}|${e?.stream ?? ''}|${e?.text ?? ''}`;
  const lastKeyOf = (logs: any[]) => (logs.length ? entryKey(logs[logs.length - 1]) : '');

  const publish = (channel: string, payload: any) => {
    // Keep the replay cursor/lock-state in lock-step with every delivered event.
    if (channel === 'exec:log-event') {
      logCursor += 1;
      lastSeenLogKey = entryKey(payload);
    } else if (channel === 'exec:started-event') {
      lastRunId = payload?.id ?? payload?.executionId ?? null;
      logCursor = 0; // server buffer was cleared for the new run — everything in it is new
      lastSeenLogKey = '';
    } else if (channel === 'exec:completed-event') {
      lastRunId = null;
    }
    listeners.get(channel)?.forEach((fn) => {
      try {
        fn(payload);
      } catch (handlerErr) {
        console.error(`[ControlCenter] Listener for ${channel} threw:`, handlerErr);
      }
    });
  };

  // Browsers joining mid-run must not miss lines emitted during a reconnect blip —
  // on (re)open we re-fetch the authoritative status/log buffer and notify listeners.
  const statusSyncListeners = new Set<(status: any) => void>();
  const syncActiveStatus = () => {
    rpc('getActiveExecutionStatus')
      .then((status: any) => statusSyncListeners.forEach((cb) => cb(status)))
      .catch(() => undefined);
  };

  // Single eager EventSource per tab, created at module load — not lazily per subscriber.
  // Server frames are data-only: `data: {"channel":"exec:log-event","payload":{...}}`.
  const evtSource =
    typeof EventSource !== 'undefined' ? new EventSource(`${BRIDGE_URL}/api/events`, { withCredentials: false }) : null;
  evtSource?.addEventListener('message', (e: MessageEvent) => {
    let parsed: any = null;
    try {
      parsed = JSON.parse(e.data);
    } catch (err) {
      console.error('[ControlCenter] Malformed /api/events frame — dropping it:', err);
      return;
    }
    const channel = parsed?.channel;
    const payload = parsed?.payload;
    if (typeof channel === 'string') {
      publish(channel, payload);
    }
  });
  evtSource?.addEventListener('open', () => {
    console.debug('[ControlCenter] /api/events connected — live event stream open.');
    // (Re)connected — re-sync the lock state + full log buffer so nothing is missed.
    syncActiveStatus();
  });
  evtSource?.addEventListener('error', () => {
    // EventSource auto-reconnects natively; 'open' above re-syncs once it lands.
    console.debug('[ControlCenter] /api/events interrupted — EventSource is reconnecting automatically…');
  });

  // ── 1-second incremental polling fallback ───────────────────────────────────
  // Cloudflare Quick Tunnels / corporate proxies / HTTP/2 sometimes hold text/event-stream
  // chunks back, so SSE can silently stop delivering while fetch() keeps working. Every
  // second we ask the server for the current buffer and emit ONLY lines we have not
  // published yet, plus any started/completed transition SSE missed.
  const pollOnce = async () => {
    let status: any = null;
    try {
      status = await rpc('getActiveExecutionStatus');
    } catch {
      return; // transient network/tunnel failure — try again next second
    }
    const logs = Array.isArray(status?.logs) ? status.logs : [];

    if (!baselined) {
      // First poll only establishes the watermark — the app hydrates historical lines itself.
      baselined = true;
      logCursor = Math.max(logCursor, logs.length);
      lastSeenLogKey = lastKeyOf(logs);
      lastRunId = status?.isRunning ? status?.activeExecutionId ?? null : null;
      return;
    }

    // Run transitions — catches idle→run, run→idle and even run→run (back-to-back executions
    // that began between two polls). SSE-delivered events keep lastRunId in lock-step, so
    // this only fires for transitions SSE actually dropped.
    const currentRunId = status?.isRunning ? status?.activeExecutionId ?? null : null;
    if (currentRunId !== lastRunId) {
      if (currentRunId !== null) {
        publish('exec:started-event', {
          id: currentRunId,
          executionId: currentRunId,
          description: status?.description ?? null,
          startedAt: status?.startedAt ?? null,
        });
      } else {
        publish('exec:completed-event', { id: lastRunId, executionId: lastRunId });
      }
      lastRunId = currentRunId;
    }

    // Emit only lines the SSE path has not delivered yet.
    if (logs.length > logCursor) {
      for (const entry of logs.slice(logCursor)) publish('exec:log-event', entry);
      logCursor = logs.length;
      lastSeenLogKey = lastKeyOf(logs);
      return;
    }

    // 2,000-line cap: the server may have spliced old lines off the buffer, shifting our
    // watermark. Re-locate lastSeenLogKey and emit whatever tail follows it (usually 1 lookup).
    if (lastSeenLogKey && logs.length > 0) {
      let idx = -1;
      for (let i = logs.length - 1; i >= 0; i--) {
        if (entryKey(logs[i]) === lastSeenLogKey) {
          idx = i;
          break;
        }
      }
      if (idx >= 0 && idx < logs.length - 1) {
        for (const entry of logs.slice(idx + 1)) publish('exec:log-event', entry);
        logCursor = logs.length;
        lastSeenLogKey = lastKeyOf(logs);
      }
    }
  };
  // The poll doubles as the started/completed safety net — but only spend requests when
  // someone is actually listening (or a run is in flight). App.tsx registers onExecutionLog /
  // onExecutionStarted / onExecutionCompleted on mount, so an open dashboard is always covered;
  // tabs with no subscribers and no run under way stay silent.
  const shouldPoll = () =>
    wasRunningRef.current ||
    (listeners.get('exec:log-event')?.size ?? 0) > 0 ||
    (listeners.get('exec:started-event')?.size ?? 0) > 0 ||
    (listeners.get('exec:completed-event')?.size ?? 0) > 0 ||
    statusSyncListeners.size > 0;
  const pollTimer = setInterval(() => {
    if (shouldPoll()) void pollOnce();
  }, 1000);
  void pollTimer;

  const subscribe = (event: string, cb: (payload: any) => void) => {
    const set = listeners.get(event) || new Set();
    set.add(cb);
    listeners.set(event, set);
    return () => {
      set.delete(cb);
    };
  };

  window.pwControlCenter = {
    browseDirectory: () => rpc('browseDirectory'),
    importProjectFromGit: (req: any) => rpc('importProjectFromGit', req),
    hasGitToken: () => rpc('hasGitToken'),
    importProject: (p: string) => rpc('importProject', p),
    listProjects: () => rpc('listProjects'),
    deleteProject: (id: string) => rpc('deleteProject', id),
    rescanProject: (id: string) => rpc('rescanProject', id),
    getTestTree: (id: string) => rpc('getTestTree', id),
    listTests: (id: string) => rpc('listTests', id),
    startWatchingTests: async () => true,
    onTestsChanged: (cb: any) => subscribe('tests:changed-event', cb),
    startExecution: (opts: any) => rpc('startExecution', opts),
    stopExecution: () => rpc('stopExecution'),
    getActiveExecutionStatus: () => rpc('getActiveExecutionStatus'),
    startPublicShare: () => rpc('startPublicShare'),
    stopPublicShare: () => rpc('stopPublicShare'),
    getShareStatus: () => rpc('getShareStatus'),
    onTerminalLog: (cb: any) => subscribe('exec:log-event', cb),
    onExecutionCompleted: (cb: any) => subscribe('exec:completed-event', cb),
    onExecutionStarted: (cb: any) => subscribe('exec:started-event', cb),
    /** Browser-only: fired after every SSE (re)connect with the fresh getActiveExecutionStatus() payload. */
    onActiveStatusSync: (cb: any) => {
      statusSyncListeners.add(cb);
      return () => statusSyncListeners.delete(cb);
    },
    listExecutionBatches: (id: string) => rpc('listExecutionBatches', id),
    getExecutionResults: (id: string) => rpc('getExecutionResults', id),
    compareBatches: (a: string, b: string) => rpc('compareBatches', a, b),
    deleteBatch: (id: string) => rpc('deleteBatch', id),
    openReportInBrowser: async (p: string) => openIfUrl(await rpc('openReportInBrowser', p)),
    startReportHosting: (p: string) => rpc('startReportHosting', p),
    revealReportInFolder: (p: string) => rpc('revealReportInFolder', p),
    listArtifacts: (id: string) => rpc('listArtifacts', id),
    previewArtifact: (id: string, rel: string) => rpc('previewArtifact', id, rel),
    openArtifact: async (id: string, rel: string) => openIfUrl(await rpc('openArtifact', id, rel)),
    revealArtifact: (id: string, rel: string) => rpc('revealArtifact', id, rel),
    analyzeBatchFailures: (id: string) => rpc('analyzeBatchFailures', id),
    listFailures: (id: string) => rpc('listFailures', id),
    reclassifyFailure: (id: string, c: any, cls: any) => rpc('reclassifyFailure', id, c, cls),
    generateHealingProposal: (id: string) => rpc('generateHealingProposal', id),
    validateProposal: (id: string, code?: string) => rpc('validateProposal', id, code),
    runProposalHeaded: (id: string, code?: string) => rpc('runProposalHeaded', id, code),
    approveAndApplyProposal: (id: string, code?: string) => rpc('approveAndApplyProposal', id, code),
    onHealingProgress: (cb: any) => subscribe('healing:progress-event', cb),
    rejectProposal: (id: string) => rpc('rejectProposal', id),
    rollbackProposal: (id: string) => rpc('rollbackProposal', id),
    listProposals: (id: string) => rpc('listProposals', id),
    getFlakyTests: (id: string, min?: number) => rpc('getFlakyTests', id, min),
    getFailureScope: (id: string) => rpc('getFailureScope', id),
    flowListPageObjects: (id: string) => rpc('flowListPageObjects', id),
    flowListSpecFiles: (id: string) => rpc('flowListSpecFiles', id),
    flowAnalyzeImpact: (req: any) => rpc('flowAnalyzeImpact', req),
    flowGenerateScript: (req: any) => rpc('flowGenerateScript', req),
    flowApplyChanges: (req: any) => rpc('flowApplyChanges', req),
    getAgentHub: (id: string) => rpc('getAgentHub', id),
    getAgentContract: (id: string, role: string) => rpc('getAgentContract', id, role),
    saveAgentContract: (id: string, role: string, md: string) => rpc('saveAgentContract', id, role, md),
    resetAgentContract: (id: string, role: string) => rpc('resetAgentContract', id, role),
    upgradeAgentContracts: (id: string) => rpc('upgradeAgentContracts', id),
    saveAgentConfig: (cfg: any) => rpc('saveAgentConfig', cfg),
    getAgentConfigs: () => rpc('getAgentConfigs'),
    saveAgentOverride: (role: string, override: any) => rpc('saveAgentOverride', role, override),
    runAgent: (req: any) => rpc('runAgent', req),
    runAgentWorkflow: (req: any) => rpc('runAgentWorkflow', req),
    abortAgentRun: (projectId: string, runId: string) => rpc('abortAgentRun', projectId, runId),
    cancelAgentRun: (projectId: string, runId: string) => rpc('cancelAgentRun', projectId, runId),
    approveAgentRun: (req: any) => rpc('approveAgentRun', req),
    rejectAgentRun: (req: any) => rpc('rejectAgentRun', req),
    downloadHealingReport: async (agentRunId: string, kind: 'pdf' | 'bundle') => {
      const artifact = kind === 'pdf' ? 'pdf' : 'bundle.zip';
      const anchor = document.createElement('a');
      anchor.href = `${BRIDGE_URL}/api/healing-reports/${encodeURIComponent(agentRunId)}/${artifact}`;
      anchor.rel = 'noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      return { ok: true, message: 'Healing report download started.' };
    },
    openHealingHtmlReport: async (batchId: string) => {
      const opened = window.open(`${BRIDGE_URL}/reports/${encodeURIComponent(batchId)}/index.html`, '_blank');
      if (!opened) throw new Error('The browser blocked the report tab — allow pop-ups for this site and try again.');
      try { opened.opener = null; } catch { /* the report is already open */ }
      return true;
    },
    onAgentProgress: (cb: any) => subscribe('agent:progress-event', cb),
    onAgentStream: (cb: any) => subscribe('agent:stream-event', cb),
    getCrossBrowserMatrix: (id: string) => rpc('getCrossBrowserMatrix', id),
    getTestSteps: (id: string, testId: string) => rpc('getTestSteps', id, testId),
    runFrameworkAudit: (id: string) => rpc('runFrameworkAudit', id),
    getFrameworkAudit: (id: string) => rpc('getFrameworkAudit', id),
    applyAuditFix: (req: any) => rpc('applyAuditFix', req),
    applyAllAuditFixes: (id: string) => rpc('applyAllAuditFixes', id),
    rollbackAuditFix: (id: string, findingId: string) => rpc('rollbackAuditFix', id, findingId),
    exportAuditReport: (id: string, format: 'md' | 'json') => rpc('exportAuditReport', id, format),
    getHealth: () => rpc('getHealth'),
    getBatchHealth: (id: string, batchId?: string) => rpc('getBatchHealth', id, batchId),
    listSchedules: () => rpc('listSchedules'),
    saveSchedule: (cfg: any) => rpc('saveSchedule', cfg),
    deleteSchedule: (id: string) => rpc('deleteSchedule', id),
    getSettings: () => rpc('getSettings'),
    saveSettings: (s: any) => rpc('saveSettings', s),
    saveApiKey: (k: string, provider?: string) => rpc('saveApiKey', k, provider),
    testAiConnection: () => rpc('testAiConnection'),
    listProviderModels: (p?: string, b?: string) => rpc('listProviderModels', p, b),
    getCredentialStatus: (p?: string) => rpc('getCredentialStatus', p),
    clearCredential: (p?: string) => rpc('clearCredential', p),
    getStorageInfo: () => rpc('getStorageInfo'),
    listAiProfiles: () => rpc('listAiProfiles'),
    saveAiProfile: (profile: any) => rpc('saveAiProfile', profile),
    activateAiProfile: (profileId: string) => rpc('activateAiProfile', profileId),
    deleteAiProfile: (profileId: string) => rpc('deleteAiProfile', profileId),
    testAiProfile: (profileId: string) => rpc('testAiProfile', profileId),
    cleanOldArtifacts: () => rpc('cleanOldArtifacts'),
  } as any;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
