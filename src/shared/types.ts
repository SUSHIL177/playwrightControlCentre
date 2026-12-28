export type NavRoute =
  | 'dashboard'
  | 'projects'
  | 'explorer'
  | 'artifacts'
  | 'execution'
  | 'terminal'
  | 'failures'
  | 'healing'
  | 'flaky'
  | 'cross-browser'
  | 'code-audit'
  | 'scheduler'
  | 'reports'
  | 'history'
  | 'settings'
  | 'team'
  | 'flow-builder'
  | 'agent-hub';

export type BrowserType = 'chromium' | 'firefox' | 'webkit';
export type TestStatus = 'passed' | 'failed' | 'skipped' | 'timedOut' | 'flaky' | 'running' | 'pending';
export type FailureCategory =
  | 'Application Defect'
  | 'Locator Issue'
  | 'Automation Script Issue'
  | 'Timeout Issue'
  | 'Synchronization Issue'
  | 'Test Data Issue'
  | 'Environment & Infrastructure Issue'
  | 'Unknown';

export type DefectClassification =
  | 'Confirmed application defect'
  | 'Suspected application defect'
  | 'Automation defect'
  | 'Environment issue'
  | 'Test data issue'
  | 'Unknown cause';

export interface ProjectConfig {
  id: string;
  name: string;
  rootPath: string;
  configPath: string | null;
  testDir: string;
  playwrightVersion: string;
  nodeVersion: string;
  browsersInstalled: BrowserType[];
  projectsConfigured: string[];
  reporters: string[];
  npmScripts: Record<string, string>;
  hasTsConfig: boolean;
  validationStatus: 'valid' | 'warning' | 'invalid';
  validationMessages: string[];
  createdAt: string;
  lastScannedAt: string;
}

export interface DiscoveredTest {
  id: string;
  projectId: string;
  title: string;
  fullTitle: string;
  suitePath: string[];
  filePath: string;
  relativePath: string;
  folderPath: string;
  line: number;
  column: number;
  tags: string[];
  annotations: Array<{ type: string; description?: string }>;
  projectName: string;
  lastStatus?: TestStatus;
  lastDurationMs?: number;
  retryCount?: number;
}

export interface FolderNode {
  name: string;
  relativePath: string;
  fullPath: string;
  testCount: number;
  children: FolderNode[];
  specs: SpecFileNode[];
}

export interface SpecFileNode {
  name: string;
  relativePath: string;
  fullPath: string;
  testCount: number;
  tests: DiscoveredTest[];
}

export interface ExecutionOptions {
  projectId: string;
  mode: 'full' | 'folder' | 'spec' | 'tests' | 'tag' | 'failed' | 'smoke';
  targetPaths?: string[];
  testIds?: string[];
  grepPattern?: string;
  tag?: string;
  browsers: BrowserType[];
  pwProjects?: string[];
  headed: boolean;
  workers?: number;
  retries?: number;
  timeoutMs?: number;
  environment?: string;
  description?: string;
  parentExecutionId?: string;
}

export interface ExecutionBatch {
  id: string;
  projectId: string;
  description: string;
  mode: string;
  environment: string;
  browsers: BrowserType[];
  tag?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  totalTests: number;
  passed: number;
  failed: number;
  skipped: number;
  timedOut: number;
  flaky: number;
  startTime: string;
  endTime?: string;
  durationMs: number;
  htmlReportPath: string;
  jsonReportPath: string;
  /** Effective worker count for THIS run (requested flag, or the Playwright default when auto). */
  workers?: number | null;
  /** Where workers came from: 'requested' (run setting / --workers=N) or 'auto' (Playwright default ≈ 50% of cores). */
  workersSource?: 'requested' | 'auto' | null;
}

export interface TestExecutionResult {
  id: string;
  executionId: string;
  projectId: string;
  testId: string;
  testTitle: string;
  fullTitle: string;
  filePath: string;
  folderPath: string;
  browser: string;
  status: TestStatus;
  durationMs: number;
  retry: number;
  errorMessage?: string;
  stackTrace?: string;
  screenshotPath?: string;
  videoPath?: string;
  tracePath?: string;
  timestamp: string;
}

