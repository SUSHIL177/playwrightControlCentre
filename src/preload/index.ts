import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipcChannels';
import {
  AppSettings,
  AiConnectionTest,
  AiCredentialStatus,
  AiModelCatalog,
  AiProfile,
  AiProfileInput,
  ArtifactRetentionResult,
  ApplyAllAuditFixesResult,
  ApplyAuditFixRequest,
  ApplyAuditFixResult,
  BatchHealthSummary,
  ExportAuditResult,
  FrameworkAuditReport,
  RollbackAuditFixResult,
  DefectClassification,
  ExecutionOptions,
  FailureCategory,
  GitImportRequest,
  HealingProgressEvent,
  RunHealthSnapshot,
  ScheduleConfig,
  TerminalLogChunk,
  PublicShareStatus,
  FailureScope,
  FlowImpactRequest,
  FlowImpactResult,
  FlowGenerationRequest,
  FlowGenerationResult,
  FlowApplyRequest,
  FlowApplyResult,
  AgentContract,
  AgentDecisionRequest,
  AgentDecisionResult,
  AgentHubState,
  AgentProgressEvent,
  AgentStreamEvent,
  AgentRole,
  AgentRoleConfig,
  AgentModelOverride,
  AgentConfigsPayload,
  AgentRunResult,
  AgentTaskRequest,
  AgentWorkflowRequest,
} from '../shared/types';

