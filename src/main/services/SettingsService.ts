import { encryptSecret, decryptSecret } from '../platform/runtime';
import {
  AppSettings,
  AIProviderSettings,
  AiConnectionTest,
  AiCredentialStatus,
  AiModelCatalog,
  AIProviderId,
} from '../../shared/types';
import { canonicalAiProvider, resolveAiEndpoint } from '../../shared/aiProviders';
import { listProviderModels, testAiConnection } from './AiProviderClient';
import { credentialStore, maskApiKey } from './CredentialStore';
import { desktopDbPath, flushDb, getDb } from '../database/db';

const DEFAULT_SETTINGS: AppSettings = {
  defaultProjectId: '',
  defaultBrowser: 'chromium',
  defaultEnvironment: 'staging',
  defaultHeaded: false,
  defaultWorkers: 4,
  defaultRetries: 1,
  reportRetentionDays: 30,
  flakyMinRuns: 3,
  theme: 'dark',
  aiTimeoutMs: 180_000,
  ai: {
    provider: 'heuristic_offline',
    apiKeyConfigured: false,
    model: 'gemini-2.5-flash',
    baseUrl: '',
    endpoint: '',
    analysisEnabled: true,
    healingEnabled: true,
  },
  aiBaseUrl: '',
};

export class SettingsService {
  getSettings(): AppSettings {
    const db = getDb();
    const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'main_settings'`).get() as { value: string } | undefined;

    let parsed: Partial<AppSettings> = {};
    if (row?.value) {
      try {
        parsed = JSON.parse(row.value) as AppSettings;
      } catch {
        // Corrupt row — fall back to the per-field mirrors written by saveSettings().
        parsed = this.readMirrors();
      }
    } else {
      parsed = this.readMirrors();
    }

    const merged = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...parsed,
      ai: {
        ...DEFAULT_SETTINGS.ai,
        ...(parsed.ai || {}),
        apiKeyConfigured: false,
      },
    } as AppSettings);

    // `apiKeyConfigured` reflects the credential stored for the provider currently selected.
    const provider = canonicalAiProvider(merged.ai.provider);
    return {
      ...merged,
      ai: { ...merged.ai, apiKeyConfigured: this.hasCredential(provider) },
      aiBaseUrl: merged.ai.baseUrl,
    };
  }

  /** Sanity mirror of the AI trio in `app_settings` (survives a corrupt JSON blob). */
  private readMirrors(): Partial<AppSettings> {
    try {
      const db = getDb();
      const read = (key: string): string | null => {
        const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
        return row?.value ?? null;
      };
      const provider = read('ai_provider');
      const baseUrl = read('ai_base_url');
      const model = read('ai_model');
      if (!provider && !baseUrl && !model) return {};
      return {
        ai: {
          ...DEFAULT_SETTINGS.ai,
          provider: canonicalAiProvider(provider || DEFAULT_SETTINGS.ai.provider),
          baseUrl: baseUrl || '',
          endpoint: baseUrl || '',
          model: model || DEFAULT_SETTINGS.ai.model,
        },
        aiBaseUrl: baseUrl || '',
      } as Partial<AppSettings>;
    } catch {
      return {};
    }
  }

  /**
   * Persist settings. The AI Base URL is normalised here (trimmed, trailing slashes removed,
   * provider default applied when empty) and mirrored to the legacy `endpoint` field so older
   * code paths keep pointing at exactly the same gateway.
   */
  saveSettings(settings: AppSettings): AppSettings {
    const db = getDb();
    const next = normalizeSettings(settings);

    const write = (key: string, value: string) =>
      db
        .prepare(
          `INSERT INTO app_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .run(key, value);

    // Canonical JSON blob + human-readable mirrors of the non-secret AI settings.
    write('main_settings', JSON.stringify(next));
    write('ai_provider', next.ai.provider);
    write('ai_base_url', next.ai.baseUrl);
    write('ai_model', next.ai.model);

    // Settings are the one thing users expect to survive a crash — flush synchronously.
    flushDb();
    return this.getSettings();
  }

  /* ── per-provider credentials (encrypted, masked over IPC) ─────────────── */