export interface FailureAnalysisRecord {
  id: string;
  resultId: string;
  executionId: string;
  projectId: string;
  testTitle: string;
  filePath: string;
  folderPath: string;
  browser: string;
  environment: string;
  errorMessage: string;
  stackTrace: string;
  screenshotPath?: string;
  tracePath?: string;
  category: FailureCategory;
  classification: DefectClassification;
  probableRootCause: string;
  confidence: number;
  evidence: string[];
  recommendedAction: string;
  healingEligible: boolean;
  manuallyReclassified: boolean;
  createdAt: string;
}

export interface HealingProposal {
  id: string;
  failureId: string;
  projectId: string;
  testTitle: string;
  targetFilePath: string;
  originalCode: string;
  proposedCode: string;
  explanation: string;
  confidence: number;
  validationStatus: 'pending' | 'validated_pass' | 'validated_fail';
  validationLog?: string;
  status: 'pending' | 'approved' | 'rejected' | 'rolled_back';
  backupFilePath?: string;
  createdAt: string;
  appliedAt?: string;
}

export interface FlakyTestMetric {
  testId: string;
  testTitle: string;
  folderPath: string;
  filePath: string;
  totalRuns: number;
  passCount: number;
  failCount: number;
  retryCount: number;
  flakinessRate: number;
  lastFailureDate: string;
  commonReason: string;
  browsersAffected: string[];
  trend: 'newly_flaky' | 'consistently_flaky' | 'stabilized';
}

export interface ScheduleConfig {
  id: string;
  projectId: string;
  name: string;
  cronExpression: string;
  frequencyLabel: string;
  environment: string;
  browsers: BrowserType[];
  mode: 'full' | 'smoke' | 'tag';
  tag?: string;
  workers: number;
  headed: boolean;
  enabled: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  webhookUrl?: string;
  notifyEmail?: string;
}

/**
 * Every provider PACC can talk to.
 *  - `gemini`            Google Generative Language API
 *  - `openai-compatible` any gateway speaking the OpenAI `/chat/completions` dialect
 *                        (OpenRouter, Groq, NVIDIA NIM, Mistral, GitHub Models, custom)
 *  - `ollama`            local Ollama server (also OpenAI-compatible)
 *  - `heuristic_offline` no network calls at all
 */
export type AIProviderId = 'gemini' | 'openai-compatible' | 'ollama' | 'heuristic_offline';

export interface AIProviderSettings {
  provider: AIProviderId;
  apiKeyConfigured: boolean;
  model: string;
  /** Canonical Base URL (e.g. `https://openrouter.ai/api/v1`). Empty → provider default. */
  baseUrl: string;
  /** @deprecated legacy alias of `baseUrl`; still honoured when `baseUrl` is empty. */
  endpoint: string;
  analysisEnabled: boolean;
  healingEnabled: boolean;
}

/** Result of `testAiConnection()` — one minimal round-trip to the active provider. */
export interface AiConnectionTest {
  ok: boolean;
  message: string;
  latencyMs: number;
  provider: AIProviderId;
  /** Model that was requested. */
  model: string;
  /** Model the gateway actually served (OpenRouter/OpenAI report it in the response body). */
  resolvedModel?: string;
  /** Endpoint actually called (empty for the offline engine). */
  baseUrl: string;
  /** HTTP status of the test request when one was made. */
  status?: number;
  testedAt: string;
}

/** Masked status of the stored API key for one provider — the raw key never crosses IPC. */
export interface AiCredentialStatus {
  provider: AIProviderId;
  hasKey: boolean;
  /** e.g. `sk-or-••••••••89ab`; empty when nothing is stored. */
  maskedHint: string;
  /** `<userData>/credentials.enc.json` */
  storagePath: string;
  /** `<userData>` — where settings + credentials live. */
  userDataPath: string;
  updatedAt?: string;
  /** safeStorage (OS keychain) or the encrypted AES-256-GCM fallback. */
  scheme?: 'safeStorage' | 'aes-256-gcm';
}

