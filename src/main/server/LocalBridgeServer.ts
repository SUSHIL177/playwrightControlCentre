import http from 'http';
import fs from 'fs';
import path from 'path';
import type { BrowserWindow } from 'electron';
import { ProjectDiscoveryService } from '../services/ProjectDiscoveryService';
import { ExecutionEngineService } from '../services/ExecutionEngineService';
import { FailureIntelligenceService } from '../services/FailureIntelligenceService';
import { AnalyticsIntelligenceService } from '../services/AnalyticsIntelligenceService';
import { SchedulerAndReportService } from '../services/SchedulerAndReportService';
import { SettingsService } from '../services/SettingsService';
import { ArtifactCatalogService } from '../services/ArtifactCatalogService';
import { SpecAnalysisService } from '../services/SpecAnalysisService';
import { frameworkAuditService } from '../services/FrameworkAuditService';
import { DeterministicFlowEngine } from '../services/DeterministicFlowEngine';
import { AgentOrchestratorService } from '../services/AgentOrchestratorService';
import { createDispatch, type DispatchServices, type DispatchHooks } from '../../server/dispatchCore';
import { executionsRoot } from '../platform/tenant';
import { getDb } from '../database/db';

const DIST_ROOT = path.resolve(__dirname, '..', '..', '..', 'dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.webmanifest': 'application/manifest+json',
};

/** Playwright's HTML report is fully self-contained (inline scripts/styles, blob workers) — relax CSP for it only. */
const REPORT_CSP =
  "default-src 'self' 'unsafe-inline' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; media-src 'self' data: blob:;";

function safeResolve(root: string, rel: string): string | null {
  const target = path.resolve(root, rel);
  const resolvedRoot = path.resolve(root);
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) return null;
  return target;
}

