"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.batchIdFromReportPath = batchIdFromReportPath;
exports.createDispatch = createDispatch;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const db_1 = require("../main/database/db");
const RunHealthService_1 = require("../main/services/RunHealthService");
const PublicTunnelService_1 = require("../main/services/PublicTunnelService");
const runtime_1 = require("../main/platform/runtime");
const tenant_1 = require("../main/platform/tenant");
/** Extract the RUN-… batch id out of an archived report path, if present. */
function batchIdFromReportPath(htmlReportPath) {
    const m = String(htmlReportPath || '')
        .replace(/\\/g, '/')
        .match(/executions\/([^/]+)\/html-report(?:\/index\.html)?$/);
    return m?.[1];
}
/** Scaffold `.pacc/agents/*.md` contracts whenever a project is imported or re-imported. */
function scaffoldAgentContracts(services, projectRoot) {
    try {
        services.agents.ensureContracts(projectRoot);
    }
    catch (err) {
        console.error('[pacc] Could not scaffold agent contracts:', err);
    }
}
function createDispatch(services, hooks) {
    const progress = (_channel, payload) => hooks.emitEvent('healing:progress-event', payload);
    return async function dispatch(method, args) {
        const { discovery: discoveryService, execution: executionService, failure: failureService } = services;
        const { schedulerReport: schedulerReportService, analytics: analyticsService, settings: settingsService, artifacts: artifactService } = services;
        switch (method) {
            case 'browseDirectory': {
                if (hooks.isWeb) {
                    throw new runtime_1.DesktopOnlyError('Browsing the server filesystem');
                }
                const { dialog } = await import('electron');
                const win = hooks.getMainWindow();
                const opts = {
                    properties: ['openDirectory'],
                    title: 'Select Local Playwright Project Directory',
                };
                const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
                return r.canceled ? null : r.filePaths[0];
            }
            case 'importProject': {
                const target = String(args[0] ?? '');
                if (hooks.isWeb) {
                    // Multi-tenant isolation: imports must stay inside the caller's workspace.
                    const allowedRoot = path_1.default.resolve((0, tenant_1.reposRoot)());
                    const resolved = path_1.default.resolve(target);
                    if (resolved !== allowedRoot && !resolved.startsWith(allowedRoot + path_1.default.sep)) {
                        throw new Error('Hosted pacc only imports projects cloned into your own workspace (use the Git import).');
                    }
                }
                const project = await discoveryService.importProject(target);
                scaffoldAgentContracts(services, project.rootPath);
                return project;
            }
            case 'importProjectFromGit': {
                const req = (args[0] ?? {});
                let token = req.token;
                if (req.useSavedToken) {
                    const saved = settingsService.getGitToken();
                    if (!saved)
                        throw new Error('No saved git token on this instance. Save one by ticking "Remember token" on an import.');
                    token = saved;
                }
                const project = await discoveryService.importProjectFromGit({
                    url: req.url,
                    token,
                    branch: req.branch,
                });
                if (req.rememberToken && token) {
                    settingsService.saveGitToken(token);
                }
                scaffoldAgentContracts(services, project.rootPath);
                return project;
            }
            case 'hasGitToken':
                return settingsService.hasGitToken();
            case 'listProjects':
                return discoveryService.listProjects();
            case 'deleteProject': {
                const db = (0, db_1.getDb)();
                const deleteCascade = db.transaction((id) => {
                    db.prepare('DELETE FROM healing_proposals WHERE project_id = ?').run(id);
                    db.prepare('DELETE FROM failure_analyses WHERE project_id = ?').run(id);
                    db.prepare('DELETE FROM test_results WHERE project_id = ?').run(id);
                    db.prepare('DELETE FROM execution_batches WHERE project_id = ?').run(id);
                    db.prepare('DELETE FROM discovered_tests WHERE project_id = ?').run(id);
                    db.prepare('DELETE FROM schedules WHERE project_id = ?').run(id);
                    db.prepare('DELETE FROM framework_audits WHERE project_id = ?').run(id);
                    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
                });
                deleteCascade(args[0]);
                return true;
            }
            case 'rescanProject': {
                // Full re-scan: metadata re-read + test re-discovery; returns the updated
                // ProjectConfig plus fresh test/spec counts.
                return discoveryService.rescanProject(String(args[0]));
            }
            case 'getTestTree':
                return discoveryService.buildFolderTree(args[0]);
            case 'listTests':
                return discoveryService.listTestsForProject(args[0]);
            case 'startExecution':
                return executionService.startExecution(args[0], hooks.getMainWindow(), hooks.emitEvent);
            case 'stopExecution':
                return executionService.stopExecution();
            case 'getActiveExecutionStatus': {
                const meta = executionService.getActiveRunMeta();
                return {
                    isRunning: executionService.isRunning(),
                    activeExecutionId: executionService.getActiveExecutionId(),
                    description: meta?.description ?? null,
                    startedAt: meta?.startedAt ?? null,
                    // Full scrollback replay so remote browsers joining mid-run hydrate the terminal instantly.
                    logs: executionService.getActiveLogs(),
                };
            }
            case 'startPublicShare': {
                if (hooks.isWeb) {
                    throw new runtime_1.DesktopOnlyError('Public link sharing');
                }
                return PublicTunnelService_1.publicTunnelService.start();
            }
            case 'stopPublicShare': {
                if (hooks.isWeb) {
                    throw new runtime_1.DesktopOnlyError('Public link sharing');
                }
                return PublicTunnelService_1.publicTunnelService.stop();
            }
            case 'getShareStatus':
                // Readable anywhere (reports whether a tunnel is up) — never leaks anything else.
                return PublicTunnelService_1.publicTunnelService.getStatus();
            case 'listExecutionBatches':
                return executionService.listBatchesWithDiskSync(args[0]);
            case 'getExecutionResults': {
                const rows = (0, db_1.getDb)().prepare('SELECT * FROM test_results WHERE execution_id = ?').all(args[0]);
                return rows.map((r) => ({
                    id: r.id,
                    executionId: r.execution_id,
                    projectId: r.project_id,
                    testId: r.test_id,
                    testTitle: r.test_title,
                    fullTitle: r.full_title,
                    filePath: r.file_path,
                    folderPath: r.folder_path,
                    browser: r.browser,
                    status: r.status,
                    durationMs: r.duration_ms,
                    retry: r.retry,
                    errorMessage: r.error_message || undefined,
                    stackTrace: r.stack_trace || undefined,
                    screenshotPath: r.screenshot_path || undefined,
                    videoPath: r.video_path || undefined,
                    tracePath: r.trace_path || undefined,
                    timestamp: r.timestamp,
                }));
            }
            case 'compareBatches':
                return analyticsService.compareBatches(args[0], args[1]);
            case 'deleteBatch': {
                const db = (0, db_1.getDb)();
                const deleteCascade = db.transaction((id) => {
                    db.prepare(`DELETE FROM healing_proposals WHERE failure_id IN (SELECT id FROM failure_analyses WHERE execution_id = ?)`).run(id);
                    db.prepare('DELETE FROM failure_analyses WHERE execution_id = ?').run(id);
                    db.prepare('DELETE FROM test_results WHERE execution_id = ?').run(id);
                    db.prepare('DELETE FROM execution_batches WHERE id = ?').run(id);
                });
                deleteCascade(args[0]);
                return true;
            }
            case 'openReportInBrowser': {
                if (hooks.isWeb || hooks.serveReports) {
                    const batchId = batchIdFromReportPath(args[0]);
                    if (!batchId)
                        throw new Error('Could not resolve the batch id from the report path.');
                    const row = (0, db_1.getDb)().prepare('SELECT id FROM execution_batches WHERE id = ?').get(batchId);
                    if (!row)
                        throw new Error('Report not found.');
                    return `/reports/${encodeURIComponent(batchId)}/index.html`;
                }
                schedulerReportService.openNativeReportInBrowser(args[0]);
                return true;
            }
            case 'startReportHosting': {
                if (hooks.isWeb || hooks.serveReports) {
                    // The authenticated /reports route IS the hosting mechanism — no extra port.
                    const batchId = batchIdFromReportPath(args[0]);
                    if (!batchId)
                        throw new Error('Could not resolve the batch id from the report path.');
                    const row = (0, db_1.getDb)().prepare('SELECT id FROM execution_batches WHERE id = ?').get(batchId);
                    if (!row)
                        throw new Error('Report not found.');
                    return `/reports/${encodeURIComponent(batchId)}/index.html`;
                }
                return schedulerReportService.hostReportDirectory(path_1.default.dirname(args[0]));
            }
            case 'revealReportInFolder': {
                if (hooks.isWeb)
                    throw new runtime_1.DesktopOnlyError('Revealing files in the OS file manager');
                const target = args[0];
                const { shell } = await import('electron');
                if (target && fs_1.default.existsSync(target)) {
                    shell.showItemInFolder(target);
                }
                else if (target) {
                    shell.openPath(path_1.default.dirname(target));
                }
                return true;
            }
            case 'listArtifacts':
                return artifactService.listArtifacts(args[0]);
            case 'previewArtifact':
                return artifactService.previewArtifact(args[0], args[1]);
            case 'openArtifact': {
                if (hooks.isWeb) {
                    // Serve the file itself instead of asking the server OS to open it.
                    const artifact = artifactService.getArtifactFile(args[0], args[1]);
                    if (!artifact)
                        throw new Error('Artifact not found.');
                    return `/artifacts-file/${encodeURIComponent(args[0])}/${artifact.relativePath.split('/').map(encodeURIComponent).join('/')}`;
                }
                return artifactService.openArtifact(args[0], args[1]);
            }
            case 'revealArtifact':
                if (hooks.isWeb)
                    throw new runtime_1.DesktopOnlyError('Revealing files in the OS file manager');
                return artifactService.revealArtifact(args[0], args[1]);
            case 'analyzeBatchFailures':
                return failureService.analyzeExecutionFailures(args[0], progress);
            case 'listFailures':
                return failureService.listFailures(args[0]);
            case 'getFailureScope':
                // Latest execution only — the UI badges this exact batch.
                return failureService.getFailureScope(args[0]);
            /* ── Deterministic Flow & Impact Studio (100% offline, no AI) ── */
            case 'flowListPageObjects':
                return services.flow.listPageObjects(args[0]);
            case 'flowListSpecFiles':
                return services.flow.listSpecFiles(args[0]);
            case 'flowAnalyzeImpact':
                return services.flow.analyzeFlowImpact(args[0]);
            case 'flowGenerateScript':
                return services.flow.generateScript(args[0]);
            case 'flowApplyChanges':
                return services.flow.applyChanges(args[0]);
            /* ── PACC multi-agent orchestration ── */
            case 'getAgentHub':
                return services.agents.hubState(args[0]);
            case 'getAgentContract':
                return services.agents.getContract(args[0], args[1]);
            case 'saveAgentContract':
                return services.agents.saveContract(args[0], args[1], args[2]);
            case 'resetAgentContract':
                return services.agents.resetContract(args[0], args[1]);
            case 'upgradeAgentContracts':
                return services.agents.upgradeAllContracts(args[0]);
            case 'saveAgentConfig':
                return services.agents.saveRoleConfig(args[0]);
            case 'getAgentConfigs':
                return services.agents.getAgentConfigs();
            case 'saveAgentOverride':
                return services.agents.saveAgentOverride(args[0], args[1]);
            case 'runAgent':
                return services.agents.runSingle(args[0], hooks.emitEvent);
            case 'runAgentWorkflow':
                return services.agents.runWorkflow(args[0], hooks.emitEvent);
            case 'abortAgentRun':
                return services.agents.abortRun(args[0], args[1]);
            case 'cancelAgentRun':
                return services.agents.cancelAgentRun(args[0], args[1]);
            case 'approveAgentRun':
                return services.agents.approve(args[0], hooks.emitEvent);
            case 'rejectAgentRun':
                return services.agents.reject(args[0]);
            case 'reclassifyFailure':
                failureService.reclassifyFailure(args[0], args[1], args[2]);
                return true;
            // Generate auto-validates in the background; progress lines stream to SSE subscribers.
            case 'generateHealingProposal':
                return failureService.generateAndValidate(args[0], progress);
            case 'validateProposal':
                return failureService.validateProposal(args[0], args[1], progress);
            case 'approveAndApplyProposal':
                return failureService.approveAndApply(args[0], args[1], progress);
            case 'runProposalHeaded': {
                if (hooks.isWeb) {
                    throw new runtime_1.DesktopOnlyError('Headed browser runs');
                }
                return failureService.runProposalHeaded(args[0], args[1], progress);
            }
            case 'rejectProposal':
                (0, db_1.getDb)().prepare(`UPDATE healing_proposals SET status = 'rejected' WHERE id = ?`).run(args[0]);
                return true;
            case 'rollbackProposal':
                return failureService.rollbackProposal(args[0], progress);
            case 'listProposals':
                return failureService.listProposals(args[0]);
            case 'getFlakyTests':
                return analyticsService.getFlakyTests(args[0], args[1]);
            case 'getCrossBrowserMatrix':
                return analyticsService.getCrossBrowserMatrix(args[0]);
            case 'getTestSteps':
                return services.specAnalysis.getTestSteps(args[0], args[1]);
            case 'runFrameworkAudit':
                return services.audit.auditProject(args[0]);
            case 'getFrameworkAudit':
                return services.audit.getAudit(args[0]);
            case 'applyAuditFix':
                return services.audit.applyFix(args[0]);
            case 'applyAllAuditFixes':
                return services.audit.applyAllSafe(args[0]);
            case 'rollbackAuditFix':
                return services.audit.rollback(args[0], args[1]);
            case 'exportAuditReport': {
                const { content, suggestedName } = services.audit.buildAuditExport(args[0], args[1] === 'json' ? 'json' : 'md');
                if (hooks.isWeb) {
                    // Browser download fallback: hand back content, renderer builds a Blob.
                    return { ok: true, content, fileName: suggestedName, browserDownload: true, message: 'Preparing browser download.' };
                }
                const { dialog } = await import('electron');
                const format = args[1] === 'json' ? 'json' : 'md';
                const opts = {
                    title: 'Export Framework Audit Report',
                    defaultPath: suggestedName,
                    filters: format === 'json'
                        ? [{ name: 'JSON', extensions: ['json'] }]
                        : [{ name: 'Markdown', extensions: ['md'] }],
                };
                const win = hooks.getMainWindow();
                const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
                if (r.canceled || !r.filePath)
                    return { ok: false, cancelled: true, message: 'Export cancelled.' };
                fs_1.default.writeFileSync(r.filePath, content, 'utf-8');
                return { ok: true, filePath: r.filePath, message: `Audit exported to ${r.filePath}` };
            }
            case 'getHealth':
                return RunHealthService_1.runHealthService.snapshot();
            case 'getBatchHealth':
                return RunHealthService_1.runHealthService.getBatchHealth(args[0], args[1]);
            case 'listSchedules':
                return schedulerReportService.listSchedules();
            case 'saveSchedule':
                return schedulerReportService.saveSchedule(args[0], hooks.getMainWindow);
            case 'deleteSchedule':
                schedulerReportService.deleteSchedule(args[0]);
                return true;
            case 'getSettings':
                return settingsService.getSettings();
            case 'saveSettings':
                return settingsService.saveSettings(args[0]);
            case 'saveApiKey':
                // args[1] is the provider the key belongs to (Settings saves per provider).
                settingsService.saveApiKey(args[0], args[1]);
                return settingsService.getSettings();
            case 'testAiConnection':
                return settingsService.testAiConnection();
            case 'listProviderModels':
                return settingsService.listProviderModels(args[0], args[1]);
            case 'getCredentialStatus':
                return settingsService.getCredentialStatus(args[0]);
            case 'clearCredential':
                return settingsService.clearCredential(args[0]);
            case 'getStorageInfo':
                return settingsService.getStorageInfo();
            case 'listAiProfiles':
                return settingsService.listAiProfiles();
            case 'saveAiProfile':
                return settingsService.saveAiProfile(args[0]);
            case 'activateAiProfile':
                return settingsService.activateAiProfile(args[0]);
            case 'deleteAiProfile':
                return settingsService.deleteAiProfile(args[0]);
            case 'testAiProfile':
                return settingsService.testAiProfile(args[0]);
            case 'cleanOldArtifacts':
                return settingsService.cleanOldArtifacts();
            default:
                throw new Error(`Unknown RPC method: ${method}`);
        }
    };
}