/** Live model catalogue for the hybrid model selector. */
export interface AiModelOption {
  id: string;
  /** True for OpenRouter `:free` variants (sorted to the top). */
  free?: boolean;
  label?: string;
  contextLength?: number;
}

export interface AiModelCatalog {
  provider: AIProviderId;
  baseUrl: string;
  models: AiModelOption[];
  /** Curated fallback was used instead of a live catalogue. */
  fallback?: boolean;
  /** Human-readable reason the live fetch failed (catalogue may still contain fallbacks). */
  warning?: string;
  fetchedAt: string;
  source: 'live' | 'curated' | 'unavailable';
}

export interface AppSettings {
  defaultProjectId: string;
  defaultBrowser: BrowserType;
  defaultEnvironment: string;
  defaultHeaded: boolean;
  defaultWorkers: number;
  defaultRetries: number;
  reportRetentionDays: number;
  /** Keep this many recent execution artifacts, healer reports, and backup snapshots. */
  artifactRetentionCount: number;
  flakyMinRuns: number;
  theme: 'dark' | 'light';
  /** Per-attempt budget for configured LLM requests; retryable failures get one more attempt. */
  aiTimeoutMs: number;
  ai: AIProviderSettings;
  /** Active saved profile. Empty/absent is accepted for older renderer payloads. */
  activeAiProfileId?: string;
  /**
   * Mirror of `ai.baseUrl` kept at the top level for API compatibility.
   * `SettingsService` always derives it from `ai.baseUrl` on read and folds it back on write,
   * so the two can never disagree — `ai.baseUrl` is the single source of truth.
   */
  aiBaseUrl?: string;
}

/** Safe saved-profile view. Raw API keys are never returned by any profile RPC. */
export interface AiProfile {
  id: string;
  name: string;
  provider: AIProviderId;
  model: string;
  baseUrl: string;
  active: boolean;
  fallback: boolean;
  hasApiKey: boolean;
  maskedKeyHint: string;
  createdAt: string;
  updatedAt: string;
}

/** Profile write contract; `apiKey` is accepted only on input and is never echoed back. */
export interface AiProfileInput {
  id?: string;
  name: string;
  provider: AIProviderId | string;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  fallback?: boolean;
}

export interface ArtifactRetentionResult {
  retentionCount: number;
  deletedExecutionDirectories: number;
  deletedHealingReports: number;
  deletedBackupSnapshots: number;
  errors: string[];
}

export interface GitImportRequest {
  url: string;
  /** HTTPS personal access token — used for this clone only, never stored unless rememberToken is set. */
  token?: string;
  branch?: string;
  /** Persist the token (encrypted) as this instance's git import token. */
  rememberToken?: boolean;
  /** Use the instance's saved token instead of req.token. */
  useSavedToken?: boolean;
}

export interface TerminalLogChunk {
  executionId: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
  timestamp: string;
}

/** A buffered copy of a terminal chunk for post-hoc replay — identical shape to TerminalLogChunk. */
export type ExecutionLogEntry = TerminalLogChunk;

/** Live progress line emitted while a self-heal operation runs (streamed to the UI). */
export interface HealingProgressEvent {
  /** Present once a proposal exists (undefined for batch-level markers). */
  proposalId?: string;
  failureId?: string;
  phase:
    | 'analyze'
    | 'generate'
    | 'write'
    | 'spawn'
    | 'output'
    | 'restore'
    | 'approve'
    | 'rollback'
    | 'headed'
    | 'done'
    | 'error';
  /** Human-readable step description, or a raw output line when stream is stdout/stderr. */
  message: string;
  stream?: 'stdout' | 'stderr' | 'system';
  timestamp: string;
}

export type ArtifactKind = 'text' | 'image' | 'video' | 'archive' | 'pdf' | 'other';

export interface ArtifactFile {
  name: string;
  /** Forward-slash path relative to the project root. */
  relativePath: string;
  /** Forward-slash directory portion of relativePath ('.' for root files). */
  folderPath: string;
  extension: string;
  sizeBytes: number;
  modifiedAt: string;
  absolutePath: string;
  kind: ArtifactKind;
}