function mime(filePath: string): string {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

/**
 * Single-port web bridge for the desktop app: serves the SAME RPC + SSE surface as the
 * IPC layer, plus the built React frontend (dist/) and archived Playwright HTML reports,
 * on 0.0.0.0:17890. When a public tunnel is pointed at this port (see PublicTunnelService),
 * the whole team — anywhere on the internet — gets the full app over HTTPS: live runs,
 * terminal streaming, history and reports, no VPN required.
 */
export class LocalBridgeServer {
  private server: http.Server | null = null;
  private sseClients = new Set<http.ServerResponse>();
  private dispatch: (method: string, args: any[]) => Promise<any>;

  constructor(
    private discoveryService: ProjectDiscoveryService,
    private executionService: ExecutionEngineService,
    private failureService: FailureIntelligenceService,
    private analyticsService: AnalyticsIntelligenceService,
    private schedulerReportService: SchedulerAndReportService,
    private settingsService: SettingsService,
    private artifactService: ArtifactCatalogService,
    private specAnalysis: SpecAnalysisService,
    private flowEngine: DeterministicFlowEngine,
    private agentOrchestrator: AgentOrchestratorService,
    private getMainWindow: () => BrowserWindow | null
  ) {
    const services: DispatchServices = {
      discovery: discoveryService,
      execution: executionService,
      failure: failureService,
      analytics: analyticsService,
      schedulerReport: schedulerReportService,
      settings: settingsService,
      artifacts: artifactService,
      specAnalysis,
      audit: frameworkAuditService,
      flow: flowEngine,
      agents: agentOrchestrator,
    };
    const hooks: DispatchHooks = {
      emitEvent: (channel, payload) => this.broadcast(channel, payload),
      getMainWindow: this.getMainWindow,
      isWeb: false,
      // Clients of this bridge are browsers: archived reports are handed back as a /reports URL
      // (served by serveReport below) instead of being opened on the desktop machine.
      serveReports: true,
    };
    this.dispatch = createDispatch(services, hooks);
  }

  /**
   * Fan an execution event out to every connected browser (and the loopback preview).
   * Wire format is a single data-only frame — { channel, payload } — which is the exact
   * contract the browser EventSource bridge in src/renderer/main.tsx dispatches on.
   */
  broadcast(channel: string, payload: any): void {
    const frame = `data: ${JSON.stringify({ channel, payload })}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(frame);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  /** Alias matching the shared name used across services. */
  broadcastEvent(channel: string, payload: any): void {
    this.broadcast(channel, payload);
  }

  private serveStaticFile(res: http.ServerResponse, root: string, urlPath: string, cacheImmutable: boolean, extraHeaders: Record<string, string> = {}): boolean {
    const rel = urlPath.replace(/^\/+/, '');
    const target = rel ? safeResolve(root, rel) : null;
    if (target && fs.existsSync(target) && fs.statSync(target).isFile()) {
      res.writeHead(200, {
        'Content-Type': mime(target),
        'Content-Length': String(fs.statSync(target).size),
        'Cache-Control': cacheImmutable ? 'public, max-age=31536000, immutable' : 'no-store',
        ...extraHeaders,
      });
      fs.createReadStream(target).pipe(res);
      return true;
    }
    return false;
  }

  /** Serve the built SPA (dist/) for any non-/api, non-/reports GET; fall back to index.html. */
  private serveSpa(res: http.ServerResponse, pathname: string): void {
    if (this.serveStaticFile(res, DIST_ROOT, pathname, pathname.startsWith('/assets/'))) return;
    const indexFile = safeResolve(DIST_ROOT, 'index.html');
    if (indexFile && fs.existsSync(indexFile)) {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      fs.createReadStream(indexFile).pipe(res);
      return;
    }
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Control Center UI has not been built yet — run "npm run build" (or "npm start") and reload.');
  }

  /** Download one generated healer artifact without exposing arbitrary filesystem paths. */
  private serveHealingReport(res: http.ServerResponse, pathname: string): void {
    const match = pathname.match(/^\/api\/healing-reports\/([A-Za-z0-9_-]{1,100})\/(pdf|bundle\.zip)$/);
    if (!match) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Healing report not found.');
      return;
    }
    const [, agentRunId, type] = match;
    try {
      const kind = type === 'pdf' ? 'pdf' : 'bundle';
      const target = this.agentOrchestrator.getHealingReportArtifactPath(agentRunId, kind);
      const fileName = path.basename(target);
      res.writeHead(200, {
        'Content-Type': type === 'pdf' ? 'application/pdf' : 'application/zip',
        'Content-Length': String(fs.statSync(target).size),
        'Content-Disposition': `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(target).pipe(res);
    } catch (error: any) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error?.message || 'Healing report not found.');
    }
  }

  /** /reports/<executionId>/* → <userData>/executions/<executionId>/html-report/* */
  private serveReport(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    const rest = pathname.slice('/reports/'.length);
    const slash = rest.indexOf('/');
    const batchId = slash === -1 ? rest : rest.slice(0, slash);
    const rel = slash === -1 ? 'index.html' : rest.slice(slash + 1) || 'index.html';
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(batchId)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    const reportDir = path.join(executionsRoot(), batchId, 'html-report');
    let exists = false;
    try {
      const row = getDb().prepare('SELECT id FROM execution_batches WHERE id = ?').get(batchId);
      exists = Boolean(row) && fs.existsSync(reportDir);
    } catch {
      exists = fs.existsSync(reportDir);
    }
    if (!exists) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Report not found.');
      return;
    }
    const target = safeResolve(reportDir, rel);
    if (target && fs.existsSync(target) && fs.statSync(target).isFile()) {
      res.writeHead(200, { 'Content-Type': mime(target), 'Cache-Control': 'private, max-age=60', 'Content-Security-Policy': REPORT_CSP });
      fs.createReadStream(target).pipe(res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }

  start(port = 17890): void {
    if (this.server) return;

    this.server = http.createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const pathname = urlObj.pathname;

      if (pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          // Defeats Cloudflare/nginx/proxy SSE buffering so frames reach browsers instantly.
          'X-Accel-Buffering': 'no',
        });
        // Some HTTP stacks hold headers back until the first write — force them out now.
        res.flushHeaders?.();
        // An immediate comment frame proves the stream is alive end-to-end.
        res.write(': connected\n\n');
        this.sseClients.add(res);
        // Heartbeat keeps tunnels/proxies from idling the stream (Cloudflare included).
        const heartbeat = setInterval(() => {
          try {
            res.write(': heartbeat\n\n');
          } catch {
            clearInterval(heartbeat);
            this.sseClients.delete(res);
          }
        }, 15_000);
        heartbeat.unref?.();
        req.on('close', () => {
          clearInterval(heartbeat);
          this.sseClients.delete(res);
        });
        return;
      }

      if (pathname.startsWith('/api/healing-reports/') && req.method === 'GET') {
        this.serveHealingReport(res, pathname);
        return;
      }

      if (pathname === '/api/rpc' && req.method === 'POST') {
        let bodyRaw = '';
        req.on('data', (chunk) => (bodyRaw += chunk));
        req.on('end', async () => {
          try {
            const { method, args = [] } = JSON.parse(bodyRaw || '{}');
            const result = await this.dispatch(method, args);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, result }));
          } catch (err: any) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
          }
        });
        return;
      }

      if (pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('ok');
        return;
      }

      if (pathname.startsWith('/reports/') && req.method === 'GET') {
        this.serveReport(req, res, pathname);
        return;
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        this.serveSpa(res, pathname);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    this.server.on('error', (err: any) => {
      if (err?.code === 'EADDRINUSE') {
        console.error(`[ControlCenter] Port ${port} is already in use — another Control Center instance (or service) is holding it. Close it and restart.`);
      } else {
        console.error('[ControlCenter] Bridge server error:', err);
      }
    });
    // 0.0.0.0 — reachable from this PC (localhost), from LAN peers, and through the
    // public HTTPS tunnel (cloudflared/ngrok) that exposes this exact port.
    this.server.listen(port, '0.0.0.0', () => {
      console.log(`[ControlCenter] Web bridge listening on http://0.0.0.0:${port} (SPA + /api + /reports) — http://localhost:${port}`);
    });
  }
}
