export const IPC = {
  PROJECT_BROWSE_DIR: 'project:browse-dir',
  PROJECT_IMPORT: 'project:import',
  PROJECT_IMPORT_FROM_GIT: 'project:import-from-git',
  PROJECT_LIST: 'project:list',
  PROJECT_DELETE: 'project:delete',
  PROJECT_RESCAN: 'project:rescan',

  TESTS_GET_TREE: 'tests:get-tree',
  TESTS_LIST: 'tests:list',
  TESTS_WATCH_START: 'tests:watch-start',
  TESTS_CHANGED_EVENT: 'tests:changed-event',
  TESTS_GET_STEPS: 'tests:get-steps',

  EXEC_START: 'exec:start',
  EXEC_STOP: 'exec:stop',
  EXEC_RERUN_FAILED: 'exec:rerun-failed',
  EXEC_ACTIVE_STATUS: 'exec:active-status',
  EXEC_LOG_EVENT: 'exec:log-event',
  EXEC_PROGRESS_EVENT: 'exec:progress-event',
  EXEC_COMPLETED_EVENT: 'exec:completed-event',
  EXEC_STARTED_EVENT: 'exec:started-event',

  HISTORY_LIST_BATCHES: 'history:list-batches',
  HISTORY_GET_RESULTS: 'history:get-results',
  HISTORY_COMPARE_BATCHES: 'history:compare-batches',
  HISTORY_DELETE_BATCH: 'history:delete-batch',
  REPORT_OPEN_BROWSER: 'report:open-browser',
  REPORT_EXPORT_ZIP: 'report:export-zip',
  REPORT_START_HOSTING: 'report:start-hosting',
  REPORT_REVEAL_IN_FOLDER: 'report:reveal-in-folder',

  ARTIFACTS_LIST: 'artifacts:list',
  ARTIFACTS_PREVIEW: 'artifacts:preview',
  ARTIFACTS_OPEN: 'artifacts:open',
  ARTIFACTS_REVEAL: 'artifacts:reveal',

  FAILURE_ANALYZE_BATCH: 'failure:analyze-batch',
  FAILURE_LIST: 'failure:list',
  FAILURE_SCOPE: 'failure:scope',
  FAILURE_RECLASSIFY: 'failure:reclassify',
  HEALING_GENERATE: 'healing:generate',
  HEALING_VALIDATE: 'healing:validate',
  HEALING_APPROVE_APPLY: 'healing:approve-apply',
  HEALING_REJECT: 'healing:reject',
  HEALING_ROLLBACK: 'healing:rollback',
  HEALING_LIST: 'healing:list',
  HEALING_RUN_HEADED: 'healing:run-headed',
  HEALING_PROGRESS_EVENT: 'healing:progress-event',

  INTEL_FLAKY_TESTS: 'intel:flaky-tests',
  INTEL_CROSS_BROWSER: 'intel:cross-browser',
  INTEL_GET_HEALTH: 'intel:get-health',
  INTEL_GET_BATCH_HEALTH: 'intel:get-batch-health',
  AUDIT_RUN: 'audit:run',
  AUDIT_GET: 'audit:get',
  AUDIT_APPLY_FIX: 'audit:apply-fix',
  AUDIT_APPLY_ALL: 'audit:apply-all-safe',
  AUDIT_ROLLBACK: 'audit:rollback',
  AUDIT_EXPORT: 'audit:export',
  INTEL_DUPLICATES: 'intel:duplicates',
  INTEL_AI_SUMMARY: 'intel:ai-summary',

  SCHEDULER_LIST: 'scheduler:list',
  SCHEDULER_SAVE: 'scheduler:save',
  SCHEDULER_DELETE: 'scheduler:delete',
  SCHEDULER_TOGGLE: 'scheduler:toggle',

  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',
  SETTINGS_SAVE_API_KEY: 'settings:save-api-key',
  /** Connection probe against the configured provider (Settings → Test Connection). */
  SETTINGS_TEST_AI: 'settings:test-ai',
  /** Live model catalogue for the hybrid model selector. */
  SETTINGS_LIST_MODELS: 'settings:list-models',
  /** Masked credential status for one provider (raw keys never cross IPC). */
  SETTINGS_CREDENTIAL_STATUS: 'settings:credential-status',
  /** Delete the stored key for one provider. */
  SETTINGS_CLEAR_CREDENTIAL: 'settings:clear-credential',
  /** Where settings/credentials are persisted (userData paths). */
  SETTINGS_STORAGE_INFO: 'settings:storage-info',
  SETTINGS_PROFILES_LIST: 'settings:profiles-list',
  SETTINGS_PROFILE_SAVE: 'settings:profile-save',
  SETTINGS_PROFILE_ACTIVATE: 'settings:profile-activate',
  SETTINGS_PROFILE_DELETE: 'settings:profile-delete',
  SETTINGS_PROFILE_TEST: 'settings:profile-test',
  SETTINGS_CLEAN_ARTIFACTS: 'settings:clean-artifacts',
  SETTINGS_HAS_GIT_TOKEN: 'settings:has-git-token',

  // Deterministic Flow & Impact Studio (zero AI)
  FLOW_LIST_PAGE_OBJECTS: 'flow:list-page-objects',
  FLOW_LIST_SPECS: 'flow:list-specs',
  FLOW_ANALYZE_IMPACT: 'flow:analyze-impact',
  FLOW_GENERATE_SCRIPT: 'flow:generate-script',
  FLOW_APPLY_CHANGES: 'flow:apply-changes',

  // PACC multi-agent orchestrator (markdown contracts)
  AGENT_HUB: 'agent:hub',
  AGENT_GET_CONTRACT: 'agent:get-contract',
  AGENT_SAVE_CONTRACT: 'agent:save-contract',
  AGENT_SAVE_CONFIG: 'agent:save-config',
  /** Global engine + resolved per-agent configs (inheritance applied). */
  AGENT_GET_CONFIGS: 'agent:get-configs',
  /** Save/clear one agent's model override ('inherit' resets to global settings). */
  AGENT_SAVE_OVERRIDE: 'agent:save-override',
  AGENT_RUN: 'agent:run',
  AGENT_RUN_WORKFLOW: 'agent:run-workflow',
  AGENT_ABORT: 'agent:abort',
  AGENT_CANCEL: 'agent:cancel',
  AGENT_UPGRADE_ALL_CONTRACTS: 'agent:upgrade-all-contracts',
  AGENT_RESET_CONTRACT: 'agent:reset-contract',
  AGENT_APPROVE: 'agent:approve',
  AGENT_REJECT: 'agent:reject',
  /** Copy a generated healer PDF or PDF+HTML ZIP to a user-selected download location. */
  AGENT_HEALING_DOWNLOAD: 'agent:healing-download',
  /** Open the latest execution HTML report associated with the healer result. */
  AGENT_HEALING_OPEN_HTML: 'agent:healing-open-html',
  AGENT_PROGRESS_EVENT: 'agent:progress-event',
  AGENT_STREAM_EVENT: 'agent:stream-event',

  // Public HTTPS tunnel (Cloudflare quick tunnel / ngrok) for the 17890 bridge.
  SHARE_START: 'share:start',
  SHARE_STOP: 'share:stop',
  SHARE_STATUS: 'share:status',

} as const;