export interface ArtifactPreview {
  relativePath: string;
  contentType: 'text' | 'image';
  /** Present for contentType === 'text'. */
  text?: string;
  /** Present for contentType === 'image' — base64 data URL. */
  dataUrl?: string;
  truncated: boolean;
}

/** Live system-health snapshot (host CPU/memory) taken on demand. */
export interface RunHealthSnapshot {
  /** Busy CPU percent (0–100), null until a delta sample exists. */
  cpuPercent: number | null;
  memUsedMb: number;
  memTotalMb: number;
  memPercent: number;
  /** 1-minute load average (0 on platforms without loadavg). */
  load1: number;
  timestamp: string;
}

/** Persisted per-batch health summary (aggregate of samples taken while the batch ran). */
export interface BatchHealthSummary {
  batchId: string;
  samples: number;
  cpuAvgPercent: number | null;
  cpuPeakPercent: number | null;
  memAvgMb: number | null;
  memPeakMb: number | null;
  memTotalMb: number;
  load1Peak: number;
  startedAt: string;
  endedAt: string;
}


/* ── Framework & Code Quality Auditor ─────────────────────────────────────── */
export type AuditCategory = 'pom' | 'locators' | 'sync' | 'structure' | 'config' | 'typescript';
export type AuditSeverity = 'critical' | 'high' | 'medium' | 'low';
export type AuditFindingStatus = 'open' | 'applied' | 'rolledback';

/**
 * One file the finding wants to touch. `create`/`modify`.
 * - `originalCode` / `proposedCode`: full file contents at audit time — used for the
 *   side-by-side diff view and as a rollback record.
 * - `edits` (modify only): literal before→after pairs applied against the CURRENT file
 *   at apply time (replace-all per pair). Lets sibling findings in the same file apply
 *   independently without clobbering each other.
 * - When the user edits `proposedCode` in the UI before applying, the edited text is
 *   written wholesale instead of `edits`.
 */
export interface AuditFileChange {
  /** Path relative to the project root (forward slashes). */
  targetRelativePath: string;
  action: 'modify' | 'create';
  originalCode: string;
  proposedCode: string;
  diffExplanation: string;
  edits?: Array<{ before: string; after: string }>;
}

export interface AuditImpactBadge {
  /** e.g. "+40%" — estimated stability gain. */
  stability: string;
  /** e.g. "-50%" — estimated maintenance effort reduction. */
  maintenance: string;
  /** e.g. "+2.5s" — estimated per-run time gain. */
  speed: string;
}

export interface AuditFinding {
  id: string;
  /** Stable rule identifier, e.g. 'pom-raw-locator-in-spec'. */
  ruleId: string;
  category: AuditCategory;
  severity: AuditSeverity;
  title: string;
  detail: string;
  /** Quantified, concrete explanation of what improves if applied. */
  impactSummary: string;
  /** Project-relative file the finding is about (if file-scoped). */
  file?: string;
  line?: number;
  isAutoFixable: boolean;
  status: AuditFindingStatus;
  fileChanges: AuditFileChange[];
  /** Advisory guidance (non-fixable findings). */
  recommendation?: string;
  /** Non-code card: what the project does today. */
  currentState?: string;
  /** Non-code card: the recommended best practice. */
  recommendedPractice?: string;
  /** Non-code card: ordered remediation steps. */
  actionChecklist?: string[];
  /** Non-code card: quantified expected impact. */
  impactBadge?: AuditImpactBadge;
  appliedAt?: string;
  /** Directory inside the project root holding the pre-apply backups. */
  backupDir?: string;
  /** True when a configured LLM refined the proposed refactor (otherwise deterministic). */
  aiEnriched?: boolean;
}

export interface FrameworkAuditReport {
  projectId: string;
  generatedAt: string;
  /** 0–100. Starts at 100; each finding deducts by severity. */
  healthScore: number;
  categoryScores: Record<AuditCategory, number>;
  summary: {
    total: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    autoFixable: number;
    applied: number;
    open: number;
  };
  findings: AuditFinding[];
}

