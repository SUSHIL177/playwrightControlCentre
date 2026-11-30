import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipcChannels';
import {
  AppSettings,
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
  RuntimeHealingEvent,
  SyncHealedLocatorResult,
  ScheduleConfig,
  TerminalLogChunk,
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

  listRuntimeHealingEvents: (projectId: string, limit?: number): Promise<RuntimeHealingEvent[]> =>
    ipcRenderer.invoke(IPC.RUNTIME_HEALING_LIST, projectId, limit),
  syncHealedLocatorToCode: (eventId: string): Promise<SyncHealedLocatorResult> =>
    ipcRenderer.invoke(IPC.RUNTIME_HEALING_SYNC_SOURCE, eventId),
  onRuntimeHealEvent: (cb: (evt: RuntimeHealingEvent) => void) => {
    const listener = (_: unknown, evt: RuntimeHealingEvent) => cb(evt);
    ipcRenderer.on(IPC.RUNTIME_HEAL_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.RUNTIME_HEAL_EVENT, listener);
    };
  },

  listSchedules: () => ipcRenderer.invoke(IPC.SCHEDULER_LIST),
  saveSchedule: (cfg: Omit<ScheduleConfig, 'id'> & { id?: string }) => ipcRenderer.invoke(IPC.SCHEDULER_SAVE, cfg),
  deleteSchedule: (id: string) => ipcRenderer.invoke(IPC.SCHEDULER_DELETE, id),

  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_GET),
  saveSettings: (settings: AppSettings): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_SAVE, settings),
  saveApiKey: (key: string): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_SAVE_API_KEY, key),
};

contextBridge.exposeInMainWorld('pwControlCenter', controlCenterAPI);
export type ControlCenterAPI = typeof controlCenterAPI;
