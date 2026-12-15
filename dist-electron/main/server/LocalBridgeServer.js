"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LocalBridgeServer = void 0;
const http_1 = __importDefault(require("http"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const FrameworkAuditService_1 = require("../services/FrameworkAuditService");
const dispatchCore_1 = require("../../server/dispatchCore");
const tenant_1 = require("../platform/tenant");
const db_1 = require("../database/db");
const DIST_ROOT = path_1.default.resolve(__dirname, '..', '..', '..', 'dist');
const MIME = {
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
const REPORT_CSP = "default-src 'self' 'unsafe-inline' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; media-src 'self' data: blob:;";
function safeResolve(root, rel) {
    const target = path_1.default.resolve(root, rel);
    const resolvedRoot = path_1.default.resolve(root);
    if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path_1.default.sep))
        return null;
    return target;
}
function mime(filePath) {
    return MIME[path_1.default.extname(filePath).toLowerCase()] || 'application/octet-stream';
}
/**
 * Single-port web bridge for the desktop app: serves the SAME RPC + SSE surface as the
 * IPC layer, plus the built React frontend (dist/) and archived Playwright HTML reports,
 * on 0.0.0.0:17890. When a public tunnel is pointed at this port (see PublicTunnelService),
 * the whole team — anywhere on the internet — gets the full app over HTTPS: live runs,
 * terminal streaming, history and reports, no VPN required.
 */
class LocalBridgeServer {
    discoveryService;
    executionService;
    failureService;
    analyticsService;
    schedulerReportService;
    settingsService;
    artifactService;
    specAnalysis;
    flowEngine;
    agentOrchestrator;
    getMainWindow;
    server = null;
    sseClients = new Set();
    dispatch;
    constructor(discoveryService, executionService, failureService, analyticsService, schedulerReportService, settingsService, artifactService, specAnalysis, flowEngine, agentOrchestrator, getMainWindow) {
        this.discoveryService = discoveryService;
        this.executionService = executionService;
        this.failureService = failureService;
        this.analyticsService = analyticsService;
        this.schedulerReportService = schedulerReportService;
        this.settingsService = settingsService;
        this.artifactService = artifactService;
        this.specAnalysis = specAnalysis;
        this.flowEngine = flowEngine;
        this.agentOrchestrator = agentOrchestrator;
        this.getMainWindow = getMainWindow;
        const services = {
            discovery: discoveryService,
            execution: executionService,
            failure: failureService,
            analytics: analyticsService,
            schedulerReport: schedulerReportService,
            settings: settingsService,
            artifacts: artifactService,
            specAnalysis,
            audit: FrameworkAuditService_1.frameworkAuditService,
            flow: flowEngine,
            agents: agentOrchestrator,
        };
        const hooks = {
            emitEvent: (channel, payload) => this.broadcast(channel, payload),
            getMainWindow: this.getMainWindow,
            isWeb: false,
            // Clients of this bridge are browsers: archived reports are handed back as a /reports URL
            // (served by serveReport below) instead of being opened on the desktop machine.
            serveReports: true,
        };
        this.dispatch = (0, dispatchCore_1.createDispatch)(services, hooks);
    }
    /**
     * Fan an execution event out to every connected browser (and the loopback preview).
     * Wire format is a single data-only frame — { channel, payload } — which is the exact
     * contract the browser EventSource bridge in src/renderer/main.tsx dispatches on.
     */
    broadcast(channel, payload) {
        const frame = `data: ${JSON.stringify({ channel, payload })}\n\n`;
        for (const res of this.sseClients) {
            try {
                res.write(frame);
            }
            catch {
                this.sseClients.delete(res);
            }
        }
    }
    /** Alias matching the shared name used across services. */
    broadcastEvent(channel, payload) {
        this.broadcast(channel, payload);
    }
    serveStaticFile(res, root, urlPath, cacheImmutable, extraHeaders = {}) {
        const rel = urlPath.replace(/^\/+/, '');
        const target = rel ? safeResolve(root, rel) : null;
        if (target && fs_1.default.existsSync(target) && fs_1.default.statSync(target).isFile()) {
            res.writeHead(200, {
                'Content-Type': mime(target),
                'Content-Length': String(fs_1.default.statSync(target).size),
                'Cache-Control': cacheImmutable ? 'public, max-age=31536000, immutable' : 'no-store',
                ...extraHeaders,
            });
            fs_1.default.createReadStream(target).pipe(res);
            return true;
        }
        return false;
    }
    /** Serve the built SPA (dist/) for any non-/api, non-/reports GET; fall back to index.html. */
    serveSpa(res, pathname) {
        if (this.serveStaticFile(res, DIST_ROOT, pathname, pathname.startsWith('/assets/')))
            return;
        const indexFile = safeResolve(DIST_ROOT, 'index.html');
        if (indexFile && fs_1.default.existsSync(indexFile)) {
            res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
            fs_1.default.createReadStream(indexFile).pipe(res);
            return;
        }
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Control Center UI has not been built yet — run "npm run build" (or "npm start") and reload.');
    }
    /** Download one generated healer artifact without exposing arbitrary filesystem paths. */
    serveHealingReport(res, pathname) {
        const match = pathname.match(/^\/api\/healing-reports\/([A-Za-z0-9_-]{1,100})\/(pdf|bundle\.zip)$/);
        if (!match) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Healing report not found.');
            return;
        }
        const [, agentRunId, type] = match;
        try {
            const kind = type === 'pdf' ? 'pdf' : 'bundle';
            const target = this.agentOrchestrator.getHealingReportArtifactPath(agentRunId, kind);
            const fileName = path_1.default.basename(target);
            res.writeHead(200, {
                'Content-Type': type === 'pdf' ? 'application/pdf' : 'application/zip',
                'Content-Length': String(fs_1.default.statSync(target).size),
                'Content-Disposition': `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            });
            fs_1.default.createReadStream(target).pipe(res);
        }
        catch (error) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(error?.message || 'Healing report not found.');
        }
    }
    /** /reports/<executionId>/* → <userData>/executions/<executionId>/html-report/* */
    serveReport(req, res, pathname) {
        const rest = pathname.slice('/reports/'.length);
        const slash = rest.indexOf('/');
        const batchId = slash === -1 ? rest : rest.slice(0, slash);
        const rel = slash === -1 ? 'index.html' : rest.slice(slash + 1) || 'index.html';
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(batchId)) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
            return;
        }
        const reportDir = path_1.default.join((0, tenant_1.executionsRoot)(), batchId, 'html-report');
        let exists = false;
        try {
            const row = (0, db_1.getDb)().prepare('SELECT id FROM execution_batches WHERE id = ?').get(batchId);
            exists = Boolean(row) && fs_1.default.existsSync(reportDir);
        }
        catch {
            exists = fs_1.default.existsSync(reportDir);
        }
        if (!exists) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Report not found.');
            return;
        }
        const target = safeResolve(reportDir, rel);
        if (target && fs_1.default.existsSync(target) && fs_1.default.statSync(target).isFile()) {
            res.writeHead(200, { 'Content-Type': mime(target), 'Cache-Control': 'private, max-age=60', 'Content-Security-Policy': REPORT_CSP });
            fs_1.default.createReadStream(target).pipe(res);
            return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
    }
    start(port = 17890) {
        if (this.server)
            return;
        this.server = http_1.default.createServer(async (req, res) => {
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
                    }
                    catch {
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
                    }
                    catch (err) {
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
        this.server.on('error', (err) => {
            if (err?.code === 'EADDRINUSE') {
                console.error(`[ControlCenter] Port ${port} is already in use — another Control Center instance (or service) is holding it. Close it and restart.`);
            }
            else {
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
exports.LocalBridgeServer = LocalBridgeServer;