export interface ApplyAuditFixRequest {
  projectId: string;
  findingId: string;
  /** Per-change overrides captured from the editable diff view. */
  editedChanges?: Array<{ index: number; proposedCode: string }>;
}
export interface ApplyAuditFixResult {
  ok: boolean;
  message: string;
  appliedFiles?: string[];
}
export interface ApplyAllAuditFixesResult {
  ok: boolean;
  applied: number;
  failed: Array<{ findingId: string; title: string; message: string }>;
  message: string;
}
export interface RollbackAuditFixResult {
  ok: boolean;
  message: string;
}
export interface ExportAuditResult {
  ok: boolean;
  message: string;
  filePath?: string;
  cancelled?: boolean;
  /** Browser mode: the renderer should build a Blob and trigger a download. */
  browserDownload?: boolean;
  content?: string;
  fileName?: string;
}

/** Result of a full project re-scan (metadata + test re-discovery). */
export interface ProjectRescanResult {
  project: ProjectConfig;
  /** Number of tests re-discovered across the whole test directory. */
  testCount: number;
  /** Number of distinct spec files those tests live in. */
  specCount: number;
}

/** Public HTTPS tunnel status for the 17890 bridge (cloudflared / ngrok). */
export interface PublicShareStatus {
  active: boolean;
  /** The public https URL when the tunnel is up, else null. */
  publicUrl: string | null;
  /** Always the loopback origin the tunnel points at. */
  localUrl: string;
  /** Which tunnel CLI is driving the share. */
  provider?: 'cloudflared' | 'ngrok';
  /** Human-readable failure reason when the tunnel could not start or died. */
  error?: string;
}

/* ══════════════════════════════════════════════════════════════════════════
 * Failure Intelligence — latest-execution scope
 * Failure Intelligence is STRICTLY bound to the newest execution batch for a
 * project: stale failures from earlier runs are never shown.
 * ══════════════════════════════════════════════════════════════════════════ */
export interface LatestBatchSummary {
  id: string;
  startTime: string;
  status: ExecutionBatch['status'];
  totalTests: number;
  passed: number;
  failed: number;
  description: string;
}

export interface FailureScope {
  projectId: string;
  latestBatch: LatestBatchSummary | null;
  failures: FailureAnalysisRecord[];
}

/* ══════════════════════════════════════════════════════════════════════════
 * Deterministic Flow Impact Analyzer & POM Script Builder
 * 100% deterministic — TypeScript/regex parsing + structured templates only.
 * No LLM, no AI provider, no sampling: identical input ⇒ identical output.
 * ══════════════════════════════════════════════════════════════════════════ */
export type FlowChangeType = 'flow_modified' | 'new_feature' | 'defect_fix';

export interface FlowImpactRequest {
  projectId: string;
  changeType: FlowChangeType;
  /** Route (e.g. `/checkout`) or module / Page Object class (e.g. `PaymentPage`). */
  targetRouteOrModule: string;
  /** Method or selector that changed, e.g. `submitOrder` or `button[name="Pay Now"]`. */
  affectedActionOrSelector?: string;
  /** Free-text notes — documentation / PR summary only, never parsed for decisions. */
  description?: string;
}

export interface ImpactedPageObject {
  relativePath: string;
  className: string;
  line: number;
  matchedSymbols: string[];
  routes: string[];
  reason: string;
}

export interface ImpactedTest {
  relativePath: string;
  testTitle: string;
  line: number;
  tags: string[];
  projectName?: string | null;
  reason: string;
}

export interface FlowImpactScanSummary {
  pageObjects: number;
  fixtures: number;
  specFiles: number;
  tests: number;
  routes: number;
  symbols: number;
}