const controlCenterAPI = {
  browseDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC.PROJECT_BROWSE_DIR),
  importProject: (projectPath: string) => ipcRenderer.invoke(IPC.PROJECT_IMPORT, projectPath),
  importProjectFromGit: (req: GitImportRequest) => ipcRenderer.invoke(IPC.PROJECT_IMPORT_FROM_GIT, req),
  hasGitToken: (): Promise<boolean> => ipcRenderer.invoke(IPC.SETTINGS_HAS_GIT_TOKEN),
  listProjects: () => ipcRenderer.invoke(IPC.PROJECT_LIST),
  deleteProject: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_DELETE, projectId),
  rescanProject: (projectId: string) => ipcRenderer.invoke(IPC.PROJECT_RESCAN, projectId),

  getTestTree: (projectId: string) => ipcRenderer.invoke(IPC.TESTS_GET_TREE, projectId),
  listTests: (projectId: string) => ipcRenderer.invoke(IPC.TESTS_LIST, projectId),
  startWatchingTests: (projectId: string) => ipcRenderer.invoke(IPC.TESTS_WATCH_START, projectId),
  onTestsChanged: (cb: (projectId: string) => void) => {
    const listener = (_: unknown, projectId: string) => cb(projectId);
    ipcRenderer.on(IPC.TESTS_CHANGED_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.TESTS_CHANGED_EVENT, listener);
    };
  },

  startExecution: (options: ExecutionOptions) => ipcRenderer.invoke(IPC.EXEC_START, options),
  stopExecution: () => ipcRenderer.invoke(IPC.EXEC_STOP),
  getActiveExecutionStatus: () => ipcRenderer.invoke(IPC.EXEC_ACTIVE_STATUS),
  startPublicShare: (): Promise<PublicShareStatus> => ipcRenderer.invoke(IPC.SHARE_START),
  stopPublicShare: (): Promise<PublicShareStatus> => ipcRenderer.invoke(IPC.SHARE_STOP),
  getShareStatus: (): Promise<PublicShareStatus> => ipcRenderer.invoke(IPC.SHARE_STATUS),
  onTerminalLog: (cb: (chunk: TerminalLogChunk) => void) => {
    const listener = (_: unknown, chunk: TerminalLogChunk) => cb(chunk);
    ipcRenderer.on(IPC.EXEC_LOG_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.EXEC_LOG_EVENT, listener);
    };
  },
  onExecutionCompleted: (cb: (batch: any) => void) => {
    const listener = (_: unknown, batch: any) => cb(batch);
    ipcRenderer.on(IPC.EXEC_COMPLETED_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.EXEC_COMPLETED_EVENT, listener);
    };
  },
  onExecutionStarted: (cb: (batch: any) => void) => {
    const listener = (_: unknown, batch: any) => cb(batch);
    ipcRenderer.on(IPC.EXEC_STARTED_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.EXEC_STARTED_EVENT, listener);
    };
  },

  listExecutionBatches: (projectId: string) => ipcRenderer.invoke(IPC.HISTORY_LIST_BATCHES, projectId),
  getExecutionResults: (executionId: string) => ipcRenderer.invoke(IPC.HISTORY_GET_RESULTS, executionId),
  compareBatches: (batchA: string, batchB: string) => ipcRenderer.invoke(IPC.HISTORY_COMPARE_BATCHES, batchA, batchB),
  deleteBatch: (executionId: string) => ipcRenderer.invoke(IPC.HISTORY_DELETE_BATCH, executionId),
  openReportInBrowser: (htmlReportPath: string) => ipcRenderer.invoke(IPC.REPORT_OPEN_BROWSER, htmlReportPath),
  startReportHosting: (htmlReportPath: string) => ipcRenderer.invoke(IPC.REPORT_START_HOSTING, htmlReportPath),
  revealReportInFolder: (htmlReportPath: string) => ipcRenderer.invoke(IPC.REPORT_REVEAL_IN_FOLDER, htmlReportPath),

  listArtifacts: (projectId: string) => ipcRenderer.invoke(IPC.ARTIFACTS_LIST, projectId),
  previewArtifact: (projectId: string, relativePath: string) =>
    ipcRenderer.invoke(IPC.ARTIFACTS_PREVIEW, projectId, relativePath),
  openArtifact: (projectId: string, relativePath: string) =>
    ipcRenderer.invoke(IPC.ARTIFACTS_OPEN, projectId, relativePath),
  revealArtifact: (projectId: string, relativePath: string) =>
    ipcRenderer.invoke(IPC.ARTIFACTS_REVEAL, projectId, relativePath),

  analyzeBatchFailures: (executionId: string) => ipcRenderer.invoke(IPC.FAILURE_ANALYZE_BATCH, executionId),
  listFailures: (projectId: string) => ipcRenderer.invoke(IPC.FAILURE_LIST, projectId),
  reclassifyFailure: (id: string, cat: FailureCategory, cls: DefectClassification) =>
    ipcRenderer.invoke(IPC.FAILURE_RECLASSIFY, id, cat, cls),
  generateHealingProposal: (failureId: string) => ipcRenderer.invoke(IPC.HEALING_GENERATE, failureId),
  validateProposal: (proposalId: string, editedCode?: string) =>
    ipcRenderer.invoke(IPC.HEALING_VALIDATE, proposalId, editedCode),
  runProposalHeaded: (proposalId: string, editedCode?: string) =>
    ipcRenderer.invoke(IPC.HEALING_RUN_HEADED, proposalId, editedCode),
  onHealingProgress: (cb: (evt: HealingProgressEvent) => void) => {
    const listener = (_: unknown, evt: HealingProgressEvent) => cb(evt);
    ipcRenderer.on(IPC.HEALING_PROGRESS_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.HEALING_PROGRESS_EVENT, listener);
    };
  },
  approveAndApplyProposal: (proposalId: string, editedCode?: string) =>
    ipcRenderer.invoke(IPC.HEALING_APPROVE_APPLY, proposalId, editedCode),
  rejectProposal: (proposalId: string) => ipcRenderer.invoke(IPC.HEALING_REJECT, proposalId),
  rollbackProposal: (proposalId: string) => ipcRenderer.invoke(IPC.HEALING_ROLLBACK, proposalId),
  listProposals: (projectId: string) => ipcRenderer.invoke(IPC.HEALING_LIST, projectId),

  /* ── Failure Intelligence: latest execution only ── */
  getFailureScope: (projectId: string): Promise<FailureScope> => ipcRenderer.invoke(IPC.FAILURE_SCOPE, projectId),

  /* ── Deterministic Flow & Impact Studio (zero AI) ── */
  flowListPageObjects: (projectId: string): Promise<Array<{ relativePath: string; className: string }>> =>
    ipcRenderer.invoke(IPC.FLOW_LIST_PAGE_OBJECTS, projectId),
  flowListSpecFiles: (projectId: string): Promise<Array<{ relativePath: string; testCount: number }>> =>
    ipcRenderer.invoke(IPC.FLOW_LIST_SPECS, projectId),
  flowAnalyzeImpact: (request: FlowImpactRequest): Promise<FlowImpactResult> =>
    ipcRenderer.invoke(IPC.FLOW_ANALYZE_IMPACT, request),
  flowGenerateScript: (request: FlowGenerationRequest): Promise<FlowGenerationResult> =>
    ipcRenderer.invoke(IPC.FLOW_GENERATE_SCRIPT, request),
  flowApplyChanges: (request: FlowApplyRequest): Promise<FlowApplyResult> =>
    ipcRenderer.invoke(IPC.FLOW_APPLY_CHANGES, request),

  /* ── PACC multi-agent orchestrator ── */
  getAgentHub: (projectId: string): Promise<AgentHubState> => ipcRenderer.invoke(IPC.AGENT_HUB, projectId),
  getAgentContract: (projectId: string, role: AgentRole): Promise<AgentContract> =>
    ipcRenderer.invoke(IPC.AGENT_GET_CONTRACT, projectId, role),
  saveAgentContract: (projectId: string, role: AgentRole, markdown: string): Promise<AgentContract> =>
    ipcRenderer.invoke(IPC.AGENT_SAVE_CONTRACT, projectId, role, markdown),
  resetAgentContract: (projectId: string, role: AgentRole): Promise<AgentContract> =>
    ipcRenderer.invoke(IPC.AGENT_RESET_CONTRACT, projectId, role),
  upgradeAgentContracts: (projectId: string): Promise<{ upgraded: number; files: string[] }> =>
    ipcRenderer.invoke(IPC.AGENT_UPGRADE_ALL_CONTRACTS, projectId),
  saveAgentConfig: (config: AgentRoleConfig): Promise<Record<string, AgentRoleConfig>> =>
    ipcRenderer.invoke(IPC.AGENT_SAVE_CONFIG, config),
  /** Global engine + per-role resolved configs (inheritance applied). */
  getAgentConfigs: (): Promise<AgentConfigsPayload> => ipcRenderer.invoke(IPC.AGENT_GET_CONFIGS),
  /** Save/clear one agent's model override; `{ provider: 'inherit', model: '' }` resets it. */
  saveAgentOverride: (role: AgentRole, override: AgentModelOverride): Promise<AgentConfigsPayload> =>
    ipcRenderer.invoke(IPC.AGENT_SAVE_OVERRIDE, role, override),
  runAgent: (request: AgentTaskRequest): Promise<AgentRunResult> => ipcRenderer.invoke(IPC.AGENT_RUN, request),
  runAgentWorkflow: (request: AgentWorkflowRequest): Promise<AgentRunResult> =>
    ipcRenderer.invoke(IPC.AGENT_RUN_WORKFLOW, request),
  abortAgentRun: (projectId: string, runId: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IPC.AGENT_ABORT, projectId, runId),
  cancelAgentRun: (projectId: string, runId: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke(IPC.AGENT_CANCEL, projectId, runId),
  approveAgentRun: (request: AgentDecisionRequest): Promise<AgentDecisionResult> =>
    ipcRenderer.invoke(IPC.AGENT_APPROVE, request),
  rejectAgentRun: (request: AgentDecisionRequest): Promise<AgentDecisionResult> =>
    ipcRenderer.invoke(IPC.AGENT_REJECT, request),
  /** Copies a generated healing PDF or bundle to a user-selected path in Electron. */
  downloadHealingReport: (agentRunId: string, kind: 'pdf' | 'bundle'): Promise<{ ok: boolean; cancelled?: boolean; filePath?: string; message: string }> =>
    ipcRenderer.invoke(IPC.AGENT_HEALING_DOWNLOAD, agentRunId, kind),
  /** Opens the archived latest-batch Playwright HTML report in the OS browser. */
  openHealingHtmlReport: (batchId: string): Promise<boolean> => ipcRenderer.invoke(IPC.AGENT_HEALING_OPEN_HTML, batchId),
  onAgentProgress: (cb: (event: AgentProgressEvent) => void) => {
    const listener = (_: unknown, payload: AgentProgressEvent) => cb(payload);
    ipcRenderer.on(IPC.AGENT_PROGRESS_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.AGENT_PROGRESS_EVENT, listener);
    };
  },
  onAgentStream: (cb: (event: AgentStreamEvent) => void) => {
    const listener = (_: unknown, payload: AgentStreamEvent) => cb(payload);
    ipcRenderer.on(IPC.AGENT_STREAM_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.AGENT_STREAM_EVENT, listener);
    };
  },

  getFlakyTests: (projectId: string, minRuns?: number) => ipcRenderer.invoke(IPC.INTEL_FLAKY_TESTS, projectId, minRuns),
  getTestSteps: (projectId: string, testId: string) => ipcRenderer.invoke(IPC.TESTS_GET_STEPS, projectId, testId),
  getCrossBrowserMatrix: (projectId: string) => ipcRenderer.invoke(IPC.INTEL_CROSS_BROWSER, projectId),
  runFrameworkAudit: (projectId: string): Promise<FrameworkAuditReport> =>
    ipcRenderer.invoke(IPC.AUDIT_RUN, projectId),
  getFrameworkAudit: (projectId: string): Promise<FrameworkAuditReport | null> =>
    ipcRenderer.invoke(IPC.AUDIT_GET, projectId),
  applyAuditFix: (req: ApplyAuditFixRequest): Promise<ApplyAuditFixResult> =>
    ipcRenderer.invoke(IPC.AUDIT_APPLY_FIX, req),
  applyAllAuditFixes: (projectId: string): Promise<ApplyAllAuditFixesResult> =>
    ipcRenderer.invoke(IPC.AUDIT_APPLY_ALL, projectId),
  rollbackAuditFix: (projectId: string, findingId: string): Promise<RollbackAuditFixResult> =>
    ipcRenderer.invoke(IPC.AUDIT_ROLLBACK, projectId, findingId),
  exportAuditReport: (projectId: string, format: 'md' | 'json'): Promise<ExportAuditResult> =>
    ipcRenderer.invoke(IPC.AUDIT_EXPORT, projectId, format),
  getHealth: (): Promise<RunHealthSnapshot> => ipcRenderer.invoke(IPC.INTEL_GET_HEALTH),
  getBatchHealth: (projectId: string, batchId?: string): Promise<BatchHealthSummary | null> =>
    ipcRenderer.invoke(IPC.INTEL_GET_BATCH_HEALTH, projectId, batchId),


  listSchedules: () => ipcRenderer.invoke(IPC.SCHEDULER_LIST),
  saveSchedule: (cfg: Omit<ScheduleConfig, 'id'> & { id?: string }) => ipcRenderer.invoke(IPC.SCHEDULER_SAVE, cfg),
  deleteSchedule: (id: string) => ipcRenderer.invoke(IPC.SCHEDULER_DELETE, id),

  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_GET),
  saveSettings: (settings: AppSettings): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_SAVE, settings),
  saveApiKey: (key: string, provider?: string): Promise<AppSettings> =>
    ipcRenderer.invoke(IPC.SETTINGS_SAVE_API_KEY, key, provider),
  testAiConnection: (): Promise<AiConnectionTest> => ipcRenderer.invoke(IPC.SETTINGS_TEST_AI),
  listProviderModels: (provider?: string, baseUrl?: string): Promise<AiModelCatalog> =>
    ipcRenderer.invoke(IPC.SETTINGS_LIST_MODELS, provider, baseUrl),
  getCredentialStatus: (provider?: string): Promise<AiCredentialStatus> =>
    ipcRenderer.invoke(IPC.SETTINGS_CREDENTIAL_STATUS, provider),
  clearCredential: (provider?: string): Promise<AiCredentialStatus> =>
    ipcRenderer.invoke(IPC.SETTINGS_CLEAR_CREDENTIAL, provider),
  getStorageInfo: (): Promise<{ userDataPath: string; databasePath: string; credentialsPath: string; databaseFile: string }> =>
    ipcRenderer.invoke(IPC.SETTINGS_STORAGE_INFO),
  listAiProfiles: (): Promise<AiProfile[]> => ipcRenderer.invoke(IPC.SETTINGS_PROFILES_LIST),
  saveAiProfile: (profile: AiProfileInput): Promise<AiProfile> => ipcRenderer.invoke(IPC.SETTINGS_PROFILE_SAVE, profile),
  activateAiProfile: (profileId: string): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_PROFILE_ACTIVATE, profileId),
  deleteAiProfile: (profileId: string): Promise<AiProfile[]> => ipcRenderer.invoke(IPC.SETTINGS_PROFILE_DELETE, profileId),
  testAiProfile: (profileId: string): Promise<AiConnectionTest> => ipcRenderer.invoke(IPC.SETTINGS_PROFILE_TEST, profileId),
  cleanOldArtifacts: (): Promise<ArtifactRetentionResult> => ipcRenderer.invoke(IPC.SETTINGS_CLEAN_ARTIFACTS),
};

contextBridge.exposeInMainWorld('pwControlCenter', controlCenterAPI);
export type ControlCenterAPI = typeof controlCenterAPI;
