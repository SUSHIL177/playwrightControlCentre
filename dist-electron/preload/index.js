"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const ipcChannels_1 = require("../shared/ipcChannels");
const controlCenterAPI = {
    browseDirectory: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.PROJECT_BROWSE_DIR),
    importProject: (projectPath) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.PROJECT_IMPORT, projectPath),
    importProjectFromGit: (req) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.PROJECT_IMPORT_FROM_GIT, req),
    hasGitToken: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_HAS_GIT_TOKEN),
    listProjects: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.PROJECT_LIST),
    deleteProject: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.PROJECT_DELETE, projectId),
    rescanProject: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.PROJECT_RESCAN, projectId),
    getTestTree: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.TESTS_GET_TREE, projectId),
    listTests: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.TESTS_LIST, projectId),
    startWatchingTests: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.TESTS_WATCH_START, projectId),
    onTestsChanged: (cb) => {
        const listener = (_, projectId) => cb(projectId);
        electron_1.ipcRenderer.on(ipcChannels_1.IPC.TESTS_CHANGED_EVENT, listener);
        return () => {
            electron_1.ipcRenderer.removeListener(ipcChannels_1.IPC.TESTS_CHANGED_EVENT, listener);
        };
    },
    startExecution: (options) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.EXEC_START, options),
    stopExecution: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.EXEC_STOP),
    getActiveExecutionStatus: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.EXEC_ACTIVE_STATUS),
    startPublicShare: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SHARE_START),
    stopPublicShare: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SHARE_STOP),
    getShareStatus: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SHARE_STATUS),
    onTerminalLog: (cb) => {
        const listener = (_, chunk) => cb(chunk);
        electron_1.ipcRenderer.on(ipcChannels_1.IPC.EXEC_LOG_EVENT, listener);
        return () => {
            electron_1.ipcRenderer.removeListener(ipcChannels_1.IPC.EXEC_LOG_EVENT, listener);
        };
    },
    onExecutionCompleted: (cb) => {
        const listener = (_, batch) => cb(batch);
        electron_1.ipcRenderer.on(ipcChannels_1.IPC.EXEC_COMPLETED_EVENT, listener);
        return () => {
            electron_1.ipcRenderer.removeListener(ipcChannels_1.IPC.EXEC_COMPLETED_EVENT, listener);
        };
    },
    onExecutionStarted: (cb) => {
        const listener = (_, batch) => cb(batch);
        electron_1.ipcRenderer.on(ipcChannels_1.IPC.EXEC_STARTED_EVENT, listener);
        return () => {
            electron_1.ipcRenderer.removeListener(ipcChannels_1.IPC.EXEC_STARTED_EVENT, listener);
        };
    },
    listExecutionBatches: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HISTORY_LIST_BATCHES, projectId),
    getExecutionResults: (executionId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HISTORY_GET_RESULTS, executionId),
    compareBatches: (batchA, batchB) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HISTORY_COMPARE_BATCHES, batchA, batchB),
    deleteBatch: (executionId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HISTORY_DELETE_BATCH, executionId),
    openReportInBrowser: (htmlReportPath) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.REPORT_OPEN_BROWSER, htmlReportPath),
    startReportHosting: (htmlReportPath) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.REPORT_START_HOSTING, htmlReportPath),
    revealReportInFolder: (htmlReportPath) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.REPORT_REVEAL_IN_FOLDER, htmlReportPath),
    listArtifacts: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.ARTIFACTS_LIST, projectId),
    previewArtifact: (projectId, relativePath) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.ARTIFACTS_PREVIEW, projectId, relativePath),
    openArtifact: (projectId, relativePath) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.ARTIFACTS_OPEN, projectId, relativePath),
    revealArtifact: (projectId, relativePath) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.ARTIFACTS_REVEAL, projectId, relativePath),
    analyzeBatchFailures: (executionId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FAILURE_ANALYZE_BATCH, executionId),
    listFailures: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FAILURE_LIST, projectId),
    reclassifyFailure: (id, cat, cls) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FAILURE_RECLASSIFY, id, cat, cls),
    generateHealingProposal: (failureId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HEALING_GENERATE, failureId),
    validateProposal: (proposalId, editedCode) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HEALING_VALIDATE, proposalId, editedCode),
    runProposalHeaded: (proposalId, editedCode) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HEALING_RUN_HEADED, proposalId, editedCode),
    onHealingProgress: (cb) => {
        const listener = (_, evt) => cb(evt);
        electron_1.ipcRenderer.on(ipcChannels_1.IPC.HEALING_PROGRESS_EVENT, listener);
        return () => {
            electron_1.ipcRenderer.removeListener(ipcChannels_1.IPC.HEALING_PROGRESS_EVENT, listener);
        };
    },
    approveAndApplyProposal: (proposalId, editedCode) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HEALING_APPROVE_APPLY, proposalId, editedCode),
    rejectProposal: (proposalId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HEALING_REJECT, proposalId),
    rollbackProposal: (proposalId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HEALING_ROLLBACK, proposalId),
    listProposals: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.HEALING_LIST, projectId),
    /* ── Failure Intelligence: latest execution only ── */
    getFailureScope: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FAILURE_SCOPE, projectId),
    /* ── Deterministic Flow & Impact Studio (zero AI) ── */
    flowListPageObjects: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FLOW_LIST_PAGE_OBJECTS, projectId),
    flowListSpecFiles: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FLOW_LIST_SPECS, projectId),
    flowAnalyzeImpact: (request) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FLOW_ANALYZE_IMPACT, request),
    flowGenerateScript: (request) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FLOW_GENERATE_SCRIPT, request),
    flowApplyChanges: (request) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.FLOW_APPLY_CHANGES, request),
    /* ── PACC multi-agent orchestrator ── */
    getAgentHub: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_HUB, projectId),
    getAgentContract: (projectId, role) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_GET_CONTRACT, projectId, role),
    saveAgentContract: (projectId, role, markdown) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_SAVE_CONTRACT, projectId, role, markdown),
    resetAgentContract: (projectId, role) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_RESET_CONTRACT, projectId, role),
    upgradeAgentContracts: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_UPGRADE_ALL_CONTRACTS, projectId),
    saveAgentConfig: (config) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_SAVE_CONFIG, config),
    /** Global engine + per-role resolved configs (inheritance applied). */
    getAgentConfigs: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_GET_CONFIGS),
    /** Save/clear one agent's model override; `{ provider: 'inherit', model: '' }` resets it. */
    saveAgentOverride: (role, override) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_SAVE_OVERRIDE, role, override),
    runAgent: (request) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_RUN, request),
    runAgentWorkflow: (request) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_RUN_WORKFLOW, request),
    abortAgentRun: (projectId, runId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_ABORT, projectId, runId),
    cancelAgentRun: (projectId, runId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_CANCEL, projectId, runId),
    approveAgentRun: (request) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_APPROVE, request),
    rejectAgentRun: (request) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_REJECT, request),
    /** Copies a generated healing PDF or bundle to a user-selected path in Electron. */
    downloadHealingReport: (agentRunId, kind) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_HEALING_DOWNLOAD, agentRunId, kind),
    /** Opens the archived latest-batch Playwright HTML report in the OS browser. */
    openHealingHtmlReport: (batchId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AGENT_HEALING_OPEN_HTML, batchId),
    onAgentProgress: (cb) => {
        const listener = (_, payload) => cb(payload);
        electron_1.ipcRenderer.on(ipcChannels_1.IPC.AGENT_PROGRESS_EVENT, listener);
        return () => {
            electron_1.ipcRenderer.removeListener(ipcChannels_1.IPC.AGENT_PROGRESS_EVENT, listener);
        };
    },
    onAgentStream: (cb) => {
        const listener = (_, payload) => cb(payload);
        electron_1.ipcRenderer.on(ipcChannels_1.IPC.AGENT_STREAM_EVENT, listener);
        return () => {
            electron_1.ipcRenderer.removeListener(ipcChannels_1.IPC.AGENT_STREAM_EVENT, listener);
        };
    },
    getFlakyTests: (projectId, minRuns) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.INTEL_FLAKY_TESTS, projectId, minRuns),
    getTestSteps: (projectId, testId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.TESTS_GET_STEPS, projectId, testId),
    getCrossBrowserMatrix: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.INTEL_CROSS_BROWSER, projectId),
    runFrameworkAudit: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AUDIT_RUN, projectId),
    getFrameworkAudit: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AUDIT_GET, projectId),
    applyAuditFix: (req) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AUDIT_APPLY_FIX, req),
    applyAllAuditFixes: (projectId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AUDIT_APPLY_ALL, projectId),
    rollbackAuditFix: (projectId, findingId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AUDIT_ROLLBACK, projectId, findingId),
    exportAuditReport: (projectId, format) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.AUDIT_EXPORT, projectId, format),
    getHealth: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.INTEL_GET_HEALTH),
    getBatchHealth: (projectId, batchId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.INTEL_GET_BATCH_HEALTH, projectId, batchId),
    listSchedules: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SCHEDULER_LIST),
    saveSchedule: (cfg) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SCHEDULER_SAVE, cfg),
    deleteSchedule: (id) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SCHEDULER_DELETE, id),
    getSettings: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_GET),
    saveSettings: (settings) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_SAVE, settings),
    saveApiKey: (key, provider) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_SAVE_API_KEY, key, provider),
    testAiConnection: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_TEST_AI),
    listProviderModels: (provider, baseUrl) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_LIST_MODELS, provider, baseUrl),
    getCredentialStatus: (provider) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_CREDENTIAL_STATUS, provider),
    clearCredential: (provider) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_CLEAR_CREDENTIAL, provider),
    getStorageInfo: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_STORAGE_INFO),
    listAiProfiles: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_PROFILES_LIST),
    saveAiProfile: (profile) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_PROFILE_SAVE, profile),
    activateAiProfile: (profileId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_PROFILE_ACTIVATE, profileId),
    deleteAiProfile: (profileId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_PROFILE_DELETE, profileId),
    testAiProfile: (profileId) => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_PROFILE_TEST, profileId),
    cleanOldArtifacts: () => electron_1.ipcRenderer.invoke(ipcChannels_1.IPC.SETTINGS_CLEAN_ARTIFACTS),
};
electron_1.contextBridge.exposeInMainWorld('pwControlCenter', controlCenterAPI);