export interface FlowImpactResult {
  projectId: string;
  changeType: FlowChangeType;
  target: string;
  analyzedAt: string;
  impactedPageObjects: ImpactedPageObject[];
  impactedTests: ImpactedTest[];
  /** `npx playwright test <specs>` — empty when nothing matched. */
  recommendedCommand: string;
  recommendedSpecPaths: string[];
  recommendedTags: string[];
  scanSummary: FlowImpactScanSummary;
  /** Deterministic, human-readable rationale lines (why each match exists). */
  notes: string[];
  deterministic: true;
}

export type FlowStepType =
  | 'navigate'
  | 'fill'
  | 'click'
  | 'select'
  | 'assert_visible'
  | 'assert_text'
  | 'assert_url';

export type LocatorKind = 'role' | 'label' | 'testId' | 'placeholder' | 'text';

export interface FlowStep {
  id: string;
  type: FlowStepType;
  locatorKind?: LocatorKind;
  /** ARIA role for `locatorKind === 'role'` (button, link, heading, textbox, combobox…). */
  role?: string;
  /** Target name / label / testId / text / URL — depending on the step type. */
  target: string;
  /** Input value or expected value (unused for pure clicks / visibility checks). */
  value?: string;
  /** Page Object class this step belongs to (auto-suggested from `pages/`). */
  pageObjectClass?: string;
}

export interface GeneratedFileChange {
  /** Project-relative path with forward slashes. */
  relativePath: string;
  action: 'create' | 'modify';
  originalCode: string;
  proposedCode: string;
  /** Literal before→after insertions (modify only) — applied against the live file. */
  edits?: Array<{ before: string; after: string }>;
  explanation: string;
  unifiedDiff: string;
}

export interface FlowGenerationRequest {
  projectId: string;
  mode: 'new_script' | 'update_existing';
  /** PascalCase feature name, e.g. `Checkout` → `CheckoutPage` / `checkout.spec.ts`. */
  featureName: string;
  testTitle?: string;
  tags?: string[];
  steps: FlowStep[];
  /** update_existing: target POM + spec (project-relative). */
  pageObjectRelativePath?: string;
  specRelativePath?: string;
}

export interface FlowGenerationResult {
  mode: 'new_script' | 'update_existing';
  pageObjectClass: string;
  files: GeneratedFileChange[];
  warnings: string[];
  deterministic: true;
}

export interface FlowApplyRequest {
  projectId: string;
  files: Array<{
    relativePath: string;
    action: 'create' | 'modify';
    proposedCode: string;
    /** Optional literal insertions applied against the live file instead of a wholesale write. */
    edits?: Array<{ before: string; after: string }>;
  }>;
}

export interface FlowApplyResult {
  ok: boolean;
  message: string;
  appliedFiles: string[];
  backupDir?: string;
}

/* ══════════════════════════════════════════════════════════════════════════
 * PACC multi-agent orchestrator (markdown contracts in `.pacc/agents/*.md`)
 * ══════════════════════════════════════════════════════════════════════════ */
export type AgentRole =
  | 'explorer'
  | 'analyst'
  | 'planner'
  | 'generator'
  | 'reviewer'
  | 'triager'
  | 'healer'
  | 'optimizer';

export type AgentProvider = 'gemini' | 'openai-compatible' | 'ollama' | 'heuristic_offline';

export interface AgentRoleConfig {
  role: AgentRole;
  provider: AgentProvider;
  model: string;
  endpoint?: string;
}

/** Per-agent override. Every field defaults to `'inherit'` → global AI settings apply. */
export interface AgentModelOverride {
  /** `'inherit'` (or omitted) uses the global provider. */
  provider?: AgentProvider | 'inherit';
  /** `'inherit'` (or omitted) uses the global model. */
  model?: string;
  /** Optional Base URL override; omit to inherit `aiBaseUrl`. */
  endpoint?: string;
}

