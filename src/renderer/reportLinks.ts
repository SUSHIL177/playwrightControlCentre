/**
 * Archived Playwright HTML reports (one per execution batch) are served by the BACKEND under
 * `/reports/<batchId>/...` — the desktop bridge on :17890, the hosted web instance, or the Vite
 * dev server, which proxies `/reports` to the bridge (see vite.config.mts).
 *
 * They must never be opened through a client-side route: every backend that serves this SPA has
 * an "index.html for unknown paths" fallback, so a report URL the backend does not recognise
 * silently renders the Control Center itself in the new tab. That is exactly what happened in the
 * Electron dev window (loaded from http://localhost:5173) — `window.location.protocol` said
 * "http", the renderer assumed "browser mode" and opened `${origin}/reports/...`, and Vite's SPA
 * fallback answered with PACC.
 *
 * So: detect the shell, not the protocol, and keep one code path for every report link.
 */

const BRIDGE_FALLBACK_ORIGIN = 'http://127.0.0.1:17890';

/** True when the SPA is running in a real browser instead of the Electron preload/IPC shell. */
export function isBrowserShell(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.__PACC_BROWSER_SHELL__) return true;
  // Safety net for a stale cached bundle served to a browser before the flag existed.
  const api = (window as unknown as { pwControlCenter?: { openReportInBrowser?: unknown } }).pwControlCenter;
  return !api || typeof api.openReportInBrowser !== 'function';
}

/** Extract the RUN-… batch id from an archived report path (mirrors dispatchCore's server-side helper). */
export function batchIdFromReportPath(htmlReportPath?: string | null): string | null {
  const m = String(htmlReportPath ?? '')
    .replace(/\\/g, '/')
    .match(/executions\/([^/]+)\/html-report(?:\/index\.html?)?$/);
  return m ? m[1] : null;
}

/** Absolute, backend-served URL for an archived report. */
export function reportUrlFor(batchId: string): string {
  const origin =
    typeof window !== 'undefined' && window.location.protocol.startsWith('http')
      ? window.location.origin
      : BRIDGE_FALLBACK_ORIGIN;
  return `${origin.replace(/\/+$/, '')}/reports/${encodeURIComponent(batchId)}/index.html`;
}

export interface OpenReportArgs {
  /** Batch id (preferred — no path parsing needed). */
  batchId?: string | null;
  /** Absolute path of the archived index.html (desktop native open). */
  htmlReportPath?: string | null;
}

/**
 * Open an archived report in whichever way the current shell supports:
 *  - browser (bridge / hosted / tunnel / dev server) → navigate to the backend `/reports/…` URL,
 *  - Electron desktop → hand the file to the OS default browser through IPC.
 *
 * The `window.open` for the browser case runs synchronously inside the click gesture (no `await`
 * before it), so popup blockers do not swallow it.
 */
export async function openArchivedReport({ batchId, htmlReportPath }: OpenReportArgs): Promise<void> {
  const id = batchId || batchIdFromReportPath(htmlReportPath);

  if (isBrowserShell()) {
    if (!id) throw new Error('Could not resolve the batch id for this report.');
    // `noopener` makes window.open() return null, which hides popup blocking — open normally and
    // cut the opener reference by hand so a blocked tab can still be reported to the user.
    const win = window.open(reportUrlFor(id), '_blank');
    if (!win) throw new Error('The browser blocked the report tab — allow pop-ups for this site and try again.');
    try {
      win.opener = null;
    } catch {
      // Same-origin tab — this only fails in exotic embeddings; the tab is already open either way.
    }
    return;
  }

  const api = (window as unknown as { pwControlCenter?: { openReportInBrowser?: (p: string) => Promise<void> } })
    .pwControlCenter;
  if (!api?.openReportInBrowser) throw new Error('Report opening is not available in this shell.');
  if (!htmlReportPath) {
    throw new Error(
      id
        ? `No archived HTML report path is stored for ${id}.`
        : 'No archived HTML report is stored for this batch.'
    );
  }
  await api.openReportInBrowser(htmlReportPath);
}
