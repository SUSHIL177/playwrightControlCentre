import { encryptSecret, decryptSecret } from '../platform/runtime';
import { AppSettings, AIProviderSettings, AiConnectionTest } from '../../shared/types';
import { resolveAiEndpoint } from '../../shared/aiProviders';
import { testAiConnection } from './AiProviderClient';
import { getDb } from '../database/db';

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
    const hasKey = Boolean(db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get());

    if (!row) {
      return normalizeSettings({ ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, apiKeyConfigured: hasKey } });
    }
    const parsed = JSON.parse(row.value) as AppSettings;
    return normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...parsed,
      ai: {
        ...DEFAULT_SETTINGS.ai,
        ...(parsed.ai || {}),
        apiKeyConfigured: hasKey,
      },
    });
  }

  /**
   * Persist settings. The AI Base URL is normalised here (trimmed, trailing slashes removed,
   * provider default applied when empty) and mirrored to the legacy `endpoint` field so older
   * code paths keep pointing at exactly the same gateway.
   */
  saveSettings(settings: AppSettings): AppSettings {
    const db = getDb();
    const next = normalizeSettings({
      ...settings,
      ai: { ...settings.ai, apiKeyConfigured: this.getSettings().ai.apiKeyConfigured },
    });
    db.prepare(`
      INSERT INTO app_settings (key, value) VALUES ('main_settings', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify(next));
    return this.getSettings();
  }

  /** Minimal 1-token round-trip against the currently saved provider (Settings → Test Connection). */
  async testAiConnection(): Promise<AiConnectionTest> {
    const settings = this.getSettings();
    return testAiConnection(settings.ai, this.getApiKey());
  }

  saveApiKey(rawApiKey: string): void {
    const db = getDb();
    if (!rawApiKey.trim()) {
      db.prepare(`DELETE FROM app_settings WHERE key = 'ai_api_key_enc'`).run();
      return;
    }
    const payload = encryptSecret(rawApiKey.trim());

    db.prepare(`
      INSERT INTO app_settings (key, value) VALUES ('ai_api_key_enc', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(payload);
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

  getApiKey(): string | null {
    const db = getDb();
    const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get() as { value: string } | undefined;
    if (!row) return null;
    return decryptSecret(row.value);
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
  return { ...settings, ai, aiBaseUrl: resolved.baseUrl };
}