/** A role's resolved configuration: the override (if any) plus what will really run. */
export interface AgentResolvedConfig {
  role: AgentRole;
  /** true → this agent inherits the global provider/model. */
  inherited: boolean;
  override: AgentModelOverride;
  effectiveProvider: AIProviderId;
  effectiveModel: string;
  effectiveBaseUrl: string;
  /** Provider/model that will actually be used (mirrors the effective values). */
  provider: AgentProvider;
  model: string;
  endpoint?: string;
  /** Values handed to the unified client: `'inherit'` / null means "use the global settings". */
  overriddenProvider: AgentProvider | 'inherit';
  overriddenModel: string | null;
  overriddenBaseUrl: string | null;
  /**
   * Role-appropriate suggestion (fast tier for explorer/triager/analyst/planner/optimizer,
   * frontier tier for generator/reviewer/healer). Offered in the override picker — never
   * applied unless the user chooses it.
   */
  suggestedModel: string;
}

/** Compact summary of the global engine the hub inherits from. */
export interface AgentEngineSummary {
  provider: AIProviderId;
  model: string;
  baseUrl: string;
  hasCredential: boolean;
  llmAvailable: boolean;
}

export interface AgentConfigsPayload {
  globalAi: AgentEngineSummary;
  configs: Record<string, AgentResolvedConfig>;
}

export type HealerVerdict = 'automation_healed' | 'application_defect' | 'mixed';
export type HealerClassification = 'automation_script_issue' | 'application_defect';
export type HealerIssueType = 'stale_locator' | 'strict_mode_collision' | 'timing_sync' | 'navigation_state' | 'other' | null;
export type HealingValidationStatus = 'PASSED' | 'FAILED_ROLLED_BACK' | 'NOT_APPLIED' | 'NOT_RUN';

/** One strict healer analysis case, enriched with PACC's validation/apply result. */
export interface AgentHealingCase {
  testTitle: string;
  specFile: string;
  classification: HealerClassification;
  /** For automation_script_issue, classify the failure using the forensic decision matrix. */
  issueType: HealerIssueType;
  rootCause: string;
  applicationDefectDetails: string | null;
  /** Optional Jira fields from the classifier, enriched with exact run evidence server-side. */
  subtype?: string;
  exactEvidence?: string;
  expectedBehavior?: string;
  actualBehavior?: string;
  targetFile: string;
  originalSnippet: string;
  replacementSnippet: string;
  explanation: string;
  codeUpdatedInProject?: boolean;
  validationStatus?: HealingValidationStatus;
  validationDurationMs?: number;
  validationLog?: string;
  backupFilePath?: string;
}

/** Strict LLM response plus deterministic validation and report metadata. */
export interface AgentSelfCritique {
  passed: boolean;
  checks: string[];
  issuesFound: string[];
  correctionsMade: string[];
}

export interface AgentHealingOutput {
  batchId: string;
  overallVerdict: HealerVerdict;
  summary: string;
  confidence: number;
  selfCritique: AgentSelfCritique;
  cases: AgentHealingCase[];
  /** Grounded latest-execution evidence included in the healer prompt/report. */
  batchMetadata?: Record<string, unknown> | null;
  failedTests?: Array<Record<string, unknown>>;
  reportArtifacts?: HealingReportArtifactSummary;
  reportError?: string;
}

export interface HealingReportArtifactSummary {
  agentRunId: string;
  batchId: string;
  pdfFileName: string;
  bundleFileName: string;
  htmlReportAvailable: boolean;
  generatedAt: string;
}

export type HealingReportKind = 'pdf' | 'bundle';

export interface AgentContractSummary {
  role: AgentRole;
  title: string;
  /** `.pacc/agents/<role>.md` (project-relative). */
  relativePath: string;
}

export interface AgentContract extends AgentContractSummary {
  absolutePath: string;
  /** Loaded only after the user opens a contract. */
  markdown: string;
  /** Parsed `## Section` → body. */
  sections: Record<string, string>;
  learnedRules: string[];
  config: AgentRoleConfig;
}

export type AgentStepStatus = 'pending' | 'running' | 'done' | 'error' | 'cancelled';

export interface AgentRunStep {
  index: number;
  role: AgentRole;
  title: string;
  status: AgentStepStatus;
  startedAt?: string;
  finishedAt?: string;
  summary: string;
  confidence?: number;
  /** Parsed structured output (Output JSON Schema). */
  output?: unknown;
  fileChanges?: GeneratedFileChange[];
  provider?: AgentProvider;
  model?: string;
  error?: string;
}

