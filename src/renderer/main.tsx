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
  const evtSource = typeof EventSource !== 'undefined' ? new EventSource(`${BRIDGE_URL}/api/events`) : null;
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
      listeners.get(channel)?.forEach((fn) => {
        try {
          fn(payload);
        } catch (handlerErr) {
          console.error(`[ControlCenter] Listener for ${channel} threw:`, handlerErr);
        }
      });
    }
  });
  evtSource?.addEventListener('open', () => {
    // (Re)connected — re-sync the lock state + full log buffer so nothing is missed.
    syncActiveStatus();
  });
  evtSource?.addEventListener('error', () => {
    // EventSource auto-reconnects natively; 'open' above re-syncs once it lands.
    console.warn('[ControlCenter] Live event stream interrupted — reconnecting automatically…');
  });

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
    saveApiKey: (k: string) => rpc('saveApiKey', k),
  } as any;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
