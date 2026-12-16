import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Pencil,
  Plus,
  Star,
  Zap,
} from 'lucide-react';
import {
  AIProviderId,
  AiConnectionTest,
  AiCredentialStatus,
  AiModelCatalog,
  AiProfile,
  AiProfileInput,
  AppSettings,
  ArtifactRetentionResult,
  FlakyTestMetric,
  ProjectConfig,
  ScheduleConfig,
} from '@shared/types';

/** Shape returned by `getStorageInfo()` — where settings and credentials live. */
interface StorageInfo {
  userDataPath: string;
  databasePath: string;
  credentialsPath: string;
  databaseFile: string;
}

interface AiProfileDraft {
  id?: string;
  name: string;
  provider: AIProviderId;
  model: string;
  baseUrl: string;
  apiKey: string;
  fallback: boolean;
}
import { formatMinutes } from '@shared/format';
import {
  AI_BASE_URL_PRESETS,
  AI_PROVIDER_LABELS,
  DEFAULT_AI_BASE_URLS,
  DEFAULT_AI_MODELS,
  normalizeBaseUrl,
} from '@shared/aiProviders';

export const FlakyAndPerformancePage: React.FC<{
  mode: 'flaky' | 'cross-browser';
  project: ProjectConfig | null;
  /** Bumped by the app whenever an execution batch completes — forces telemetry refetch. */
  refreshKey?: number;
}> = ({ mode, project, refreshKey = 0 }) => {
  const [flakyList, setFlakyList] = useState<FlakyTestMetric[]>([]);
  const [matrix, setMatrix] = useState<any[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!project) return;
    setLoading(true);
    setLoadError(null);
    const request: Promise<any> =
      mode === 'flaky'
        ? window.pwControlCenter.getFlakyTests(project.id)
        : window.pwControlCenter.getCrossBrowserMatrix(project.id);

    request
      .then((data) => {
        if (mode === 'flaky') setFlakyList(Array.isArray(data) ? data : []);
        else setMatrix(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        console.error('[ControlCenter] Failed to load intelligence telemetry:', err);
        setLoadError(err?.message || 'Failed to load telemetry for this project.');
      })
      .finally(() => setLoading(false));
  }, [mode, project, refreshKey]);

  if (!project) return <div className="p-8 text-slate-400">Import a project first.</div>;

  const errorBanner = loadError ? (
    <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs">{loadError}</div>
  ) : null;

  if (mode === 'flaky') {
    return (
      <div className="p-6 space-y-4">
        <h1 className="text-xl font-bold text-white">Flaky Test Intelligence</h1>
        <p className="text-xs text-slate-400">
          Identifies tests exhibiting inconsistent pass/fail or retry behavior across minimum configured runs.
        </p>
        {errorBanner}
        <div className="bg-pw-panel border border-pw-border rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="bg-pw-slate text-slate-400 border-b border-pw-border">
              <tr>
                <th className="p-3">Test Name</th>
                <th className="p-3">Runs</th>
                <th className="p-3">Pass / Fail</th>
                <th className="p-3">Retries</th>
                <th className="p-3">Flakiness %</th>
                <th className="p-3">Trend</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-pw-border/50 pacc-rows">
              {flakyList.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-500">
                    {loading ? 'Loading flaky test telemetry…' : 'No flaky tests detected above threshold yet. Run multiple regression batches to build stability telemetry.'}
                  </td>
                </tr>
              ) : (
                flakyList.map((f) => (
                  <tr key={f.testId}>
                    <td className="p-3 font-medium text-white">{f.testTitle}</td>
                    <td className="p-3">{f.totalRuns}</td>
                    <td className="p-3">
                      <span className="text-emerald-400">{f.passCount}</span> /{' '}
                      <span className="text-rose-400">{f.failCount}</span>
                    </td>
                    <td className="p-3 text-amber-300">{f.retryCount}</td>
                    <td className="p-3 font-bold text-amber-400">{f.flakinessRate}%</td>
                    <td className="p-3 uppercase text-[11px] text-sky-300">{f.trend.replace('_', ' ')}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (mode === 'cross-browser') {
    return (
      <div className="p-6 space-y-4">
        <h1 className="text-xl font-bold text-white">Cross-Browser Execution Matrix</h1>
        {errorBanner}
        <div className="bg-pw-panel border border-pw-border rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="bg-pw-slate text-slate-400 border-b border-pw-border">
              <tr>
                <th className="p-3">Test Case</th>
                <th className="p-3">Chromium</th>
                <th className="p-3">Firefox</th>
                <th className="p-3">WebKit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-pw-border/50 pacc-rows">
              {matrix.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-6 text-center text-slate-500">
                    {loading ? 'Loading cross-browser telemetry…' : 'No cross-browser runs recorded yet. Execute a batch to populate the matrix.'}
                  </td>
                </tr>
              ) : (
                matrix.map((row) => (
                  <tr key={row.testId}>
                    <td className="p-3 text-white font-medium">{row.testTitle}</td>
                    <td className="p-3 uppercase text-[11px]">{row.chromium?.status || '—'}</td>
                    <td className="p-3 uppercase text-[11px]">{row.firefox?.status || '—'}</td>
                    <td className="p-3 uppercase text-[11px]">{row.webkit?.status || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return null;
};

export const SchedulerPage: React.FC<{ project: ProjectConfig | null; refreshKey?: number }> = ({ project, refreshKey = 0 }) => {
  const [schedules, setSchedules] = useState<ScheduleConfig[]>([]);
  const [name, setName] = useState('Nightly Full Regression');
  const [cronExpr, setCronExpr] = useState('0 2 * * *');
  const [environment, setEnvironment] = useState('staging');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    window.pwControlCenter
      .listSchedules()
      .then((list) => {
        setSchedules(Array.isArray(list) ? list : []);
        setError(null);
      })
      .catch((err) => {
        console.error('[ControlCenter] Failed to load schedules:', err);
        setError(err?.message || 'Failed to load schedules.');
      });

  useEffect(() => {
    load();
  }, [refreshKey]);

  if (!project) return <div className="p-8 text-slate-400">Import a project first.</div>;

  return (
    <div className="p-6 space-y-5 max-w-5xl">
      <h1 className="text-xl font-bold text-white">Persistent Regression Scheduler</h1>
      {error && (
        <div className="p-3 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs">{error}</div>
      )}
      <div className="bg-pw-panel border border-pw-border rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Schedule Name"
          className="bg-pw-navy border border-pw-border rounded px-3 py-2 text-white"
        />
        <input
          value={cronExpr}
          onChange={(e) => setCronExpr(e.target.value)}
          placeholder="Cron (e.g. 0 2 * * *)"
          className="bg-pw-navy border border-pw-border rounded px-3 py-2 text-sky-300 font-mono"
        />
        <input
          value={environment}
          onChange={(e) => setEnvironment(e.target.value)}
          placeholder="Environment"
          className="bg-pw-navy border border-pw-border rounded px-3 py-2 text-white"
        />
        <button
          onClick={async () => {
            setError(null);
            try {
              await window.pwControlCenter.saveSchedule({
                projectId: project.id,
                name,
                cronExpression: cronExpr,
                frequencyLabel: cronExpr,
                environment,
                browsers: ['chromium'],
                mode: 'full',
                workers: 4,
                headed: false,
                enabled: true,
                webhookUrl: webhookUrl.trim() ? webhookUrl.trim() : undefined,
              });
              load();
            } catch (err: any) {
              setError(err?.message || 'Failed to save schedule.');
            }
          }}
          className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center justify-center gap-1.5 sm:col-span-2 lg:col-span-1"
        >
          <CalendarPlus className="w-4 h-4" /> Create Schedule
        </button>
        <input
          value={webhookUrl}
          onChange={(e) => setWebhookUrl(e.target.value)}
          placeholder="Optional Slack / Microsoft Teams Webhook URL"
          className="md:col-span-4 bg-pw-navy border border-pw-border rounded px-3 py-2 text-slate-200"
        />
      </div>

      <div className="space-y-2">
        {schedules.length === 0 && (
          <div className="bg-pw-panel border border-pw-border rounded-lg p-6 text-center text-slate-500 text-xs">
            No schedules yet. Create a cron schedule above to persist nightly regressions across app restarts.
          </div>
        )}
        {schedules.map((s) => (
          <div
            key={s.id}
            className="bg-pw-panel border border-pw-border rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
          >
            <div>
              <div className="font-bold text-white">{s.name}</div>
              <div className="text-slate-400 font-mono mt-0.5">
                Cron: {s.cronExpression} • Env: {s.environment} • Last Run: {s.lastRunAt || 'Never'}
              </div>
            </div>
            <button
              onClick={async () => {
                try {
                  await window.pwControlCenter.deleteSchedule(s.id);
                  load();
                } catch (err: any) {
                  setError(err?.message || 'Failed to delete schedule.');
                }
              }}
              title="Delete schedule"
              className="p-2 text-rose-400 hover:bg-rose-500/20 rounded"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

export const SettingsPage: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [credential, setCredential] = useState<AiCredentialStatus | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [clearingCredential, setClearingCredential] = useState(false);

  const [catalog, setCatalog] = useState<AiModelCatalog | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelMode, setModelMode] = useState<'select' | 'manual'>('select');

  const [testResult, setTestResult] = useState<AiConnectionTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [profileDraft, setProfileDraft] = useState<AiProfileDraft | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileTestingId, setProfileTestingId] = useState<string | null>(null);
  const [profileTestResults, setProfileTestResults] = useState<Record<string, AiConnectionTest>>({});
  const [cleaningArtifacts, setCleaningArtifacts] = useState(false);
  const [retentionResult, setRetentionResult] = useState<ArtifactRetentionResult | null>(null);

  const provider = settings?.ai.provider ?? 'heuristic_offline';
  const providerId = provider as AIProviderId;

  /* ── initial load: settings, credential status, storage paths ─────────── */
  useEffect(() => {
    let cancelled = false;
    window.pwControlCenter
      .getSettings()
      .then((loaded) => {
        if (cancelled) return;
        setSettings(loaded);
        // Reflect whether a credential is already saved for this provider.
        window.pwControlCenter.getCredentialStatus(loaded.ai.provider).then((status) => {
          if (!cancelled) setCredential(status);
        }).catch(() => undefined);
      })
      .catch((err) => {
        console.error('[ControlCenter] Failed to load settings:', err);
        setLoadError(err?.message || 'Failed to load settings.');
      });
    window.pwControlCenter
      .getStorageInfo()
      .then((info) => !cancelled && setStorage(info))
      .catch(() => undefined);
    if (typeof window.pwControlCenter?.listAiProfiles === 'function') {
      window.pwControlCenter.listAiProfiles()
        .then((items) => !cancelled && setProfiles(items))
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, []);

  /* ── toast auto-dismiss ───────────────────────────────────────────────── */
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const refreshCredential = async (targetProvider?: string) => {
    const id = targetProvider ?? settings?.ai.provider;
    try {
      const status = await window.pwControlCenter.getCredentialStatus(id);
      setCredential(status);
      return status;
    } catch {
      return null;
    }
  };

  const refreshProfiles = async () => {
    try {
      const next = await window.pwControlCenter.listAiProfiles();
      setProfiles(next);
      return next;
    } catch {
      return [] as AiProfile[];
    }
  };

  const refreshModels = async (targetProvider?: string, targetBaseUrl?: string) => {
    const id = targetProvider ?? settings?.ai.provider;
    if (!id) return;
    setModelsLoading(true);
    try {
      const next = await window.pwControlCenter.listProviderModels(id, targetBaseUrl ?? settings?.ai.baseUrl);
      setCatalog(next);
      // Nothing fetched but a model is configured → keep the free-text editor honest.
      if (!next.models.length) setModelMode('manual');
    } catch (err: any) {
      setCatalog(null);
      setModelMode('manual');
      setActionError(err?.message || 'Could not load the model catalogue.');
    } finally {
      setModelsLoading(false);
    }
  };

  /* ── auto-fetch the catalogue on provider / Base URL change ───────────── */
  useEffect(() => {
    if (!settings) return;
    if (settings.ai.provider === 'heuristic_offline') {
      setCatalog(null);
      return;
    }
    const timer = setTimeout(() => {
      void refreshModels(settings.ai.provider, settings.ai.baseUrl);
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.ai.provider, settings?.ai.baseUrl]);

  if (loadError) {
    return <div className="p-6 text-rose-300 text-xs">Unable to load settings: {loadError}</div>;
  }

  if (!settings) return null;

  const patchAi = (patch: Partial<AppSettings['ai']>) => {
    setSettings((prev) => (prev ? { ...prev, ai: { ...prev.ai, ...patch } } : prev));
  };

  const selectProvider = (nextProvider: AIProviderId) => {
    setSettings((prev) => {
      if (!prev) return prev;
      const currentBase = normalizeBaseUrl(prev.ai.baseUrl);
      // Known gateway URLs (built-in defaults + presets) are swapped for the new provider's
      // default; a user-typed custom endpoint is always preserved.
      const knownUrls = new Set(
        [...Object.values(DEFAULT_AI_BASE_URLS), ...AI_BASE_URL_PRESETS.map((preset) => preset.baseUrl)]
          .map(normalizeBaseUrl)
          .filter(Boolean)
      );
      const looksLikeDefault = !currentBase || knownUrls.has(currentBase);
      const nextBase = looksLikeDefault ? DEFAULT_AI_BASE_URLS[nextProvider] : currentBase;
      // `openrouter/free` models are gateway-specific: don't carry them across providers.
      const keepModel = prev.ai.model && !Object.values(DEFAULT_AI_MODELS).includes(prev.ai.model.trim());
      const nextModel =
        nextProvider === prev.ai.provider
          ? prev.ai.model
          : keepModel && nextProvider === 'openai-compatible'
            ? prev.ai.model
            : DEFAULT_AI_MODELS[nextProvider];
      return {
        ...prev,
        ai: { ...prev.ai, provider: nextProvider, baseUrl: nextBase, model: nextModel },
      };
    });
    setTestResult(null);
    setToast(null);
    setModelMode('select');
    void refreshCredential(nextProvider);
  };

  const persistSettings = async (): Promise<AppSettings | null> => {
    // Typing a key and pressing "Save Settings" straight away must save it too.
    let storedKey = false;
    if (apiKeyInput.trim()) {
      await window.pwControlCenter.saveApiKey(apiKeyInput.trim(), settings.ai.provider);
      storedKey = true;
      setApiKeyInput('');
    }
    const updated = await window.pwControlCenter.saveSettings(settings);
    setSettings(updated);
    await refreshCredential(updated.ai.provider);
    await refreshProfiles();
    setToast(
      storedKey
        ? 'Settings saved · API key encrypted and stored for this provider.'
        : 'Settings saved to control-center.db.'
    );
    return updated;
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    setActionError(null);
    try {
      await persistSettings();
      const result = await window.pwControlCenter.testAiConnection();
      setTestResult(result);
    } catch (err: any) {
      setActionError(err?.message || 'Connection test failed.');
    } finally {
      setTesting(false);
    }
  };

  const handleClearCredential = async () => {
    setClearingCredential(true);
    setActionError(null);
    try {
      const status = await window.pwControlCenter.clearCredential(settings.ai.provider);
      setCredential(status);
      await refreshProfiles();
      setToast('Stored API key deleted for this provider.');
    } catch (err: any) {
      setActionError(err?.message || 'Could not remove the stored key.');
    } finally {
      setClearingCredential(false);
    }
  };

  const beginNewProfile = () => setProfileDraft({
    name: 'New AI profile',
    provider: settings.ai.provider,
    model: settings.ai.model,
    baseUrl: settings.ai.baseUrl,
    apiKey: '',
    fallback: false,
  });

  const editProfile = (profile: AiProfile) => setProfileDraft({
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    model: profile.model,
    baseUrl: profile.baseUrl,
    apiKey: '',
    fallback: profile.fallback,
  });

  const saveProfileDraft = async () => {
    if (!profileDraft) return;
    setProfileSaving(true);
    setActionError(null);
    try {
      const request: AiProfileInput = {
        ...(profileDraft.id ? { id: profileDraft.id } : {}),
        name: profileDraft.name,
        provider: profileDraft.provider,
        model: profileDraft.model,
        baseUrl: profileDraft.baseUrl,
        apiKey: profileDraft.apiKey,
        fallback: profileDraft.fallback,
      };
      const saved = await window.pwControlCenter.saveAiProfile(request);
      setProfileDraft(null);
      await refreshProfiles();
      if (saved.active) {
        const updated = await window.pwControlCenter.getSettings();
        setSettings(updated);
        await refreshCredential(updated.ai.provider);
      }
      setToast(`AI profile “${saved.name}” saved. Its API key is encrypted separately.`);
    } catch (err: any) {
      setActionError(err?.message || 'Could not save this AI profile.');
    } finally {
      setProfileSaving(false);
    }
  };

  const activateProfile = async (profile: AiProfile) => {
    setActionError(null);
    try {
      const updated = await window.pwControlCenter.activateAiProfile(profile.id);
      setSettings(updated);
      await refreshCredential(updated.ai.provider);
      await refreshProfiles();
      setTestResult(null);
      setToast(`Activated AI profile “${profile.name}”.`);
    } catch (err: any) {
      setActionError(err?.message || 'Could not activate this AI profile.');
    }
  };

  const testProfile = async (profile: AiProfile) => {
    setProfileTestingId(profile.id);
    setActionError(null);
    try {
      const result = await window.pwControlCenter.testAiProfile(profile.id);
      setProfileTestResults((previous) => ({ ...previous, [profile.id]: result }));
    } catch (err: any) {
      setActionError(err?.message || `Could not test ${profile.name}.`);
    } finally {
      setProfileTestingId(null);
    }
  };

  const deleteProfile = async (profile: AiProfile) => {
    if (typeof window.confirm === 'function' && !window.confirm(`Delete AI profile “${profile.name}”? Its saved key will be removed.`)) return;
    setActionError(null);
    try {
      const next = await window.pwControlCenter.deleteAiProfile(profile.id);
      setProfiles(next);
      const updated = await window.pwControlCenter.getSettings();
      setSettings(updated);
      await refreshCredential(updated.ai.provider);
      setToast(`Deleted AI profile “${profile.name}”.`);
    } catch (err: any) {
      setActionError(err?.message || 'Could not delete this AI profile.');
    }
  };

  const cleanArtifacts = async () => {
    setCleaningArtifacts(true);
    setActionError(null);
    try {
      const updated = await window.pwControlCenter.saveSettings(settings);
      setSettings(updated);
      await refreshProfiles();
      const result = await window.pwControlCenter.cleanOldArtifacts();
      setRetentionResult(result);
      const deleted = result.deletedExecutionDirectories + result.deletedHealingReports + result.deletedBackupSnapshots;
      setToast(`Cleaned ${deleted} old artifact/backup item(s); retained the newest ${result.retentionCount} per category.`);
    } catch (err: any) {
      setActionError(err?.message || 'Could not clean old artifacts.');
    } finally {
      setCleaningArtifacts(false);
    }
  };

  const isDialectProvider = settings.ai.provider === 'openai-compatible' || settings.ai.provider === 'ollama';
  const isOffline = settings.ai.provider === 'heuristic_offline';
  const fetchedModels = catalog?.models ?? [];
  const modelOptions = fetchedModels.some((m) => m.id === settings.ai.model)
    ? fetchedModels
    : settings.ai.model
      ? [{ id: settings.ai.model, label: `${settings.ai.model} (current)` }, ...fetchedModels]
      : fetchedModels;

  return (
    <div className="p-6 space-y-6 max-w-3xl">
      <h1 className="text-xl font-bold text-white">Application &amp; AI Provider Settings</h1>

      {toast && (
        <div
          data-testid="ai-settings-toast"
          className="px-4 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-xs flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" /> {toast}
        </div>
      )}

      <section className="bg-pw-panel border border-indigo-500/30 rounded-xl p-5 space-y-4 text-xs" data-testid="ai-profile-manager">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-indigo-200">Saved AI Profiles</h2>
            <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-slate-400">
              Keep independent provider, model, endpoint, and encrypted key settings. One profile can be marked as the
              automatic fallback for HTTP 429/503 responses; only a masked key hint is shown here.
            </p>
          </div>
          <button type="button" onClick={beginNewProfile} data-testid="ai-profile-new" className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-[11px] font-semibold text-white hover:bg-indigo-500">
            <Plus className="h-3.5 w-3.5" /> New profile
          </button>
        </div>

        <div className="overflow-x-auto rounded-lg border border-pw-border">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead className="bg-black/35 text-[9px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-3 py-2">Profile</th><th className="px-3 py-2">Provider / Model</th><th className="px-3 py-2">Endpoint</th>
                <th className="px-3 py-2">Status</th><th className="px-3 py-2">Key hint</th><th className="px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-pw-border/70">
              {profiles.map((profile) => (
                <React.Fragment key={profile.id}>
                  <tr className="align-top text-[10px] text-slate-300">
                    <td className="px-3 py-2.5 font-semibold text-white">{profile.name}</td>
                    <td className="px-3 py-2.5"><div>{AI_PROVIDER_LABELS[profile.provider]}</div><code className="text-[9px] text-sky-200">{profile.model}</code></td>
                    <td className="max-w-[180px] truncate px-3 py-2.5 font-mono text-[9px] text-slate-500" title={profile.baseUrl}>{profile.baseUrl || 'Provider default'}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {profile.active && <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">ACTIVE</span>}
                        {profile.fallback && <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-amber-200">FALLBACK</span>}
                        {!profile.active && !profile.fallback && <span className="text-slate-600">Saved</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[9px] text-slate-400">{profile.hasApiKey ? profile.maskedKeyHint : profile.provider === 'ollama' ? 'Local · no key' : 'No key stored'}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        <button type="button" onClick={() => void activateProfile(profile)} disabled={profile.active} data-testid={`ai-profile-use-${profile.id}`} className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 font-semibold text-emerald-200 disabled:opacity-45">
                          <Zap className="h-3 w-3" /> {profile.active ? 'Active' : 'Use'}
                        </button>
                        <button type="button" onClick={() => void testProfile(profile)} disabled={profileTestingId !== null} data-testid={`ai-profile-test-${profile.id}`} className="rounded border border-pw-border bg-slate-800 px-2 py-1 text-slate-200 disabled:opacity-45">
                          {profileTestingId === profile.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Test'}
                        </button>
                        <button type="button" onClick={() => editProfile(profile)} aria-label={`Edit ${profile.name}`} data-testid={`ai-profile-edit-${profile.id}`} className="rounded border border-pw-border bg-slate-800 p-1 text-slate-300 hover:text-white"><Pencil className="h-3 w-3" /></button>
                        <button type="button" onClick={() => void deleteProfile(profile)} aria-label={`Delete ${profile.name}`} data-testid={`ai-profile-delete-${profile.id}`} className="rounded border border-rose-500/25 bg-rose-500/10 p-1 text-rose-200 hover:bg-rose-500/20"><Trash2 className="h-3 w-3" /></button>
                      </div>
                    </td>
                  </tr>
                  {profileTestResults[profile.id] && (
                    <tr><td colSpan={6} className={`px-3 py-2 text-[10px] ${profileTestResults[profile.id].ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {profileTestResults[profile.id].ok ? 'Connection OK' : 'Connection failed'} · {profileTestResults[profile.id].provider}/{profileTestResults[profile.id].resolvedModel || profileTestResults[profile.id].model} · {profileTestResults[profile.id].message}
                    </td></tr>
                  )}
                </React.Fragment>
              ))}
              {profiles.length === 0 && <tr><td colSpan={6} className="px-3 py-5 text-center text-slate-500">No saved profiles yet. Create one to get started.</td></tr>}
            </tbody>
          </table>
        </div>

        {profileDraft && (
          <div className="space-y-3 rounded-lg border border-indigo-500/25 bg-indigo-950/15 p-4" data-testid="ai-profile-editor">
            <div className="flex items-center justify-between gap-2"><h3 className="font-semibold text-white">{profileDraft.id ? 'Edit profile' : 'Create profile'}</h3><span className="text-[9px] text-slate-500">API keys are encrypted in credentials.enc.json</span></div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="space-y-1 text-slate-400">Profile name
                <input value={profileDraft.name} onChange={(event) => setProfileDraft((draft) => draft ? { ...draft, name: event.target.value } : draft)} maxLength={80} data-testid="ai-profile-name" className="w-full rounded border border-pw-border bg-pw-navy px-3 py-2 text-white" />
              </label>
              <label className="space-y-1 text-slate-400">Provider
                <select value={profileDraft.provider} onChange={(event) => { const nextProvider = event.target.value as AIProviderId; setProfileDraft((draft) => draft ? { ...draft, provider: nextProvider, model: DEFAULT_AI_MODELS[nextProvider], baseUrl: DEFAULT_AI_BASE_URLS[nextProvider] } : draft); }} data-testid="ai-profile-provider" className="w-full rounded border border-pw-border bg-pw-navy px-3 py-2 text-white">
                  {(['gemini', 'openai-compatible', 'ollama', 'heuristic_offline'] as AIProviderId[]).map((id) => <option key={id} value={id}>{AI_PROVIDER_LABELS[id]}</option>)}
                </select>
              </label>
              <label className="space-y-1 text-slate-400">Model
                <input value={profileDraft.model} onChange={(event) => setProfileDraft((draft) => draft ? { ...draft, model: event.target.value } : draft)} data-testid="ai-profile-model" className="w-full rounded border border-pw-border bg-pw-navy px-3 py-2 font-mono text-white" />
              </label>
              <label className="space-y-1 text-slate-400">Base URL
                <input value={profileDraft.baseUrl} onChange={(event) => setProfileDraft((draft) => draft ? { ...draft, baseUrl: event.target.value } : draft)} placeholder="Provider default" data-testid="ai-profile-base-url" className="w-full rounded border border-pw-border bg-pw-navy px-3 py-2 font-mono text-white" />
              </label>
              <label className="space-y-1 text-slate-400 md:col-span-2">API key {profileDraft.id && <span className="text-slate-600">(leave blank to keep the existing key; changing providers requires a new key)</span>}
                <input type="password" autoComplete="new-password" value={profileDraft.apiKey} onChange={(event) => setProfileDraft((draft) => draft ? { ...draft, apiKey: event.target.value } : draft)} placeholder="Paste key for this profile" data-testid="ai-profile-key" className="w-full rounded border border-pw-border bg-pw-navy px-3 py-2 text-white" />
              </label>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-[10px] text-amber-200">
              <input type="checkbox" checked={profileDraft.fallback} onChange={(event) => setProfileDraft((draft) => draft ? { ...draft, fallback: event.target.checked } : draft)} data-testid="ai-profile-fallback" className="rounded border-slate-600" />
              Use as automatic fallback after one retry for HTTP 429/503
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void saveProfileDraft()} disabled={profileSaving} data-testid="ai-profile-save" className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
                {profileSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save profile
              </button>
              <button type="button" onClick={() => setProfileDraft(null)} disabled={profileSaving} className="rounded-lg border border-pw-border px-3 py-2 text-slate-300">Cancel</button>
            </div>
          </div>
        )}
      </section>

      <div className="bg-pw-panel border border-pw-border rounded-xl p-5 space-y-4 text-xs">
        <h2 className="text-sm font-semibold text-sky-400">AI Failure Intelligence &amp; Self-Healing Provider</h2>
        <p className="text-slate-400">
          Any OpenAI-compatible gateway works (OpenRouter, Groq, NVIDIA NIM, Mistral, GitHub Models, a self-hosted
          LiteLLM/vLLM proxy). Keys are encrypted with the OS keychain via Electron <code className="font-mono">safeStorage</code>{' '}
          and never leave the main process — only a masked hint is shown here.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-slate-400 mb-1">AI Provider</label>
            <select
              value={settings.ai.provider}
              onChange={(e) => selectProvider(e.target.value as AIProviderId)}
              data-testid="ai-provider-select"
              className="w-full bg-pw-navy border border-pw-border rounded px-3 py-2 text-white"
            >
              {(['gemini', 'openai-compatible', 'ollama', 'heuristic_offline'] as AIProviderId[]).map((id) => (
                <option key={id} value={id}>
                  {AI_PROVIDER_LABELS[id]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-slate-400">Model</label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setModelMode('select')}
                  disabled={!modelOptions.length}
                  data-testid="ai-model-mode-select"
                  title="Pick from the fetched catalogue"
                  className={`px-2 py-0.5 rounded border text-[10px] font-semibold disabled:opacity-40 ${
                    modelMode === 'select'
                      ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                      : 'border-pw-border bg-slate-800 text-slate-300'
                  }`}
                >
                  Select from Fetched Models ({fetchedModels.length} available)
                </button>
                <button
                  type="button"
                  onClick={() => setModelMode('manual')}
                  data-testid="ai-model-mode-manual"
                  title="Type any model id"
                  className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                    modelMode === 'manual'
                      ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                      : 'border-pw-border bg-slate-800 text-slate-300'
                  }`}
                >
                  Enter Model Manually
                </button>
                <button
                  type="button"
                  onClick={() => void refreshModels()}
                  disabled={modelsLoading || isOffline}
                  data-testid="ai-models-refresh"
                  title="Re-fetch the provider's model catalogue"
                  className="p-1 rounded border border-pw-border bg-slate-800 text-slate-300 hover:text-white disabled:opacity-40"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${modelsLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {modelMode === 'select' && modelOptions.length > 0 ? (
              <select
                value={settings.ai.model}
                onChange={(e) => patchAi({ model: e.target.value })}
                data-testid="ai-model-select"
                className="w-full bg-pw-navy border border-pw-border rounded px-3 py-2 text-white font-mono"
              >
                {modelOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.id}
                    {option.free ? ' · free' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  value={settings.ai.model}
                  onChange={(e) => patchAi({ model: e.target.value })}
                  placeholder={DEFAULT_AI_MODELS[settings.ai.provider]}
                  list="ai-model-options"
                  spellCheck={false}
                  data-testid="ai-model-input"
                  className="w-full bg-pw-navy border border-pw-border rounded px-3 py-2 text-white font-mono"
                />
                <datalist id="ai-model-options">
                  {modelOptions.map((option) => (
                    <option key={option.id} value={option.id} />
                  ))}
                </datalist>
              </>
            )}

            <p data-testid="ai-model-summary" className="text-[10px] text-slate-500">
              {modelsLoading
                ? 'Fetching model catalogue…'
                : catalog
                  ? `${catalog.models.length} model${catalog.models.length === 1 ? '' : 's'} · ${
                      catalog.source === 'live' ? 'live catalogue' : catalog.source === 'curated' ? 'curated fallback' : 'unavailable'
                    }${catalog.warning ? ` — ${catalog.warning}` : ''}`
                  : 'Model catalogue not loaded.'}
            </p>
          </div>
        </div>

        {isDialectProvider && (
          <div className="space-y-2" data-testid="ai-base-url-block">
            <label className="block text-slate-400">Base URL</label>
            <input
              value={settings.ai.baseUrl}
              onChange={(e) => patchAi({ baseUrl: e.target.value })}
              placeholder="https://openrouter.ai/api/v1"
              spellCheck={false}
              data-testid="ai-base-url-input"
              className="w-full bg-pw-navy border border-pw-border rounded px-3 py-2 text-white font-mono"
            />
            <p className="text-[11px] text-slate-500">
              Requests go to{' '}
              <code className="font-mono text-slate-300">
                {(normalizeBaseUrl(settings.ai.baseUrl) || DEFAULT_AI_BASE_URLS[settings.ai.provider]) + '/chat/completions'}
              </code>{' '}
              with <code className="font-mono text-slate-300">Authorization: Bearer …</code>; models are discovered from{' '}
              <code className="font-mono text-slate-300">
                {(normalizeBaseUrl(settings.ai.baseUrl) || DEFAULT_AI_BASE_URLS[settings.ai.provider]).replace(/\/v1$/i, '') +
                  (settings.ai.provider === 'ollama' ? '/api/tags' : '/models')}
              </code>
              .
            </p>

            {settings.ai.provider === 'openai-compatible' && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[10px] uppercase tracking-wider text-slate-500 mr-1">Quick fill</span>
                {AI_BASE_URL_PRESETS.map((preset) => {
                  const active = normalizeBaseUrl(settings.ai.baseUrl) === normalizeBaseUrl(preset.baseUrl);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        patchAi({ baseUrl: preset.baseUrl });
                        setTestResult(null);
                        setCatalog(null);
                      }}
                      title={`${preset.hint} e.g. model “${preset.exampleModel}”`}
                      data-testid={`ai-preset-${preset.id}`}
                      className={`px-2 py-1 rounded-full border text-[11px] font-medium transition-colors ${
                        active
                          ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                          : 'border-pw-border bg-slate-800 text-slate-300 hover:text-white hover:border-slate-500'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ── credential ── */}
        <div className="space-y-2">
          <label className="block text-slate-400">
            API Key {isOffline ? '(not used by the offline engine)' : ''}
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={credential?.hasKey ? `Stored: ${credential.maskedHint}` : 'Paste the provider API key'}
                data-testid="ai-api-key-input"
                className="w-full bg-pw-navy border border-pw-border rounded pl-8 pr-3 py-2 text-white"
              />
            </div>
            <button
              onClick={async () => {
                if (!apiKeyInput.trim()) {
                  setToast('Nothing to store — paste a key first.');
                  return;
                }
                setActionError(null);
                await window.pwControlCenter.saveApiKey(apiKeyInput.trim(), settings.ai.provider);
                setApiKeyInput('');
                const status = await refreshCredential();
                setToast(
                  status?.hasKey
                    ? `Credential encrypted & stored (${status.maskedHint})${status.scheme === 'safeStorage' ? ' · OS keychain' : ' · encrypted fallback'}.`
                    : 'Credential stored.'
                );
              }}
              data-testid="ai-store-credential"
              className="px-4 py-2 rounded bg-slate-700 hover:bg-slate-600 text-white font-semibold"
            >
              Store Credential
            </button>
            {credential?.hasKey && (
              <button
                onClick={handleClearCredential}
                disabled={clearingCredential}
                data-testid="ai-clear-credential"
                title="Delete the stored key for this provider"
                className="px-3 py-2 rounded bg-rose-600/80 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5"
              >
                {clearingCredential ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Clear
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]" data-testid="ai-credential-status">
            {credential?.hasKey ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 font-mono">
                <ShieldCheck className="w-3 h-3" /> Stored: {credential.maskedHint}
              </span>
            ) : (
              <span className="text-slate-500">No key stored for this provider.</span>
            )}
            {credential?.scheme && (
              <span className="text-slate-500">
                {credential.scheme === 'safeStorage' ? 'encrypted with the OS keychain (safeStorage)' : 'encrypted with the AES-256-GCM fallback'}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 rounded-lg border border-pw-border bg-pw-navy/60 p-3" data-testid="ai-timeout-setting">
          <label className="space-y-1 text-slate-300">
            <span className="block font-semibold">LLM request timeout (seconds)</span>
            <input
              type="number"
              min={1}
              max={600}
              step={1}
              value={Math.round((settings.aiTimeoutMs || 180_000) / 1000)}
              onChange={(event) => {
                const seconds = Number(event.target.value);
                setSettings((previous) => previous ? {
                  ...previous,
                  aiTimeoutMs: Math.max(1_000, Math.min(600_000, Math.floor((Number.isFinite(seconds) ? seconds : 180) * 1000))),
                } : previous);
              }}
              data-testid="ai-timeout-seconds"
              className="w-full bg-black/30 border border-pw-border rounded px-3 py-2 text-white"
            />
          </label>
          <p className="self-end text-[10px] leading-relaxed text-slate-500">
            Each attempt uses this budget (default 180 seconds). Timeouts and HTTP 429, 502, or 503 responses receive one automatic retry.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={async () => {
              setActionError(null);
              try {
                await persistSettings();
              } catch (err: any) {
                setActionError(err?.message || 'Saving settings failed.');
              }
            }}
            data-testid="ai-save-settings"
            className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-2"
          >
            <Save className="w-4 h-4" /> Save Settings
          </button>
          <button
            onClick={handleTestConnection}
            disabled={testing || isOffline}
            title={
              isOffline
                ? 'Select Gemini, an OpenAI-compatible provider or Ollama to test a connection.'
                : 'Saves this form, then sends a 128-token probe to the provider'
            }
            data-testid="ai-test-connection"
            className="px-5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold flex items-center gap-2"
          >
            {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlugZap className="w-4 h-4" />}
            {testing ? 'Testing…' : 'Test Connection'}
          </button>
        </div>

        {actionError && (
          <div className="px-3 py-2 rounded border border-rose-500/40 bg-rose-500/15 text-rose-300">{actionError}</div>
        )}

        {testResult && (
          <div
            data-testid="ai-test-result"
            className={`px-3 py-2 rounded border text-[11px] flex items-start gap-2 ${
              testResult.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5">
              <div className="font-semibold flex flex-wrap items-center gap-2">
                {testResult.ok ? (
                  <>
                    <span>Connection OK</span>
                    <span
                      data-testid="ai-test-latency"
                      className="px-1.5 py-0.5 rounded bg-emerald-500/20 font-mono text-emerald-200"
                    >
                      {testResult.latencyMs} ms
                    </span>
                  </>
                ) : (
                  <span>Connection failed</span>
                )}
                <span className="font-mono text-[10px] text-slate-400">
                  {testResult.provider} · {testResult.resolvedModel || testResult.model}
                  {testResult.status ? ` · HTTP ${testResult.status}` : ''}
                </span>
              </div>
              <div className="text-slate-300">{testResult.message}</div>
            </div>
          </div>
        )}

        <p className="text-[10px] text-slate-500 leading-relaxed" data-testid="ai-storage-info">
          Settings are stored in{' '}
          <code className="font-mono text-slate-400">{storage?.databasePath || '<userData>/data/control-center.db'}</code> — API keys
          are encrypted separately in{' '}
          <code className="font-mono text-slate-400">{storage?.credentialsPath || '<userData>/credentials.enc.json'}</code>
          {storage?.userDataPath ? ` (userData: ${storage.userDataPath}).` : '.'}
        </p>
      </div>

      <section className="bg-pw-panel border border-pw-border rounded-xl p-5 space-y-3 text-xs" data-testid="artifact-retention-settings">
        <div>
          <h2 className="text-sm font-semibold text-sky-200">Artifact &amp; Backup Retention</h2>
          <p className="mt-1 text-[10px] leading-relaxed text-slate-500">New execution reports and healer bundles are pruned automatically. Backup snapshots are retained per imported project; this action also cleans existing old items.</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-slate-300">Keep newest items per category
            <input type="number" min={1} max={2000} step={1} value={settings.artifactRetentionCount ?? 50} onChange={(event) => {
              const value = Number(event.target.value);
              setSettings((previous) => previous ? { ...previous, artifactRetentionCount: Math.max(1, Math.min(2000, Number.isFinite(value) ? Math.floor(value) : 50)) } : previous);
            }} data-testid="artifact-retention-count" className="block w-44 rounded border border-pw-border bg-pw-navy px-3 py-2 text-white" />
          </label>
          <button type="button" onClick={() => void cleanArtifacts()} disabled={cleaningArtifacts} data-testid="clean-old-artifacts" className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 font-semibold text-white hover:bg-rose-500 disabled:opacity-50">
            {cleaningArtifacts ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} Clean Old Artifacts
          </button>
        </div>
        {retentionResult && <div className="rounded border border-emerald-500/25 bg-emerald-500/10 p-2 text-[10px] text-emerald-200" data-testid="artifact-clean-result">
          Removed {retentionResult.deletedExecutionDirectories} execution folder(s), {retentionResult.deletedHealingReports} healing report(s), and {retentionResult.deletedBackupSnapshots} backup snapshot(s). Kept the newest {retentionResult.retentionCount} per category.
          {retentionResult.errors.length > 0 && <div className="mt-1 text-amber-200">Some items could not be cleaned: {retentionResult.errors.join(' · ')}</div>}
        </div>}
      </section>
    </div>
  );
};