export type AgentRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'awaiting_approval' | 'applied' | 'rejected';

export type AgentPipelineStageId = 'grounding' | 'reasoning' | 'self_critique' | 'verification' | 'report';
export type AgentPipelineStageStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled';

export interface AgentPipelineStageSnapshot {
  id: AgentPipelineStageId;
  status: AgentPipelineStageStatus;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  message?: string;
}

export type AgentMissionStageId = 'inspect' | 'diagnose' | 'patch' | 'validate' | 'report';
export type AgentMissionStageStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled';

export interface AgentMissionStageSnapshot {
  id: AgentMissionStageId;
  status: AgentMissionStageStatus;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  message?: string;
}

export interface AgentRunResult {
  runId: string;
  projectId: string;
  kind: 'single' | 'chain';
  roles: AgentRole[];
  steps: AgentRunStep[];
  status: AgentRunStatus;
  startedAt: string;
  finishedAt?: string;
  input: string;
  /** Generic Ground → Reason → Critique → Verify → Report timeline for every run. */
  pipelineStages?: AgentPipelineStageSnapshot[];
  /** Five-stage healer mission timeline, persisted with the run for post-run review. */
  missionStages?: AgentMissionStageSnapshot[];
  appliedFiles?: string[];
  backupDir?: string;
  feedback?: string;
}

export interface AgentTaskRequest {
  projectId: string;
  role: AgentRole;
  input: string;
  targetPaths?: string[];
}

export interface AgentWorkflowRequest {
  projectId: string;
  roles: AgentRole[];
  input: string;
  targetPaths?: string[];
}

export interface AgentDecisionRequest {
  projectId: string;
  runId: string;
  /** Optional per-file override captured from the diff viewer. */
  editedFiles?: Array<{ relativePath: string; proposedCode: string }>;
  /** Rejection feedback — appended to the contract's Learned Project Memory. */
  feedback?: string;
}

export interface AgentDecisionResult {
  ok: boolean;
  message: string;
  appliedFiles: string[];
  backupDir?: string;
  contractUpdated?: boolean;
}

export interface AgentProgressEvent {
  runId: string;
  projectId: string;
  stepIndex: number;
  role: AgentRole;
  phase: 'queued' | 'start' | 'response' | 'step_done' | 'step_error' | 'done' | 'apply' | 'cancelled';
  message: string;
  timestamp: string;
  stageId?: AgentMissionStageId;
  stageStatus?: AgentMissionStageStatus;
  stageStartedAt?: string;
  stageFinishedAt?: string;
  stageDurationMs?: number;
  pipelineStageId?: AgentPipelineStageId;
  pipelineStageStatus?: AgentPipelineStageStatus;
  pipelineStageStartedAt?: string;
  pipelineStageFinishedAt?: string;
  pipelineStageDurationMs?: number;
  /** Validation streams preserve the originating child-process pipe. */
  outputStream?: 'stdout' | 'stderr';
  retryAttempt?: number;
}

/** A provider text delta, emitted as it arrives over the shared event pathways. */
export interface AgentStreamEvent {
  runId: string;
  projectId: string;
  stepIndex: number;
  role: AgentRole;
  chunk: string;
  tokenCount: number;
  elapsedMs: number;
  provider: string;
  model: string;
  attempt: number;
  pipelineStageId?: AgentPipelineStageId;
  timestamp: string;
}

export type AgentEvent = AgentProgressEvent | AgentStreamEvent;

export interface AgentHubState {
  projectId: string;
  /** Role/path metadata only. Contract Markdown is fetched explicitly when opened. */
  contracts: AgentContractSummary[];
  runs: AgentRunResult[];
  /** False when no provider key is configured — agents then run in deterministic offline mode. */
  llmAvailable: boolean;
  /** Global AI engine every agent inherits from (provider · model · base URL). */
  globalAi: AgentEngineSummary;
  /** Resolved per-role configuration (inheritance applied). */
  configs: Record<string, AgentResolvedConfig>;
}