  /** Store the key for one provider (defaults to the saved provider). Empty input clears it. */
  saveApiKey(rawApiKey: string, provider?: AIProviderId | string): void {
    const id = canonicalAiProvider(provider ?? this.getSettings().ai.provider);
    const key = String(rawApiKey || '').trim();
    credentialStore.set(id, key);
    if (key) {
      // Keep a legacy encrypted copy in the database for older builds/rollbacks.
      try {
        const db = getDb();
        db.prepare(
          `INSERT INTO app_settings (key, value) VALUES ('ai_api_key_enc', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        ).run(encryptSecret(key));
        flushDb();
      } catch {
        /* the credential file is authoritative */
      }
      // Remember which provider this legacy blob belonged to.
      try {
        getDb()
          .prepare(
            `INSERT INTO app_settings (key, value) VALUES ('ai_api_key_provider', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`
          )
          .run(id);
      } catch {
        /* non-fatal */
      }
    }
  }

  /** Does this provider have a stored key? (Never decrypts into the renderer.) */
  hasCredential(provider: AIProviderId | string): boolean {
    const id = canonicalAiProvider(provider);
    if (credentialStore.status(id).hasKey) return true;
    // One-time fallback to the pre-1.16 single-key row.
    try {
      const db = getDb();
      const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get() as { value: string } | undefined;
      if (!row?.value) return false;
      const owner = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'`).get() as
        | { value: string }
        | undefined;
      return !owner?.value || canonicalAiProvider(owner.value) === id;
    } catch {
      return false;
    }
  }

  /** Masked credential status — the raw key never leaves the main process. */
  getCredentialStatus(provider?: AIProviderId | string): AiCredentialStatus {
    const id = canonicalAiProvider(provider ?? this.getSettings().ai.provider);
    const status = credentialStore.status(id);
    if (status.hasKey) return status;

    // Legacy single-key row → present it as this provider's credential.
    try {
      const db = getDb();
      const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get() as { value: string } | undefined;
      if (!row?.value) return status;
      const owner = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'`).get() as
        | { value: string }
        | undefined;
      if (owner?.value && canonicalAiProvider(owner.value) !== id) return status;
      const plain = String(decryptSecret(row.value) || '');
      if (!plain) return status;
      return { ...status, hasKey: true, maskedHint: maskApiKey(plain), scheme: 'aes-256-gcm' };
    } catch {
      return status;
    }
  }

  /** Delete the stored key for one provider. */
  clearCredential(provider?: AIProviderId | string): AiCredentialStatus {
    const id = canonicalAiProvider(provider ?? this.getSettings().ai.provider);
    credentialStore.clear(id);
    try {
      const db = getDb();
      db.prepare(`DELETE FROM app_settings WHERE key IN ('ai_api_key_enc', 'ai_api_key_provider')`).run();
      flushDb();
    } catch {
      /* nothing to clean up */
    }
    return this.getCredentialStatus(id);
  }

  /** Where settings and credentials live (shown as a subtle info line in Settings). */
  getStorageInfo(): { userDataPath: string; databasePath: string; credentialsPath: string; databaseFile: string } {
    const credentialsPath = credentialStore.status(this.getSettings().ai.provider).storagePath;
    const userDataPath = credentialStore.status('gemini').userDataPath;
    const databasePath = desktopDbPath();
    return {
      userDataPath,
      databasePath,
      credentialsPath,
      databaseFile: databasePath.split(/[\\/]/).pop() || 'control-center.db',
    };
  }

  /**
   * Connection probe against the currently saved provider (Settings → Test Connection).
   * Sends 128 output tokens so reasoning models routed by OpenRouter still emit text.
   */
  async testAiConnection(): Promise<AiConnectionTest> {
    const settings = this.getSettings();
    return testAiConnection(settings.ai, this.getApiKey(settings.ai.provider));
  }

  /** Live model catalogue for one provider (falls back to curated lists, never throws). */
  async listProviderModels(provider?: AIProviderId | string, baseUrl?: string): Promise<AiModelCatalog> {
    const settings = this.getSettings();
    const id = canonicalAiProvider(provider ?? settings.ai.provider);
    return listProviderModels(
      { ...settings.ai, provider: id, baseUrl: baseUrl || settings.ai.baseUrl },
      baseUrl || settings.ai.baseUrl,
      this.getApiKey(id)
    );
  }

  saveGitToken(rawToken: string): void {
    const db = getDb();
    const token = rawToken.trim();
    if (!token) {
      db.prepare(`DELETE FROM app_settings WHERE key = 'git_import_token_enc'`).run();
      return;
    }
    db.prepare(`
      INSERT INTO app_settings (key, value) VALUES ('git_import_token_enc', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(encryptSecret(token));
  }

  getGitToken(): string | null {
    const db = getDb();
    const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'git_import_token_enc'`).get() as { value: string } | undefined;
    if (!row) return null;
    return decryptSecret(row.value);
  }

  hasGitToken(): boolean {
    const db = getDb();
    return Boolean(db.prepare(`SELECT value FROM app_settings WHERE key = 'git_import_token_enc'`).get());
  }

  /** Decrypted key for one provider (defaults to the saved provider). Main-process only. */
  getApiKey(provider?: AIProviderId | string): string | null {
    const id = canonicalAiProvider(provider ?? this.getSettings().ai.provider);
    const stored = credentialStore.get(id);
    if (stored) return stored;

    // Legacy single-key row (pre-per-provider storage).
    const db = getDb();
    const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get() as { value: string } | undefined;
    if (!row?.value) return null;
    const owner = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'`).get() as
      | { value: string }
      | undefined;
    if (owner?.value && canonicalAiProvider(owner.value) !== id) return null;
    try {
      return decryptSecret(row.value);
    } catch {
      return null;
    }
  }
}

/**
 * Normalise the AI block: canonical provider id, trimmed base URL (default applied when empty),
 * mirrored `aiBaseUrl` and legacy `endpoint`.
 */
function normalizeSettings(settings: AppSettings): AppSettings {
  const resolved = resolveAiEndpoint({
    ...settings.ai,
    // The top-level mirror is only read when `ai.baseUrl` is absent (older payloads).
    baseUrl: settings.ai?.baseUrl || settings.aiBaseUrl || '',
  });
  const ai: AIProviderSettings = {
    ...settings.ai,
    provider: resolved.provider,
    baseUrl: resolved.baseUrl,
    // Legacy mirror kept so older code paths hit the exact same gateway.
    endpoint: resolved.baseUrl,
  };
  const requestedTimeout = Number(settings.aiTimeoutMs);
  const aiTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.max(1_000, Math.min(600_000, Math.floor(requestedTimeout)))
    : DEFAULT_SETTINGS.aiTimeoutMs;
  return { ...settings, ai, aiTimeoutMs, aiBaseUrl: resolved.baseUrl };
}
