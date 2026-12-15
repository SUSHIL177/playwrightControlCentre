"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsService = void 0;
const runtime_1 = require("../platform/runtime");
const aiProviders_1 = require("../../shared/aiProviders");
const AiProviderClient_1 = require("./AiProviderClient");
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
        const hasKey = Boolean(db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get());
        if (!row) {
            return normalizeSettings({ ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, apiKeyConfigured: hasKey } });
        }
        const parsed = JSON.parse(row.value);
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
    saveSettings(settings) {
        const db = (0, db_1.getDb)();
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
    async testAiConnection() {
        const settings = this.getSettings();
        return (0, AiProviderClient_1.testAiConnection)(settings.ai, this.getApiKey());
    }
    saveApiKey(rawApiKey) {
        const db = (0, db_1.getDb)();
        if (!rawApiKey.trim()) {
            db.prepare(`DELETE FROM app_settings WHERE key = 'ai_api_key_enc'`).run();
            return;
        }
        const payload = (0, runtime_1.encryptSecret)(rawApiKey.trim());
        db.prepare(`
      INSERT INTO app_settings (key, value) VALUES ('ai_api_key_enc', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(payload);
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
    getApiKey() {
        const db = (0, db_1.getDb)();
        const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'ai_api_key_enc'`).get();
        if (!row)
            return null;
        return (0, runtime_1.decryptSecret)(row.value);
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
    return { ...settings, ai, aiBaseUrl: resolved.baseUrl };
}
