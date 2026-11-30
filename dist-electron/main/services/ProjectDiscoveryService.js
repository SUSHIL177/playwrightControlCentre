"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProjectDiscoveryService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
const util_1 = require("util");
const crypto_1 = require("crypto");
const db_1 = require("../database/db");
const pathSecurity_1 = require("../utils/pathSecurity");
const tenant_1 = require("../platform/tenant");
const FrameworkAuditService_1 = require("./FrameworkAuditService");
const execFileAsync = (0, util_1.promisify)(child_process_1.execFile);
function scrubSecret(text, secret) {
    if (!secret)
        return text;
    let out = text;
    // Raw token and its base64 form both appear in git's stderr on auth failures.
    out = out.split(secret).join('***');
    const b64 = Buffer.from(secret, 'utf8').toString('base64');
    out = out.split(b64).join('***');
    return out;
}
class ProjectDiscoveryService {
    /**
     * Clone a git repository into the user's workspace and import it as a project.
     * Authentication: an optional access token is passed via git's one-shot
     * `http.extraHeader` config flag (Basic auth) so the credential is never
     * persisted to the clone's .git/config. Embedded credentials in URLs are refused.
     * The token is scrubbed from every error message that surfaces in the UI.
     */
    async importProjectFromGit(opts) {
        const url = String(opts?.url || '').trim();
        const token = typeof opts?.token === 'string' ? opts.token.trim() : '';
        const branch = typeof opts?.branch === 'string' ? opts.branch.trim() : '';
        if (!url)
            throw new Error('Repository URL is required.');
        if (url.length > 500 || /[\r\n\t]/.test(url)) {
            throw new Error('Repository URL contains invalid characters.');
        }
        const web = (0, tenant_1.isWebTenant)();
        const isHttps = /^https:\/\//i.test(url);
        const isLocal = !web && (path_1.default.isAbsolute(url) || /^file:\/\//i.test(url));
        if (!isHttps && !isLocal) {
            throw new Error(web
                ? 'Hosted pacc only clones HTTPS git URLs (e.g. https://github.com/org/repo.git).'
                : 'Only https:// URLs, file:// URLs or absolute local paths are supported.');
        }
        if (isHttps && /^https:\/\/[^/\s]+@/i.test(url)) {
            throw new Error('Repository URL must not embed credentials — use the access-token field instead.');
        }
        if (branch && !/^[A-Za-z0-9._/-]+$/.test(branch)) {
            throw new Error('Branch contains invalid characters.');
        }
        const cleaned = url.replace(/\.git\/?$/, '').replace(/\/+$/, '');
        const baseName = (path_1.default.basename(cleaned) || 'repo').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'repo';
        fs_1.default.mkdirSync((0, tenant_1.reposRoot)(), { recursive: true, mode: 0o700 });
        const dest = (0, tenant_1.reposRoot)(`${baseName}-${(0, crypto_1.randomBytes)(3).toString('hex')}`);
        const gitBin = process.env.PACC_GIT_BIN || 'git';
        const args = ['clone', '--depth', '1'];
        if (branch)
            args.push('--branch', branch);
        args.push(url, dest);
        // Token travels via git's GIT_CONFIG_* env mechanism — never argv (invisible to `ps`),
        // never the remote URL (not persisted in .git/config).
        const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
        if (isHttps && token) {
            const host = url.split('/')[2] || '';
            const username = /gitlab/i.test(host) ? 'oauth2' : 'x-access-token';
            const basic = Buffer.from(`${username}:${token}`, 'utf8').toString('base64');
            env.GIT_CONFIG_COUNT = '1';
            env.GIT_CONFIG_KEY_0 = 'http.extraHeader';
            env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
        }
        try {
            await execFileAsync(gitBin, args, {
                timeout: 10 * 60 * 1000,
                maxBuffer: 16 * 1024 * 1024,
                env,
            });
        }
        catch (err) {
            try {
                fs_1.default.rmSync(dest, { recursive: true, force: true });
            }
            catch {
                /* best effort */
            }
            const raw = String(err?.stderr || err?.message || err);
            throw new Error(`Git clone failed: ${scrubSecret(raw.trim(), token)}`);
        }
        try {
            return await this.importProject(dest);
        }
        catch (err) {
            try {
                fs_1.default.rmSync(dest, { recursive: true, force: true });
            }
            catch {
                /* best effort */
            }
            throw err;
        }
    }
    async importProject(rawPath) {
        const rootPath = (0, pathSecurity_1.normalizeWinPath)(rawPath);
        if (!fs_1.default.existsSync(rootPath) || !fs_1.default.statSync(rootPath).isDirectory()) {
            throw new Error(`Directory does not exist: ${rootPath}`);
        }
        const validationMessages = [];
        let validationStatus = 'valid';
        const pkgPath = path_1.default.join(rootPath, 'package.json');
        let playwrightVersion = 'Not detected';
        let npmScripts = {};
        let projectName = path_1.default.basename(rootPath);
        if (fs_1.default.existsSync(pkgPath)) {
            const pkg = JSON.parse(fs_1.default.readFileSync(pkgPath, 'utf-8'));
            projectName = pkg.name || projectName;
            npmScripts = pkg.scripts || {};
            const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
            if (deps['@playwright/test']) {
                playwrightVersion = deps['@playwright/test'];
            }
            else {
                validationStatus = 'invalid';
                validationMessages.push('@playwright/test is missing from package.json. Run: npm i -D @playwright/test');
            }
        }
        else {
            validationStatus = 'invalid';
            validationMessages.push('package.json not found in selected folder.');
        }
        const configCandidates = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs'];
        let configPath = null;
        for (const candidate of configCandidates) {
            const full = path_1.default.join(rootPath, candidate);
            if (fs_1.default.existsSync(full)) {
                configPath = full;
                break;
            }
        }
        if (!configPath) {
            if (validationStatus === 'valid')
                validationStatus = 'warning';
            validationMessages.push('No playwright.config.ts found; Playwright CLI defaults will apply.');
        }
        const hasTsConfig = fs_1.default.existsSync(path_1.default.join(rootPath, 'tsconfig.json'));
        let nodeVersion = process.version;
        try {
            const { stdout } = await execFileAsync(process.platform === 'win32' ? 'node.exe' : 'node', ['-v']);
            nodeVersion = stdout.trim();
        }
        catch {
            // fallback
        }
        let testDir = 'tests';
        let projectsConfigured = ['chromium'];
        let reporters = ['html'];
        if (configPath) {
            const configRaw = fs_1.default.readFileSync(configPath, 'utf-8');
            const testDirMatch = configRaw.match(/testDir\s*:\s*['"`]([^'"`]+)['"`]/);
            if (testDirMatch) {
                testDir = testDirMatch[1].replace(/^\.\//, '');
            }
            const projectNames = [];
            const projRegex = /name\s*:\s*['"`]([^'"`]+)['"`]/g;
            let match;
            while ((match = projRegex.exec(configRaw)) !== null) {
                projectNames.push(match[1]);
            }
            if (projectNames.length > 0) {
                projectsConfigured = Array.from(new Set(projectNames));
            }
        }
        const browsersInstalled = this.detectInstalledBrowsers();
        if (browsersInstalled.length === 0) {
            if (validationStatus === 'valid')
                validationStatus = 'warning';
            validationMessages.push('No Playwright browser binaries detected. Run: npx playwright install');
        }
        const db = (0, db_1.getDb)();
        const existing = db.prepare('SELECT id, created_at FROM projects WHERE root_path = ?').get(rootPath);
        const now = new Date().toISOString();
        const project = {
            id: existing?.id || (0, crypto_1.randomUUID)(),
            name: projectName,
            rootPath,
            configPath,
            testDir,
            playwrightVersion,
            nodeVersion,
            browsersInstalled,
            projectsConfigured,
            reporters,
            npmScripts,
            hasTsConfig,
            validationStatus,
            validationMessages,
            createdAt: existing?.created_at || now,
            lastScannedAt: now,
        };
        db.prepare(`
      INSERT INTO projects (
        id, name, root_path, config_path, test_dir, playwright_version, node_version,
        browsers_installed, projects_configured, reporters, npm_scripts, has_ts_config,
        validation_status, validation_messages, created_at, last_scanned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(root_path) DO UPDATE SET
        name=excluded.name,
        config_path=excluded.config_path,
        test_dir=excluded.test_dir,
        playwright_version=excluded.playwright_version,
        node_version=excluded.node_version,
        browsers_installed=excluded.browsers_installed,
        projects_configured=excluded.projects_configured,
        reporters=excluded.reporters,
        npm_scripts=excluded.npm_scripts,
        has_ts_config=excluded.has_ts_config,
        validation_status=excluded.validation_status,
        validation_messages=excluded.validation_messages,
        last_scanned_at=excluded.last_scanned_at
    `).run(project.id, project.name, project.rootPath, project.configPath, project.testDir, project.playwrightVersion, project.nodeVersion, JSON.stringify(project.browsersInstalled), JSON.stringify(project.projectsConfigured), JSON.stringify(project.reporters), JSON.stringify(project.npmScripts), project.hasTsConfig ? 1 : 0, project.validationStatus, JSON.stringify(project.validationMessages), project.createdAt, project.lastScannedAt);
        await this.discoverTests(project);
        // Framework & Code Quality Auditor — the audit runs immediately on import so it
        // is ready when the user opens Framework Auditor. Best-effort: never blocks import.
        try {
            await FrameworkAuditService_1.frameworkAuditService.auditProject(project.id);
        }
        catch (auditErr) {
            console.error('[ControlCenter] Framework audit on import failed:', auditErr);
        }
        return project;
    }
    /**
     * Full re-scan of an already-imported project: re-reads package.json /
     * playwright.config.ts / tsconfig.json / testDir / projectsConfigured /
     * playwrightVersion / browsersInstalled / npmScripts (via the import upsert,
     * which also stamps lastScannedAt) and re-runs complete test discovery.
     * Returns the updated ProjectConfig plus fresh discovery counts.
     */
    async rescanProject(projectId) {
        const existing = this.listProjects().find((p) => p.id === projectId);
        if (!existing)
            throw new Error('Project not found. Re-import it first.');
        // importProject performs metadata re-read + DB upsert + discoverTests + audit.
        const updated = await this.importProject(existing.rootPath);
        const tests = this.listTestsForProject(updated.id);
        const specCount = new Set(tests.map((t) => t.relativePath)).size;
        return { project: updated, testCount: tests.length, specCount };
    }
    /**
     * Discovers all Playwright specs & tests directly from the project's test directory first (instantaneous, 100% reliable)
     * and enriches with Playwright CLI metadata when available.
     */
    async discoverTests(project) {
        // Step 1: Immediate deterministic source scan so every folder, spec, describe block, and test is guaranteed to appear
        let discovered = this.scanSpecFilesFromDisk(project);
        // Step 2: Enrich via Playwright CLI `--list --reporter=json` if available
        try {
            const localPlaywrightCli = path_1.default.join(project.rootPath, 'node_modules', '@playwright', 'test', 'cli.js');
            const useDirectNode = fs_1.default.existsSync(localPlaywrightCli);
            const executable = useDirectNode
                ? (process.platform === 'win32' ? 'node.exe' : 'node')
                : (process.platform === 'win32' ? 'npx.cmd' : 'npx');
            const cliArgs = useDirectNode
                ? [localPlaywrightCli, 'test', '--list', '--reporter=json']
                : ['playwright', 'test', '--list', '--reporter=json'];
            const cleanEnv = { ...process.env };
            delete cleanEnv.NO_COLOR;
            cleanEnv.FORCE_COLOR = '0';
            const { stdout } = await execFileAsync(executable, cliArgs, {
                cwd: project.rootPath,
                maxBuffer: 1024 * 1024 * 32,
                timeout: 120_000, // never wedge import/discovery on a hung CLI — disk scan already has results
                shell: !useDirectNode && process.platform === 'win32',
                env: cleanEnv,
            });
            const jsonStart = stdout.indexOf('{');
            const cleanJson = jsonStart >= 0 ? stdout.slice(jsonStart) : stdout;
            const parsed = JSON.parse(cleanJson);
            const testsMap = new Map();
            const resolveSpecPath = (rawFile) => {
                if (!rawFile)
                    return '';
                if (path_1.default.isAbsolute(rawFile))
                    return (0, pathSecurity_1.normalizeWinPath)(rawFile);
                const candidateFromRoot = (0, pathSecurity_1.normalizeWinPath)(path_1.default.join(project.rootPath, rawFile));
                if (fs_1.default.existsSync(candidateFromRoot))
                    return candidateFromRoot;
                const candidateFromTestDir = (0, pathSecurity_1.normalizeWinPath)(path_1.default.join(project.rootPath, project.testDir, rawFile));
                if (fs_1.default.existsSync(candidateFromTestDir))
                    return candidateFromTestDir;
                return candidateFromTestDir;
            };
            const walkSuite = (suite, ancestors) => {
                const nextAncestors = suite.title && !suite.file ? [...ancestors, suite.title] : ancestors;
                if (Array.isArray(suite.specs)) {
                    for (const spec of suite.specs) {
                        const rawFile = spec.file || suite.file || '';
                        const fullPath = resolveSpecPath(rawFile);
                        if (!fullPath)
                            continue;
                        const relativeToRoot = path_1.default.relative(project.rootPath, fullPath).replace(/\\/g, '/');
                        const rawFolder = path_1.default.dirname(relativeToRoot).replace(/\\/g, '/');
                        const folderPath = !rawFolder || rawFolder === '.' ? project.testDir || 'tests' : rawFolder;
                        const specTags = Array.isArray(spec.tags)
                            ? spec.tags.map((t) => (t.startsWith('@') ? t : `@${t}`))
                            : [];
                        const inlineTags = (spec.title || '').match(/@[a-zA-Z0-9_-]+/g) || [];
                        const allTags = Array.from(new Set([...specTags, ...inlineTags]));
                        for (const testEntry of spec.tests || []) {
                            const projectName = testEntry.projectName || 'default';
                            // Namespace by project so two imports of the same repo don't collide on the global id.
                            const uniqueKey = `${project.id}::${relativeToRoot}::${nextAncestors.join(' > ')}::${spec.title}`;
                            if (!testsMap.has(uniqueKey)) {
                                const annotations = Array.isArray(testEntry.annotations) ? testEntry.annotations : [];
                                testsMap.set(uniqueKey, {
                                    id: Buffer.from(uniqueKey).toString('base64url'),
                                    projectId: project.id,
                                    title: spec.title,
                                    fullTitle: [...nextAncestors, spec.title].join(' > '),
                                    suitePath: nextAncestors,
                                    filePath: fullPath,
                                    relativePath: relativeToRoot,
                                    folderPath,
                                    line: spec.line || 1,
                                    column: spec.column || 1,
                                    tags: allTags,
                                    annotations,
                                    projectName,
                                });
                            }
                        }
                    }
                }
                if (Array.isArray(suite.suites)) {
                    for (const child of suite.suites) {
                        walkSuite(child, nextAncestors);
                    }
                }
            };
            if (Array.isArray(parsed.suites)) {
                for (const rootSuite of parsed.suites) {
                    walkSuite(rootSuite, []);
                }
            }
            if (testsMap.size > 0) {
                discovered = Array.from(testsMap.values());
            }
        }
        catch {
            // Keep the deterministic disk scan results
        }
        const db = (0, db_1.getDb)();
        const existingStats = db
            .prepare('SELECT id, title, last_status, last_duration_ms, retry_count FROM discovered_tests WHERE project_id = ?')
            .all(project.id);
        const statsById = new Map(existingStats.map((s) => [s.id, s]));
        const statsByTitle = new Map(existingStats.map((s) => [s.title, s]));
        const tx = db.transaction((items) => {
            db.prepare('DELETE FROM discovered_tests WHERE project_id = ?').run(project.id);
            const insert = db.prepare(`
        INSERT INTO discovered_tests (
          id, project_id, title, full_title, suite_path, file_path, relative_path,
          folder_path, line, column, tags, annotations, project_name,
          last_status, last_duration_ms, retry_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
            for (const t of items) {
                const prev = statsById.get(t.id) || statsByTitle.get(t.title);
                insert.run(t.id, t.projectId, t.title, t.fullTitle, JSON.stringify(t.suitePath), t.filePath, t.relativePath, t.folderPath, t.line, t.column, JSON.stringify(t.tags), JSON.stringify(t.annotations), t.projectName, prev?.last_status || null, prev?.last_duration_ms || null, prev?.retry_count || 0);
            }
        });
        tx(discovered);
        return discovered;
    }
    /**
     * Scans the project's test directory recursively for all *.spec.* and *.test.* files,
     * extracting describe blocks, test names, line numbers, and @tags.
     */
    scanSpecFilesFromDisk(project) {
        const results = [];
        const configuredRoot = path_1.default.join(project.rootPath, project.testDir);
        const scanRoot = fs_1.default.existsSync(configuredRoot) ? configuredRoot : project.rootPath;
        if (!fs_1.default.existsSync(scanRoot))
            return results;
        const specFilePattern = /\.(spec|test)\.(ts|tsx|js|jsx|mjs|cjs)$/i;
        const describePattern = /\b(?:test\.)?describe(?:\.(?:only|skip|parallel|serial))?\s*\(\s*(['"`])([\s\S]*?)\1/g;
        const testCallPattern = /\b(?:test|it)(?:\.(?:only|skip|fixme))?\s*(?:<[^>]+>)?\s*\(\s*(['"`])([\s\S]*?)\1\s*,/g;
        const walkFiles = (dir) => {
            let entries;
            try {
                entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const entry of entries) {
                const full = path_1.default.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (!['node_modules', '.git', 'playwright-report', 'test-results', 'dist', 'build'].includes(entry.name)) {
                        walkFiles(full);
                    }
                }
                else if (entry.isFile() && specFilePattern.test(entry.name)) {
                    const content = fs_1.default.readFileSync(full, 'utf-8');
                    const relativeToRoot = path_1.default.relative(project.rootPath, full).replace(/\\/g, '/');
                    const rawFolder = path_1.default.dirname(relativeToRoot).replace(/\\/g, '/');
                    const folderPath = !rawFolder || rawFolder === '.' ? project.testDir || 'tests' : rawFolder;
                    // Capture top-level describe title if present
                    describePattern.lastIndex = 0;
                    const descMatch = describePattern.exec(content);
                    const suiteTitle = descMatch ? descMatch[2].trim() : '';
                    testCallPattern.lastIndex = 0;
                    let match;
                    while ((match = testCallPattern.exec(content)) !== null) {
                        const title = match[2].trim();
                        const line = content.slice(0, match.index).split(/\r?\n/).length;
                        const tags = title.match(/@[a-zA-Z0-9_-]+/g) || [];
                        const suitePath = suiteTitle ? [suiteTitle] : [];
                        const fullTitle = suiteTitle ? `${suiteTitle} > ${title}` : title;
                        const uniqueKey = `${project.id}::${relativeToRoot}::${suiteTitle}::${title}`;
                        results.push({
                            id: Buffer.from(uniqueKey).toString('base64url'),
                            projectId: project.id,
                            title,
                            fullTitle,
                            suitePath,
                            filePath: full,
                            relativePath: relativeToRoot,
                            folderPath,
                            line,
                            column: 1,
                            tags,
                            annotations: [],
                            projectName: 'chromium',
                        });
                    }
                }
            }
        };
        walkFiles(scanRoot);
        return results;
    }
    listTestsForProject(projectId) {
        const db = (0, db_1.getDb)();
        let rows = db
            .prepare('SELECT * FROM discovered_tests WHERE project_id = ? ORDER BY relative_path, line')
            .all(projectId);
        // If DB has 0 tests for this project, scan disk synchronously right now so Explorer is never blank
        if (rows.length === 0) {
            const project = this.listProjects().find((p) => p.id === projectId);
            if (project) {
                const scanned = this.scanSpecFilesFromDisk(project);
                if (scanned.length > 0) {
                    const tx = db.transaction((items) => {
                        const insert = db.prepare(`
              INSERT INTO discovered_tests (
                id, project_id, title, full_title, suite_path, file_path, relative_path,
                folder_path, line, column, tags, annotations, project_name,
                last_status, last_duration_ms, retry_count
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0)
            `);
                        for (const t of items) {
                            insert.run(t.id, t.projectId, t.title, t.fullTitle, JSON.stringify(t.suitePath), t.filePath, t.relativePath, t.folderPath, t.line, t.column, JSON.stringify(t.tags), JSON.stringify(t.annotations), t.projectName);
                        }
                    });
                    tx(scanned);
                    rows = db
                        .prepare('SELECT * FROM discovered_tests WHERE project_id = ? ORDER BY relative_path, line')
                        .all(projectId);
                }
            }
        }
        return rows.map((r) => ({
            id: r.id,
            projectId: r.project_id,
            title: r.title,
            fullTitle: r.full_title,
            suitePath: JSON.parse(r.suite_path),
            filePath: r.file_path,
            relativePath: r.relative_path,
            folderPath: r.folder_path,
            line: r.line,
            column: r.column,
            tags: JSON.parse(r.tags),
            annotations: JSON.parse(r.annotations),
            projectName: r.project_name,
            lastStatus: r.last_status || undefined,
            lastDurationMs: r.last_duration_ms || undefined,
            retryCount: r.retry_count || 0,
        }));
    }
    buildFolderTree(projectId) {
        const db = (0, db_1.getDb)();
        const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
        if (!project)
            return [];
        const tests = this.listTestsForProject(projectId);
        const rootMap = new Map();
        const getOrCreateFolder = (relFolderPath) => {
            if (rootMap.has(relFolderPath))
                return rootMap.get(relFolderPath);
            const parts = relFolderPath.split('/').filter(Boolean);
            const name = parts[parts.length - 1] || project.test_dir || 'tests';
            const node = {
                name,
                relativePath: relFolderPath,
                fullPath: path_1.default.join(project.root_path, relFolderPath),
                testCount: 0,
                children: [],
                specs: [],
            };
            rootMap.set(relFolderPath, node);
            if (parts.length > 1) {
                const parentRel = parts.slice(0, -1).join('/');
                const parent = getOrCreateFolder(parentRel);
                if (!parent.children.some((c) => c.relativePath === relFolderPath)) {
                    parent.children.push(node);
                }
            }
            return node;
        };
        const specMap = new Map();
        for (const test of tests) {
            const normalizedFolder = !test.folderPath || test.folderPath === '.' ? project.test_dir || 'tests' : test.folderPath;
            const folderNode = getOrCreateFolder(normalizedFolder);
            let specNode = specMap.get(test.relativePath);
            if (!specNode) {
                specNode = {
                    name: path_1.default.basename(test.relativePath),
                    relativePath: test.relativePath,
                    fullPath: test.filePath,
                    testCount: 0,
                    tests: [],
                };
                specMap.set(test.relativePath, specNode);
                folderNode.specs.push(specNode);
            }
            specNode.tests.push(test);
            specNode.testCount += 1;
        }
        const computeCounts = (node) => {
            const directTests = node.specs.reduce((sum, s) => sum + s.testCount, 0);
            const childTests = node.children.reduce((sum, c) => sum + computeCounts(c), 0);
            node.testCount = directTests + childTests;
            return node.testCount;
        };
        const topLevelFolders = [];
        for (const [relPath, node] of rootMap.entries()) {
            const parentRel = relPath.split('/').slice(0, -1).join('/');
            if (!parentRel || !rootMap.has(parentRel)) {
                computeCounts(node);
                topLevelFolders.push(node);
            }
        }
        return topLevelFolders;
    }
    listProjects() {
        const db = (0, db_1.getDb)();
        const rows = db.prepare('SELECT * FROM projects ORDER BY last_scanned_at DESC').all();
        return rows.map((r) => ({
            id: r.id,
            name: r.name,
            rootPath: r.root_path,
            configPath: r.config_path,
            testDir: r.test_dir,
            playwrightVersion: r.playwright_version,
            nodeVersion: r.node_version,
            browsersInstalled: JSON.parse(r.browsers_installed),
            projectsConfigured: JSON.parse(r.projects_configured),
            reporters: JSON.parse(r.reporters),
            npmScripts: JSON.parse(r.npm_scripts),
            hasTsConfig: Boolean(r.has_ts_config),
            validationStatus: r.validation_status,
            validationMessages: JSON.parse(r.validation_messages),
            createdAt: r.created_at,
            lastScannedAt: r.last_scanned_at,
        }));
    }
    detectInstalledBrowsers() {
        const cacheDir = process.platform === 'win32'
            ? path_1.default.join(process.env.LOCALAPPDATA || '', 'ms-playwright')
            : path_1.default.join(process.env.HOME || '', '.cache', 'ms-playwright');
        if (!fs_1.default.existsSync(cacheDir))
            return ['chromium'];
        const entries = fs_1.default.readdirSync(cacheDir);
        const detected = [];
        if (entries.some((e) => e.startsWith('chromium')))
            detected.push('chromium');
        if (entries.some((e) => e.startsWith('firefox')))
            detected.push('firefox');
        if (entries.some((e) => e.startsWith('webkit')))
            detected.push('webkit');
        return detected.length > 0 ? detected : ['chromium'];
    }
}
exports.ProjectDiscoveryService = ProjectDiscoveryService;
