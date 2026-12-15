"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsService = void 0;
const runtime_1 = require("../platform/runtime");
const aiProviders_1 = require("../../shared/aiProviders");
const AiProviderClient_1 = require("./AiProviderClient");
const CredentialStore_1 = require("./CredentialStore");
const db_1 = require("../database/db");
const DEFAULT_SETTINGS = {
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
class SettingsService {
    getSettings() {
        const db = (0, db_1.getDb)();
        const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'main_settings'`).get();
        let parsed = {};
        if (row?.value) {
            try {
                parsed = JSON.parse(row.value);
            }
            catch {
                // Corrupt row — fall back to the per-field mirrors written by saveSettings().
                parsed = this.readMirrors();
            }
        }
        else {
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
        });
        // `apiKeyConfigured` reflects the credential stored for the provider currently selected.
        const provider = (0, aiProviders_1.canonicalAiProvider)(merged.ai.provider);
        return {
            ...merged,
            ai: { ...merged.ai, apiKeyConfigured: this.hasCredential(provider) },
            aiBaseUrl: merged.ai.baseUrl,
        };
    }
    /** Sanity mirror of the AI trio in `app_settings` (survives a corrupt JSON blob). */
    readMirrors() {
        try {
            const db = (0, db_1.getDb)();
            const read = (key) => {
                const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
                return row?.value ?? null;
            };
            const provider = read('ai_provider');
            const baseUrl = read('ai_base_url');
            const model = read('ai_model');
            if (!provider && !baseUrl && !model)
                return {};
            return {
                ai: {
                    ...DEFAULT_SETTINGS.ai,
                    provider: (0, aiProviders_1.canonicalAiProvider)(provider || DEFAULT_SETTINGS.ai.provider),
                    baseUrl: baseUrl || '',
                    endpoint: baseUrl || '',
                    model: model || DEFAULT_SETTINGS.ai.model,
                },
                aiBaseUrl: baseUrl || '',
            };
        }
        catch {
            return {};
        }
    }
    /**
     * Persist settings. The AI Base URL is normalised here (trimmed, trailing slashes removed,
     * provider default applied when empty) and mirrored to the legacy `endpoint` field so older
     * code paths keep pointing at exactly the same gateway.
     */
    saveSettings(settings) {
        const db = (0, db_1.getDb)();
        const next = normalizeSettings(settings);
        const write = (key, value) => db
            .prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
            .run(key, value);
        // Canonical JSON blob + human-readable mirrors of the non-secret AI settings.
        write('main_settings', JSON.stringify(next));
        write('ai_provider', next.ai.provider);
        write('ai_base_url', next.ai.baseUrl);
        write('ai_model', next.ai.model);
        // Settings are the one thing users expect to survive a crash — flush synchronously.
        (0, db_1.flushDb)();
        return this.getSettings();
    }
    /* ── per-provider credentials (encrypted, masked over IPC) ─────────────── */
    /** Store the key for one provider (defaults to the saved provider). Empty input clears it. */
    saveApiKey(rawApiKey, provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider ?? this.getSettings().ai.provider);
        const key = String(rawApiKey || '').trim();
        CredentialStore_1.credentialStore.set(id, key);
        if (key) {
            // Keep a legacy encrypted copy in the database for older builds/rollbacks.
            try {
                const db = (0, db_1.getDb)();
                db.prepare(`INSERT INTO app_settings (key, value) VALUES ('ai_api_key_enc', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run((0, runtime_1.encryptSecret)(key));
                (0, db_1.flushDb)();
            }
            catch {
                /* the credential file is authoritative */
            }
            // Remember which provider this legacy blob belonged to.
            try {
                (0, db_1.getDb)()
                    .prepare(`INSERT INTO app_settings (key, value) VALUES ('ai_api_key_provider', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
                    .run(id);
            }
            catch {
                /* non-fatal */
            }
        }
    }
    /** Does this provider have a stored key? (Never decrypts into the renderer.) */
    hasCredential(provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider);
        if (CredentialStore_1.credentialStore.status(id).hasKey)
            return true;
        // One-time fallback to the pre-1.16 single-key row.
        try {
            const db = (0, db_1.getDb)();
            const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get();
            if (!row?.value)
                return false;
            const owner = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'`).get();
            return !owner?.value || (0, aiProviders_1.canonicalAiProvider)(owner.value) === id;
        }
        catch {
            return false;
        }
    }
    /** Masked credential status — the raw key never leaves the main process. */
    getCredentialStatus(provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider ?? this.getSettings().ai.provider);
        const status = CredentialStore_1.credentialStore.status(id);
        if (status.hasKey)
            return status;
        // Legacy single-key row → present it as this provider's credential.
        try {
            const db = (0, db_1.getDb)();
            const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get();
            if (!row?.value)
                return status;
            const owner = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'`).get();
            if (owner?.value && (0, aiProviders_1.canonicalAiProvider)(owner.value) !== id)
                return status;
            const plain = String((0, runtime_1.decryptSecret)(row.value) || '');
            if (!plain)
                return status;
            return { ...status, hasKey: true, maskedHint: (0, CredentialStore_1.maskApiKey)(plain), scheme: 'aes-256-gcm' };
        }
        catch {
            return status;
        }
    }
    /** Delete the stored key for one provider. */
    clearCredential(provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider ?? this.getSettings().ai.provider);
        CredentialStore_1.credentialStore.clear(id);
        try {
            const db = (0, db_1.getDb)();
            db.prepare(`DELETE FROM app_settings WHERE key IN ('ai_api_key_enc', 'ai_api_key_provider')`).run();
            (0, db_1.flushDb)();
        }
        catch {
            /* nothing to clean up */
        }
        return this.getCredentialStatus(id);
    }
    /** Where settings and credentials live (shown as a subtle info line in Settings). */
    getStorageInfo() {
        const credentialsPath = CredentialStore_1.credentialStore.status(this.getSettings().ai.provider).storagePath;
        const userDataPath = CredentialStore_1.credentialStore.status('gemini').userDataPath;
        const databasePath = (0, db_1.desktopDbPath)();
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
    async testAiConnection() {
        const settings = this.getSettings();
        return (0, AiProviderClient_1.testAiConnection)(settings.ai, this.getApiKey(settings.ai.provider));
    }
    /** Live model catalogue for one provider (falls back to curated lists, never throws). */
    async listProviderModels(provider, baseUrl) {
        const settings = this.getSettings();
        const id = (0, aiProviders_1.canonicalAiProvider)(provider ?? settings.ai.provider);
        return (0, AiProviderClient_1.listProviderModels)({ ...settings.ai, provider: id, baseUrl: baseUrl || settings.ai.baseUrl }, baseUrl || settings.ai.baseUrl, this.getApiKey(id));
    }
    saveGitToken(rawToken) {
        const db = (0, db_1.getDb)();
        const token = rawToken.trim();
        if (!token) {
            db.prepare(`DELETE FROM app_settings WHERE key = 'git_import_token_enc'`).run();
            return;
        }
        db.prepare(`
      INSERT INTO app_settings (key, value) VALUES ('git_import_token_enc', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run((0, runtime_1.encryptSecret)(token));
    }
    getGitToken() {
        const db = (0, db_1.getDb)();
        const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'git_import_token_enc'`).get();
        if (!row)
            return null;
        return (0, runtime_1.decryptSecret)(row.value);
    }
    hasGitToken() {
        const db = (0, db_1.getDb)();
        return Boolean(db.prepare(`SELECT value FROM app_settings WHERE key = 'git_import_token_enc'`).get());
    }
    /** Decrypted key for one provider (defaults to the saved provider). Main-process only. */
    getApiKey(provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider ?? this.getSettings().ai.provider);
        const stored = CredentialStore_1.credentialStore.get(id);
        if (stored)
            return stored;
        // Legacy single-key row (pre-per-provider storage).
        const db = (0, db_1.getDb)();
        const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get();
        if (!row?.value)
            return null;
        const owner = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_provider'`).get();
        if (owner?.value && (0, aiProviders_1.canonicalAiProvider)(owner.value) !== id)
            return null;
        try {
            return (0, runtime_1.decryptSecret)(row.value);
        }
        catch {
            return null;
        }
    }
}
exports.SettingsService = SettingsService;
/**
 * Normalise the AI block: canonical provider id, trimmed base URL (default applied when empty),
 * mirrored `aiBaseUrl` and legacy `endpoint`.
 */
function normalizeSettings(settings) {
    const resolved = (0, aiProviders_1.resolveAiEndpoint)({
        ...settings.ai,
        // The top-level mirror is only read when `ai.baseUrl` is absent (older payloads).
        baseUrl: settings.ai?.baseUrl || settings.aiBaseUrl || '',
    });
    const ai = {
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
