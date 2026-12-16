"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.credentialStore = exports.CredentialStore = exports.CREDENTIAL_FILE_NAME = void 0;
exports.credentialsRoot = credentialsRoot;
exports.credentialsFilePath = credentialsFilePath;
exports.maskApiKey = maskApiKey;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const runtime_1 = require("../platform/runtime");
const tenant_1 = require("../platform/tenant");
const aiProviders_1 = require("../../shared/aiProviders");
/**
 * Per-provider API key storage.
 *
 * Keys are encrypted with Electron `safeStorage.encryptString()` when the OS keychain is
 * available (Windows DPAPI / macOS Keychain / libsecret). Only when that is unavailable
 * (headless Linux, CI, the hosted web server) do we fall back to `encryptSecret()`, which
 * is AES-256-GCM with a key file stored beside the data root — never plaintext.
 *
 * The renderer only ever sees a masked hint (`sk-or-••••••••89ab`); raw keys never leave
 * this process.
 *
 * File: `<userData>/credentials.enc.json` (desktop) / `<tenantRoot>/credentials.enc.json`
 * (hosted web mode, one file per user).
 */
exports.CREDENTIAL_FILE_NAME = 'credentials.enc.json';
const FILE_VERSION = 2;
/** Root that holds `credentials.enc.json` — the tenant root in web mode, the data root on desktop. */
function credentialsRoot() {
    const ctx = (0, tenant_1.tenantContext)();
    return ctx ? ctx.tenantRoot : (0, tenant_1.defaultDataRoot)();
}
function credentialsFilePath() {
    return path_1.default.join(credentialsRoot(), exports.CREDENTIAL_FILE_NAME);
}
function readFileSafe() {
    const file = credentialsFilePath();
    try {
        if (!fs_1.default.existsSync(file))
            return { version: FILE_VERSION, credentials: {}, profiles: {} };
        const parsed = JSON.parse(fs_1.default.readFileSync(file, 'utf-8'));
        if (!parsed || typeof parsed !== 'object') {
            return { version: FILE_VERSION, credentials: {}, profiles: {} };
        }
        return {
            version: FILE_VERSION,
            credentials: parsed.credentials && typeof parsed.credentials === 'object' ? parsed.credentials : {},
            profiles: parsed.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {},
        };
    }
    catch (err) {
        console.error('[Credentials] Could not read credentials.enc.json:', err);
        return { version: FILE_VERSION, credentials: {}, profiles: {} };
    }
}
function writeFileSafe(data) {
    const file = credentialsFilePath();
    fs_1.default.mkdirSync(path_1.default.dirname(file), { recursive: true, mode: 0o700 });
    const payload = JSON.stringify({ version: FILE_VERSION, credentials: data.credentials, profiles: data.profiles }, null, 2);
    fs_1.default.writeFileSync(file, payload, { encoding: 'utf-8', mode: 0o600 });
}
/** `sk-or-v1-…89ab` → `sk-or-••••••••89ab` (never enough to reconstruct the key). */
function maskApiKey(raw) {
    const key = String(raw || '').trim();
    if (!key)
        return '';
    // Keep a provider-ish prefix when the key uses the common `sk-<vendor>-…` shape.
    const prefixMatch = key.match(/^sk-[a-z]{2,10}-/i);
    const prefix = prefixMatch ? prefixMatch[0] : key.length > 12 ? key.slice(0, 4) : '';
    const tail = key.length > 4 ? key.slice(-4) : '';
    if (!prefix && !tail)
        return '••••••••';
    return `${prefix}${'•'.repeat(8)}${tail}`;
}
function decode(payload) {
    if (payload.startsWith('sha:')) {
        // Decrypted by the runtime helper, which understands every historical envelope.
        return (0, runtime_1.decryptSecret)(`enc:safe:${payload.slice(4)}`);
    }
    if (payload.startsWith('gcm:')) {
        return (0, runtime_1.decryptSecret)(`enc:gcm:${payload.slice(4)}`);
    }
    return (0, runtime_1.decryptSecret)(payload);
}
/** Encrypt with safeStorage when possible, otherwise the AES-GCM fallback envelope. */
function encode(raw) {
    const envelope = (0, runtime_1.encryptSecret)(raw);
    if (envelope.startsWith('enc:safe:')) {
        return { cipher: `sha:${envelope.slice('enc:safe:'.length)}`, scheme: 'safeStorage' };
    }
    if (envelope.startsWith('enc:gcm:')) {
        return { cipher: `gcm:${envelope.slice('enc:gcm:'.length)}`, scheme: 'aes-256-gcm' };
    }
    return { cipher: `gcm:${envelope}`, scheme: 'aes-256-gcm' };
}
class CredentialStore {
    /** Store (or replace) the key for one provider. Empty input clears it. */
    set(provider, rawKey) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider);
        const data = readFileSafe();
        const key = String(rawKey || '').trim();
        if (!key) {
            delete data.credentials[id];
            writeFileSafe(data);
            return;
        }
        const { cipher, scheme } = encode(key);
        data.credentials[id] = {
            cipher,
            scheme,
            hint: maskApiKey(key),
            updatedAt: new Date().toISOString(),
        };
        writeFileSafe(data);
    }
    /** Decrypted key for one provider, or null when nothing is stored / decryption fails. */
    get(provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider);
        const record = readFileSafe().credentials[id];
        if (!record?.cipher)
            return null;
        try {
            const plain = decode(record.cipher).trim();
            return plain || null;
        }
        catch (err) {
            console.error('[Credentials] Could not decrypt the stored key:', err);
            return null;
        }
    }
    /** Remove the stored key for one provider. */
    clear(provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider);
        const data = readFileSafe();
        if (!data.credentials[id])
            return;
        delete data.credentials[id];
        writeFileSafe(data);
    }
    /** Store a separately encrypted key for one saved AI profile. */
    setProfileKey(profileId, rawKey) {
        const id = this.safeProfileId(profileId);
        const key = String(rawKey || '').trim();
        const data = readFileSafe();
        if (!key) {
            delete data.profiles[id];
            writeFileSafe(data);
            return;
        }
        const { cipher, scheme } = encode(key);
        data.profiles[id] = { cipher, scheme, hint: maskApiKey(key), updatedAt: new Date().toISOString() };
        writeFileSafe(data);
    }
    /** Main-process only: decrypted credential for one saved profile. */
    getProfileKey(profileId) {
        const record = readFileSafe().profiles[this.safeProfileId(profileId)];
        if (!record?.cipher)
            return null;
        try {
            return decode(record.cipher).trim() || null;
        }
        catch (err) {
            console.error('[Credentials] Could not decrypt the saved-profile key:', err);
            return null;
        }
    }
    clearProfileKey(profileId) {
        const id = this.safeProfileId(profileId);
        const data = readFileSafe();
        if (!data.profiles[id])
            return;
        delete data.profiles[id];
        writeFileSafe(data);
    }
    /** Safe profile-key status for SQLite mirrors and renderer tables; never returns the secret. */
    profileStatus(profileId) {
        const record = readFileSafe().profiles[this.safeProfileId(profileId)];
        if (!record?.cipher)
            return { hasKey: false, maskedHint: '' };
        let maskedHint = record.hint || '';
        try {
            const plain = decode(record.cipher).trim();
            if (plain)
                maskedHint = maskApiKey(plain);
        }
        catch {
            /* Keep the stored mask if this profile was created on another machine. */
        }
        return { hasKey: true, maskedHint: maskedHint || '••••••••', updatedAt: record.updatedAt, scheme: record.scheme };
    }
    safeProfileId(profileId) {
        const id = String(profileId || '').trim();
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(id))
            throw new Error('Invalid AI profile id.');
        return id;
    }
    /** Never returns the raw key — only whether one exists plus a masked hint and the file path. */
    status(provider) {
        const id = (0, aiProviders_1.canonicalAiProvider)(provider);
        const record = readFileSafe().credentials[id];
        const storagePath = credentialsFilePath();
        if (!record?.cipher) {
            return { provider: id, hasKey: false, maskedHint: '', storagePath, userDataPath: credentialsRoot() };
        }
        // Prefer a fresh hint computed from the decrypted value so an edited/legacy record is
        // always rendered accurately; fall back to the stored hint when decryption is impossible.
        let maskedHint = record.hint || '';
        try {
            const plain = decode(record.cipher).trim();
            if (plain)
                maskedHint = maskApiKey(plain);
        }
        catch {
            /* keep the stored hint */
        }
        return {
            provider: id,
            hasKey: true,
            maskedHint: maskedHint || '••••••••',
            storagePath,
            userDataPath: credentialsRoot(),
            updatedAt: record.updatedAt,
            scheme: record.scheme,
        };
    }
}
exports.CredentialStore = CredentialStore;
exports.credentialStore = new CredentialStore();
exports.default = exports.credentialStore;
