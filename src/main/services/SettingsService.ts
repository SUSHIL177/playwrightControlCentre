import { randomUUID } from 'crypto';
import { encryptSecret, decryptSecret } from '../platform/runtime';
import {
  AiProfile,
  AiProfileInput,
  AppSettings,
  AIProviderSettings,
  AiConnectionTest,
  AiCredentialStatus,
  AiModelCatalog,
  AIProviderId,
  ArtifactRetentionResult,
} from '../../shared/types';
import { canonicalAiProvider, resolveAiEndpoint } from '../../shared/aiProviders';
import { listProviderModels, testAiConnection } from './AiProviderClient';
import { credentialStore, maskApiKey } from './CredentialStore';
import { desktopDbPath, flushDb, getDb, PersistentSqliteDB } from '../database/db';
import { artifactRetentionService } from './ArtifactRetentionService';

const DEFAULT_SETTINGS: AppSettings = {
  defaultProjectId: '',
  defaultBrowser: 'chromium',
  defaultEnvironment: 'staging',
  defaultHeaded: false,
  defaultWorkers: 4,
  defaultRetries: 1,
  reportRetentionDays: 30,
  artifactRetentionCount: 50,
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

interface AiProfileRow {
  id: string;
  name: string;
  provider: string;
  model: string;
  base_url: string;
  is_active: number;
  is_fallback: number;
  masked_key_hint: string;
  created_at: string;
  updated_at: string;
}

export interface AiFallbackTarget {
  id: string;
  name: string;
  provider: AIProviderId;
  model: string;
  baseUrl: string;
  apiKey: string | null;
}

export class SettingsService {
  getSettings(): AppSettings {
    const db = getDb();
    this.ensureDefaultProfile(db);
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

    const activeProfile = this.getActiveProfileRow(db);
    const merged = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...parsed,
      activeAiProfileId: activeProfile?.id || parsed.activeAiProfileId,
      ai: {
        ...DEFAULT_SETTINGS.ai,
        ...(parsed.ai || {}),
        ...(activeProfile
          ? {
              provider: canonicalAiProvider(activeProfile.provider),
              model: activeProfile.model,
              baseUrl: activeProfile.base_url,
              endpoint: activeProfile.base_url,
            }
          : {}),
        apiKeyConfigured: false,
      },
    } as AppSettings);

    // `apiKeyConfigured` reflects the active saved profile or the compatibility provider key.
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
   * One-time upgrade from the provider-level configuration/key to an encrypted default profile.
   * Existing profile rows are authoritative; only their safe masked hints live in SQLite.
   */
  private ensureDefaultProfile(db: PersistentSqliteDB): void {
    const profiles = db.prepare('SELECT id FROM ai_profiles LIMIT 1').all() as Array<{ id: string }>;
    if (profiles.length) {
      if (!this.getActiveProfileRow(db)) {
        const first = db.prepare('SELECT id FROM ai_profiles ORDER BY created_at ASC LIMIT 1').get() as { id?: string } | undefined;
        if (first?.id) {
          db.prepare('UPDATE ai_profiles SET is_active = 0').run();
          db.prepare('UPDATE ai_profiles SET is_active = 1 WHERE id = ?').run(first.id);
          this.writeSetting(db, 'active_ai_profile_id', first.id);
          flushDb();
        }
      }
      return;
    }

    let saved: Partial<AppSettings> = {};
    const settingsRow = db.prepare("SELECT value FROM app_settings WHERE key = 'main_settings'").get() as { value: string } | undefined;
    if (settingsRow?.value) {
      try { saved = JSON.parse(settingsRow.value) as AppSettings; } catch { saved = this.readMirrors(); }
    } else saved = this.readMirrors();
    const normalized = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...saved,
      ai: { ...DEFAULT_SETTINGS.ai, ...(saved.ai || {}) },
    } as AppSettings);
    const provider = canonicalAiProvider(normalized.ai.provider);
    const profileId = `profile-${randomUUID()}`;
    const legacyKey = this.readLegacyProviderKey(db, provider);
    if (legacyKey) credentialStore.setProfileKey(profileId, legacyKey);
    const credential = credentialStore.profileStatus(profileId);
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO ai_profiles (id, name, provider, model, base_url, is_active, is_fallback, masked_key_hint, created_at, updated_at)
      VALUES (?, 'Default profile', ?, ?, ?, 1, 0, ?, ?, ?)
    `).run(profileId, provider, normalized.ai.model, normalized.ai.baseUrl, credential.maskedHint, now, now);
    this.writeSetting(db, 'active_ai_profile_id', profileId);
    this.writeSetting(db, 'main_settings', JSON.stringify({ ...normalized, activeAiProfileId: profileId }));
    flushDb();
  }

  private readLegacyProviderKey(db: PersistentSqliteDB, provider: AIProviderId): string | null {
    const providerCredential = credentialStore.get(provider);
    if (providerCredential) return providerCredential;
    try {
      const row = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'").get() as { value?: string } | undefined;
      if (!row?.value) return null;
      const owner = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'").get() as { value?: string } | undefined;
      if (owner?.value && canonicalAiProvider(owner.value) !== provider) return null;
      return decryptSecret(row.value) || null;
    } catch {
      return null;
    }
  }

  private getActiveProfileRow(db = getDb()): AiProfileRow | null {
    const activeId = db.prepare("SELECT value FROM app_settings WHERE key = 'active_ai_profile_id'").get() as { value?: string } | undefined;
    if (activeId?.value) {
      const byId = db.prepare('SELECT * FROM ai_profiles WHERE id = ?').get(activeId.value) as AiProfileRow | undefined;
      if (byId) return byId;
    }
    const row = db.prepare('SELECT * FROM ai_profiles WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1').get() as AiProfileRow | undefined;
    return row || null;
  }

  private writeSetting(db: PersistentSqliteDB, key: string, value: string): void {
    db.prepare(`
      INSERT INTO app_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
  }

  /**
   * Persist settings and mirror the active profile. Provider changes create a new profile rather
   * than silently changing the identity/key of the existing saved profile.
   */
  saveSettings(settings: AppSettings): AppSettings {
    const db = getDb();
    this.ensureDefaultProfile(db);
    const next = normalizeSettings({ ...DEFAULT_SETTINGS, ...settings, ai: { ...DEFAULT_SETTINGS.ai, ...(settings.ai || {}) } });
    const activeId = String(settings.activeAiProfileId || this.getActiveProfileRow(db)?.id || '');
    let active = activeId
      ? db.prepare('SELECT * FROM ai_profiles WHERE id = ?').get(activeId) as AiProfileRow | undefined
      : undefined;

    if (!active) {
      const id = `profile-${randomUUID()}`;
      active = this.insertProfile(db, {
        id,
        name: 'Default profile',
        provider: next.ai.provider,
        model: next.ai.model,
        baseUrl: next.ai.baseUrl,
        active: true,
        fallback: false,
        maskedKeyHint: '',
      });
    } else if (canonicalAiProvider(active.provider) !== next.ai.provider) {
      // Preserve the old profile and its credential. Start a separate profile for the newly
      // selected provider and only copy that provider's compatibility key if one already exists.
      const id = `profile-${randomUUID()}`;
      const providerKey = credentialStore.get(next.ai.provider);
      if (providerKey) credentialStore.setProfileKey(id, providerKey);
      const hint = credentialStore.profileStatus(id).maskedHint;
      active = this.insertProfile(db, {
        id,
        name: `Default · ${next.ai.provider}`,
        provider: next.ai.provider,
        model: next.ai.model,
        baseUrl: next.ai.baseUrl,
        active: true,
        fallback: false,
        maskedKeyHint: hint,
      });
    } else {
      db.prepare(`
        UPDATE ai_profiles SET provider = ?, model = ?, base_url = ?, updated_at = ? WHERE id = ?
      `).run(next.ai.provider, next.ai.model, next.ai.baseUrl, new Date().toISOString(), active.id);
    }

    next.activeAiProfileId = active.id;
    db.prepare('UPDATE ai_profiles SET is_active = 0').run();
    db.prepare('UPDATE ai_profiles SET is_active = 1 WHERE id = ?').run(active.id);
    this.writeSetting(db, 'active_ai_profile_id', active.id);
    this.writeSetting(db, 'main_settings', JSON.stringify(next));
    this.writeSetting(db, 'ai_provider', next.ai.provider);
    this.writeSetting(db, 'ai_base_url', next.ai.baseUrl);
    this.writeSetting(db, 'ai_model', next.ai.model);
    flushDb();
    return this.getSettings();
  }

  private insertProfile(db: PersistentSqliteDB, profile: {
    id: string;
    name: string;
    provider: AIProviderId;
    model: string;
    baseUrl: string;
    active: boolean;
    fallback: boolean;
    maskedKeyHint: string;
  }): AiProfileRow {
    const now = new Date().toISOString();
    if (profile.active) db.prepare('UPDATE ai_profiles SET is_active = 0').run();
    db.prepare(`
      INSERT INTO ai_profiles (id, name, provider, model, base_url, is_active, is_fallback, masked_key_hint, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      profile.id,
      profile.name,
      profile.provider,
      profile.model,
      profile.baseUrl,
      profile.active ? 1 : 0,
      profile.fallback ? 1 : 0,
      profile.maskedKeyHint,
      now,
      now
    );
    return {
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      model: profile.model,
      base_url: profile.baseUrl,
      is_active: profile.active ? 1 : 0,
      is_fallback: profile.fallback ? 1 : 0,
      masked_key_hint: profile.maskedKeyHint,
      created_at: now,
      updated_at: now,
    };
  }

  /* ── Saved AI profiles and profile credentials ────────────────────────── */

  listAiProfiles(): AiProfile[] {
    const db = getDb();
    this.ensureDefaultProfile(db);
    const rows = db.prepare('SELECT * FROM ai_profiles ORDER BY is_active DESC, name COLLATE NOCASE ASC').all() as AiProfileRow[];
    return rows.map((row) => this.toProfile(row));
  }

  private toProfile(row: AiProfileRow): AiProfile {
    const credential = credentialStore.profileStatus(row.id);
    const maskedKeyHint = credential.maskedHint || row.masked_key_hint || '';
    return {
      id: row.id,
      name: row.name,
      provider: canonicalAiProvider(row.provider),
      model: row.model,
      baseUrl: row.base_url || '',
      active: Boolean(row.is_active),
      fallback: Boolean(row.is_fallback),
      hasApiKey: credential.hasKey,
      maskedKeyHint,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  saveAiProfile(input: AiProfileInput): AiProfile {
    const db = getDb();
    this.ensureDefaultProfile(db);
    const name = String(input?.name || '').trim().slice(0, 80);
    if (!name) throw new Error('AI profile name is required.');
    const endpoint = resolveAiEndpoint({
      provider: canonicalAiProvider(input.provider),
      model: String(input.model || '').trim(),
      baseUrl: String(input.baseUrl || '').trim(),
      endpoint: String(input.baseUrl || '').trim(),
    });
    const existingId = String(input.id || '').trim();
    const existing = existingId
      ? db.prepare('SELECT * FROM ai_profiles WHERE id = ?').get(existingId) as AiProfileRow | undefined
      : undefined;
    if (existingId && !existing) throw new Error('AI profile not found.');
    const id = existing?.id || `profile-${randomUUID()}`;
    const now = new Date().toISOString();
    const fallback = input.fallback === undefined ? Boolean(existing?.is_fallback) : Boolean(input.fallback);
    const submittedKey = String(input.apiKey || '').trim();

    if (submittedKey) credentialStore.setProfileKey(id, submittedKey);
    else if (existing && canonicalAiProvider(existing.provider) !== endpoint.provider) {
      // Never send a key saved for one provider to a newly selected provider by accident.
      credentialStore.clearProfileKey(id);
    }
    const credential = credentialStore.profileStatus(id);
    if (fallback) db.prepare('UPDATE ai_profiles SET is_fallback = 0').run();

    if (existing) {
      db.prepare(`
        UPDATE ai_profiles
           SET name = ?, provider = ?, model = ?, base_url = ?, is_fallback = ?, masked_key_hint = ?, updated_at = ?
         WHERE id = ?
      `).run(name, endpoint.provider, endpoint.model, endpoint.baseUrl, fallback ? 1 : 0, credential.maskedHint, now, id);
    } else {
      db.prepare(`
        INSERT INTO ai_profiles (id, name, provider, model, base_url, is_active, is_fallback, masked_key_hint, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
      `).run(id, name, endpoint.provider, endpoint.model, endpoint.baseUrl, fallback ? 1 : 0, credential.maskedHint, now, now);
    }
    flushDb();

    const saved = db.prepare('SELECT * FROM ai_profiles WHERE id = ?').get(id) as AiProfileRow;
    if (saved.is_active) this.activateAiProfile(id);
    return this.toProfile(saved);
  }

  activateAiProfile(profileId: string): AppSettings {
    const db = getDb();
    this.ensureDefaultProfile(db);
    const id = String(profileId || '').trim();
    const profile = db.prepare('SELECT * FROM ai_profiles WHERE id = ?').get(id) as AiProfileRow | undefined;
    if (!profile) throw new Error('AI profile not found.');
    db.prepare('UPDATE ai_profiles SET is_active = 0').run();
    db.prepare('UPDATE ai_profiles SET is_active = 1, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    this.writeSetting(db, 'active_ai_profile_id', id);
    flushDb();
    const current = this.getSettings();
    return this.saveSettings({
      ...current,
      activeAiProfileId: id,
      ai: {
        ...current.ai,
        provider: canonicalAiProvider(profile.provider),
        model: profile.model,
        baseUrl: profile.base_url,
        endpoint: profile.base_url,
      },
    });
  }

  deleteAiProfile(profileId: string): AiProfile[] {
    // Capture the active configuration before deleting its row. Calling getSettings() after the
    // last profile is removed would auto-create a default profile before this method creates its
    // replacement, leaving two competing active profiles.
    const settingsBeforeDelete = this.getSettings();
    const db = getDb();
    this.ensureDefaultProfile(db);
    const id = String(profileId || '').trim();
    const current = db.prepare('SELECT * FROM ai_profiles WHERE id = ?').get(id) as AiProfileRow | undefined;
    if (!current) throw new Error('AI profile not found.');
    const wasActive = Boolean(current.is_active) || this.getActiveProfileRow(db)?.id === id;
    credentialStore.clearProfileKey(id);
    db.prepare('DELETE FROM ai_profiles WHERE id = ?').run(id);
    flushDb();

    let profiles = db.prepare('SELECT * FROM ai_profiles ORDER BY is_fallback DESC, created_at ASC').all() as AiProfileRow[];
    if (!profiles.length) {
      const settings = settingsBeforeDelete;
      const replacementId = `profile-${randomUUID()}`;
      const providerKey = credentialStore.get(settings.ai.provider);
      if (providerKey) credentialStore.setProfileKey(replacementId, providerKey);
      this.insertProfile(db, {
        id: replacementId,
        name: 'Default profile',
        provider: settings.ai.provider,
        model: settings.ai.model,
        baseUrl: settings.ai.baseUrl,
        active: true,
        fallback: false,
        maskedKeyHint: credentialStore.profileStatus(replacementId).maskedHint,
      });
      this.writeSetting(db, 'active_ai_profile_id', replacementId);
      profiles = db.prepare('SELECT * FROM ai_profiles ORDER BY is_active DESC').all() as AiProfileRow[];
    } else if (wasActive) {
      const next = profiles.find((row) => row.is_fallback) || profiles[0];
      this.activateAiProfile(next.id);
      profiles = db.prepare('SELECT * FROM ai_profiles ORDER BY is_active DESC, name COLLATE NOCASE ASC').all() as AiProfileRow[];
    }
    flushDb();
    return profiles.map((row) => this.toProfile(row));
  }

  async testAiProfile(profileId: string): Promise<AiConnectionTest> {
    const db = getDb();
    this.ensureDefaultProfile(db);
    const row = db.prepare('SELECT * FROM ai_profiles WHERE id = ?').get(String(profileId || '').trim()) as AiProfileRow | undefined;
    if (!row) throw new Error('AI profile not found.');
    const current = this.getSettings();
    const provider = canonicalAiProvider(row.provider);
    const apiKey = credentialStore.getProfileKey(row.id) || credentialStore.get(provider) || this.readLegacyProviderKey(db, provider);
    const ai = {
      ...current.ai,
      provider,
      model: row.model,
      baseUrl: row.base_url,
      endpoint: row.base_url,
      apiKeyConfigured: Boolean(apiKey),
    };
    return testAiConnection(ai, apiKey);
  }

  /** Main-process-only fallback settings/key; callers must not return the API key to the renderer. */
  getFallbackAiProfile(excludeProfileId?: string): AiFallbackTarget | null {
    const db = getDb();
    this.ensureDefaultProfile(db);
    const row = db.prepare('SELECT * FROM ai_profiles WHERE is_fallback = 1 ORDER BY updated_at DESC LIMIT 1').get() as AiProfileRow | undefined;
    if (!row || row.id === excludeProfileId || this.getActiveProfileRow(db)?.id === row.id) return null;
    const provider = canonicalAiProvider(row.provider);
    const apiKey = credentialStore.getProfileKey(row.id) || credentialStore.get(provider) || this.readLegacyProviderKey(db, provider);
    return { id: row.id, name: row.name, provider, model: row.model, baseUrl: row.base_url || '', apiKey };
  }

  /**
   * Persist settings. The AI Base URL is normalised here and mirrored to the legacy endpoint.
   * Profile credential payloads are never written to SQLite; only `masked_key_hint` is stored.
   */

  /* ── compatibility per-provider credentials ───────────────────────────── */

  /** Store a key for the selected provider and the active profile (if it uses that provider). */
  saveApiKey(rawApiKey: string, provider?: AIProviderId | string): void {
    const activeSettings = this.getSettings();
    const id = canonicalAiProvider(provider ?? activeSettings.ai.provider);
    const key = String(rawApiKey || '').trim();
    credentialStore.set(id, key);
    const db = getDb();
    const active = this.getActiveProfileRow(db);
    if (active && canonicalAiProvider(active.provider) === id) {
      credentialStore.setProfileKey(active.id, key);
      const status = credentialStore.profileStatus(active.id);
      db.prepare('UPDATE ai_profiles SET masked_key_hint = ?, updated_at = ? WHERE id = ?')
        .run(status.maskedHint, new Date().toISOString(), active.id);
    }
    if (key) {
      // Keep an encrypted compatibility copy for older builds/rollbacks.
      this.writeSetting(db, 'ai_api_key_enc', encryptSecret(key));
      this.writeSetting(db, 'ai_api_key_provider', id);
    } else {
      const owner = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'").get() as { value?: string } | undefined;
      if (!owner?.value || canonicalAiProvider(owner.value) === id) {
        db.prepare("DELETE FROM app_settings WHERE key IN ('ai_api_key_enc', 'ai_api_key_provider')").run();
      }
    }
    flushDb();
  }

  /** Does this provider have a stored active-profile, provider-level or legacy key? */
  hasCredential(provider: AIProviderId | string): boolean {
    const id = canonicalAiProvider(provider);
    const active = this.getActiveProfileRow();
    if (active && canonicalAiProvider(active.provider) === id && credentialStore.profileStatus(active.id).hasKey) return true;
    if (credentialStore.status(id).hasKey) return true;
    try {
      const db = getDb();
      const row = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'").get() as { value: string } | undefined;
      if (!row?.value) return false;
      const owner = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'").get() as { value: string } | undefined;
      return !owner?.value || canonicalAiProvider(owner.value) === id;
    } catch {
      return false;
    }
  }

  /** Masked credential status — raw keys never leave the main process. */
  getCredentialStatus(provider?: AIProviderId | string): AiCredentialStatus {
    const id = canonicalAiProvider(provider ?? this.getSettings().ai.provider);
    const status = credentialStore.status(id);
    const active = this.getActiveProfileRow();
    if (active && canonicalAiProvider(active.provider) === id) {
      const profileStatus = credentialStore.profileStatus(active.id);
      if (profileStatus.hasKey) {
        return {
          ...status,
          hasKey: true,
          maskedHint: profileStatus.maskedHint || active.masked_key_hint || status.maskedHint,
          updatedAt: profileStatus.updatedAt || active.updated_at,
          scheme: profileStatus.scheme,
        };
      }
    }
    if (status.hasKey) return status;

    // Legacy single-key row → present it as this provider's credential.
    try {
      const db = getDb();
      const row = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'").get() as { value: string } | undefined;
      if (!row?.value) return status;
      const owner = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'").get() as { value: string } | undefined;
      if (owner?.value && canonicalAiProvider(owner.value) !== id) return status;
      const plain = String(decryptSecret(row.value) || '');
      if (!plain) return status;
      return { ...status, hasKey: true, maskedHint: maskApiKey(plain), scheme: 'aes-256-gcm' };
    } catch {
      return status;
    }
  }

  /** Delete the selected provider key and its active-profile copy. */
  clearCredential(provider?: AIProviderId | string): AiCredentialStatus {
    const id = canonicalAiProvider(provider ?? this.getSettings().ai.provider);
    credentialStore.clear(id);
    const db = getDb();
    const active = this.getActiveProfileRow(db);
    if (active && canonicalAiProvider(active.provider) === id) {
      credentialStore.clearProfileKey(active.id);
      db.prepare('UPDATE ai_profiles SET masked_key_hint = ?, updated_at = ? WHERE id = ?')
        .run('', new Date().toISOString(), active.id);
    }
    db.prepare("DELETE FROM app_settings WHERE key IN ('ai_api_key_enc', 'ai_api_key_provider')").run();
    flushDb();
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

  /** Connection probe against the currently active saved profile. */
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

  /** Remove old artifacts using the configured retention count (default: 50). */
  cleanOldArtifacts(): ArtifactRetentionResult {
    const count = this.getSettings().artifactRetentionCount;
    return artifactRetentionService.cleanOldArtifacts(count);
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

  /** Decrypted key for one provider (defaults to active profile). Main-process only. */
  getApiKey(provider?: AIProviderId | string): string | null {
    const id = canonicalAiProvider(provider ?? this.getSettings().ai.provider);
    const active = this.getActiveProfileRow();
    if (active && canonicalAiProvider(active.provider) === id) {
      const profileKey = credentialStore.getProfileKey(active.id);
      if (profileKey) return profileKey;
    }
    const stored = credentialStore.get(id);
    if (stored) return stored;

    const db = getDb();
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'").get() as { value: string } | undefined;
    if (!row?.value) return null;
    const owner = db.prepare("SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'").get() as { value: string } | undefined;
    if (owner?.value && canonicalAiProvider(owner.value) !== id) return null;
    try {
      return decryptSecret(row.value);
    } catch {
      return null;
    }
  }
}

/**
 * Normalise AI settings, timeout and artifact retention. The current profile API key never
 * enters this object; `apiKeyConfigured` is calculated from safe credential metadata on read.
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
    endpoint: resolved.baseUrl,
  };
  const requestedTimeout = Number(settings.aiTimeoutMs);
  const aiTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.max(1_000, Math.min(600_000, Math.floor(requestedTimeout)))
    : DEFAULT_SETTINGS.aiTimeoutMs;
  const requestedRetention = Number(settings.artifactRetentionCount);
  const artifactRetentionCount = Number.isFinite(requestedRetention)
    ? Math.max(1, Math.min(2_000, Math.floor(requestedRetention)))
    : DEFAULT_SETTINGS.artifactRetentionCount;
  return {
    ...settings,
    ai,
    aiTimeoutMs,
    artifactRetentionCount,
    activeAiProfileId: settings.activeAiProfileId || undefined,
    aiBaseUrl: resolved.baseUrl,
  };
}
