"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentOrchestratorService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = require("crypto");
const db_1 = require("../database/db");
const changeApplier_1 = require("./changeApplier");
const LlmClientService_1 = require("./LlmClientService");
const aiProviders_1 = require("../../shared/aiProviders");
const pathSecurity_1 = require("../utils/pathSecurity");
const AGENT_META = [
    {
        role: 'explorer',
        title: 'Application & DOM Route Explorer',
        objective: 'Map the application under test: routes, pages, key DOM landmarks and the Page Object that already covers them. Feed the planner with a factual inventory — never invent selectors you did not read.',
        inputContract: 'Base URL or route list, optional page object directory, optional DOM snapshot excerpt.',
        guardrails: [
            'Report only routes/elements you can verify from the provided input or the project files.',
            'Never emit code or assertions; this agent only inventories.',
            'Mark unknown values as null instead of guessing.',
        ],
        schema: {
            routes: [{ route: 'string', title: 'string|null', coveredBy: 'string|null', notes: 'string' }],
            landmarks: [{ name: 'string', role: 'string|null', notes: 'string' }],
            summary: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: false,
        defaultModel: (_f, fast) => fast,
    },
    {
        role: 'analyst',
        title: 'Change & Defect Impact Analyst',
        objective: 'Turn a change request or defect report into a precise impact list: which page objects, specs and individual tests are affected, and which existing checks already cover the area.',
        inputContract: 'Change/defect description, target route or module, optional affected action/selector.',
        guardrails: [
            'Ground every impacted file in the project inventory provided in the prompt.',
            'Never propose code — only impact and risk.',
            'State assumptions explicitly and keep them separate from facts.',
        ],
        schema: {
            impactedFiles: [{ path: 'string', reason: 'string' }],
            impactedTests: [{ path: 'string', title: 'string', tags: ['string'] }],
            risk: "'low'|'medium'|'high'",
            summary: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: false,
        defaultModel: (_f, fast) => fast,
    },
    {
        role: 'planner',
        title: 'Test Coverage & Scenario Planner',
        objective: 'Design the minimum set of scenarios that proves the change works and cannot regress: happy path, boundary, negative and accessibility where relevant, with explicit tags.',
        inputContract: 'Impact analysis (or change description) + existing test inventory.',
        guardrails: [
            'Every scenario must cite the acceptance criterion it proves.',
            'Do not duplicate an existing test — reference it instead.',
            'No selectors, no code. Scenarios only.',
        ],
        schema: {
            scenarios: [
                {
                    title: 'string',
                    type: "'happy'|'boundary'|'negative'|'regression'|'a11y'",
                    tags: ['string'],
                    steps: ['string'],
                    assertion: 'string',
                },
            ],
            outOfScopeNote: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: false,
        defaultModel: (_f, fast) => fast,
    },
    {
        role: 'generator',
        title: 'Strict POM Script Generator',
        objective: 'Generate or extend page objects and specs that obey the PACC architecture contract: locators and atomic actions in the page object, every expect() in the spec.',
        inputContract: 'Scenario list + target page object/spec paths + existing source excerpts.',
        guardrails: [
            'ZERO expect()/assertions inside page objects.',
            'Prefer getByRole / getByLabel / getByTestId over CSS or XPath.',
            'Only touch the files listed in the prompt; return full file contents.',
            'Never delete existing behaviour unless the scenario says so.',
        ],
        schema: {
            files: [{ path: 'string (project-relative)', action: "'create'|'modify'", content: 'string', explanation: 'string' }],
            summary: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: true,
        defaultModel: (frontier) => frontier,
    },
    {
        role: 'reviewer',
        title: 'POM & Code Quality Gate Reviewer',
        objective: 'Gate the pipeline. Reject anything that breaks the POM contract, introduces flaky patterns or weakens assertions; approve only code you would merge yourself.',
        inputContract: 'File contents under review (project-relative paths + source).',
        guardrails: [
            'Assertions in a page object are an automatic block.',
            'Flag hard waits, brittle CSS/XPath locators, conditional test logic and missing awaits.',
            'Verdict must be "block" when any critical guardrail is violated.',
        ],
        schema: {
            verdict: "'approve'|'approve_with_changes'|'block'",
            findings: [{ path: 'string', line: 'number|null', severity: "'critical'|'high'|'medium'|'low'", rule: 'string', message: 'string' }],
            summary: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: false,
        defaultModel: (frontier) => frontier,
    },
    {
        role: 'triager',
        title: 'Latest-Execution Failure Triager',
        objective: 'Explain why the latest execution failed: group failures into one root cause where they truly share it, and separate product defects from automation and environment noise.',
        inputContract: 'Failures of the newest batch only (never older runs) with error text, stack and classification.',
        guardrails: [
            'Use only the failures supplied for the latest batch.',
            'Never reclassify silently — state the evidence behind each category.',
            'If evidence is insufficient, say so and mark confidence low.',
        ],
        schema: {
            groups: [
                {
                    rootCause: 'string',
                    category: "'Application Defect'|'Locator Issue'|'Automation Script Issue'|'Timeout Issue'|'Synchronization Issue'|'Test Data Issue'|'Environment & Infrastructure Issue'|'Unknown'",
                    testTitles: ['string'],
                    evidence: ['string'],
                    recommendation: 'string',
                },
            ],
            summary: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: false,
        defaultModel: (_f, fast) => fast,
    },
    {
        role: 'healer',
        title: 'Post-Run Self-Healing Patch Architect',
        objective: 'Produce the smallest safe patch that makes a failing test pass for the right reason, as full file contents, with an explanation a reviewer can audit.',
        inputContract: 'Failing test + error + the spec/page-object source(s) involved.',
        guardrails: [
            'Never weaken or delete assertions to make a test pass.',
            'No sleeps — use web-first assertions and proper waits.',
            'Only modify files supplied in the prompt; return full contents.',
            'If the failure is a genuine product defect, say so and return no patch.',
        ],
        schema: {
            files: [{ path: 'string', action: "'create'|'modify'", content: 'string', explanation: 'string' }],
            isProductDefect: 'boolean',
            summary: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: true,
        defaultModel: (frontier) => frontier,
    },
    {
        role: 'optimizer',
        title: 'Flakiness & Suite Performance Optimizer',
        objective: 'Find measurable waste: flaky tests, redundant coverage, serial bottlenecks and slow specs — then propose only changes that preserve coverage.',
        inputContract: 'Flakiness metrics, batch timings, spec inventory.',
        guardrails: [
            'Never propose removing coverage without stating what still proves it.',
            'Quantify expected impact (time or flake rate) per recommendation.',
            'Read-only by default — recommendations, not silent edits.',
        ],
        schema: {
            recommendations: [
                { title: 'string', kind: "'flakiness'|'runtime'|'coverage'", impact: 'string', evidence: 'string', files: ['string'] },
            ],
            summary: 'string',
            confidence: 'number (0-1)',
        },
        producesCode: false,
        defaultModel: (_f, fast) => fast,
    },
];
const AGENTS_DIR = path_1.default.join('.pacc', 'agents');
const RUNS_DIR = path_1.default.join('.pacc', 'runs');
const CONFIG_KEY = 'pacc_agent_config';
/** Required contract sections — kept verbatim so contracts stay machine-mergeable. */
const REQUIRED_SECTIONS = [
    '## Role & Objective',
    '## Input Contract',
    '## Strict Guardrails',
    '## Output JSON Schema',
    '## Learned Project Memory',
];
const FAST_MODEL_DEFAULT = 'gemini-2.5-flash';
const FRONTIER_MODEL_DEFAULT = 'gemini-2.5-pro';
function metaFor(role) {
    const meta = AGENT_META.find((m) => m.role === role);
    if (!meta)
        throw new Error(`Unknown agent role: ${role}`);
    return meta;
}
function buildContractMarkdown(meta) {
    return [
        `# ${meta.title}`,
        ``,
        `> PACC agent contract — \`.pacc/agents/${meta.role}.md\`.`,
        `> Edit freely: PACC composes this file into the ${meta.role} agent's prompt on every run.`,
        ``,
        `## Role & Objective`,
        ``,
        meta.objective,
        ``,
        `## Input Contract`,
        ``,
        meta.inputContract,
        ``,
        `## Strict Guardrails`,
        ``,
        ...meta.guardrails.map((g) => `- ${g}`),
        ``,
        `## Output JSON Schema`,
        ``,
        '```json',
        JSON.stringify(meta.schema, null, 2),
        '```',
        ``,
        `## Learned Project Memory`,
        ``,
        `<!-- PACC appends approved/rejected feedback here automatically. Keep it factual. -->`,
        ``,
    ].join('\n');
}
function parseSections(markdown) {
    const sections = {};
    const lines = markdown.split('\n');
    let current = null;
    let buffer = [];
    const flush = () => {
        if (current)
            sections[current] = buffer.join('\n').trim();
    };
    for (const line of lines) {
        const heading = /^##\s+(.+?)\s*$/.exec(line);
        if (heading) {
            flush();
            current = heading[1];
            buffer = [];
        }
        else if (current) {
            buffer.push(line);
        }
    }
    flush();
    return sections;
}
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function readProject(projectId) {
    const db = (0, db_1.getDb)();
    const row = db.prepare('SELECT root_path, name FROM projects WHERE id = ?').get(projectId);
    if (!row?.root_path)
        throw new Error('Project not found — re-import it first.');
    return { root: path_1.default.resolve(row.root_path), name: row.name };
}
function readIfExists(absolutePath, maxBytes = 200_000) {
    try {
        if (!fs_1.default.existsSync(absolutePath))
            return null;
        const stat = fs_1.default.statSync(absolutePath);
        if (!stat.isFile() || stat.size > maxBytes)
            return null;
        return fs_1.default.readFileSync(absolutePath, 'utf-8');
    }
    catch {
        return null;
    }
}
/**
 * Deterministic inventory of the project's working tree. Used by the offline explorer /
 * analyst so their structured output always references real files on disk.
 */
function scanProjectInventory(root) {
    const pageObjects = [];
    const specFiles = [];
    const fixtures = [];
    const routes = new Set();
    const walk = (dir) => {
        let entries;
        try {
            entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name === 'node_modules' || entry.name.startsWith('.') || entry.name === 'dist' || entry.name === 'test-results') {
                continue;
            }
            const abs = path_1.default.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(abs);
                continue;
            }
            if (!/\.tsx?$/.test(entry.name) || entry.name.endsWith('.d.ts'))
                continue;
            const rel = path_1.default.relative(root, abs).replace(/\\/g, '/');
            if (/(^|\/)pages?\//.test(rel) || /Page\.tsx?$/.test(rel)) {
                pageObjects.push(rel);
            }
            else if (/\.spec\.tsx?$/.test(rel)) {
                specFiles.push(rel);
            }
            else if (/(^|\/)fixtures?\//.test(rel)) {
                fixtures.push(rel);
            }
            else {
                continue;
            }
            const code = readIfExists(abs) ?? '';
            for (const match of code.matchAll(/goto\(\s*['"`]([^'"`]+)['"`]/g))
                routes.add(match[1]);
        }
    };
    walk(root);
    return {
        pageObjects: pageObjects.sort(),
        specFiles: specFiles.sort(),
        fixtures: fixtures.sort(),
        routes: [...routes].sort(),
    };
}
/** Lowercased word tokens used for deterministic file matching. */
function selectorWords(text) {
    return String(text || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 4);
}
function extractJsonObject(raw) {
    const trimmed = raw.trim();
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    const candidate = fenced ? fenced[1].trim() : trimmed;
    try {
        return JSON.parse(candidate);
    }
    catch {
        /* fall through */
    }
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) {
        try {
            return JSON.parse(candidate.slice(first, last + 1));
        }
        catch {
            return null;
        }
    }
    return null;
}
function coerceNumber(value) {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n))
        return undefined;
    return Math.max(0, Math.min(1, n));
}
class AgentOrchestratorService {
    settingsService;
    /** In-memory run log per project (also persisted to `.pacc/runs/*.json`). */
    runs = new Map();
    /** Unified LLM client — agents inherit the global AI settings unless overridden. */
    llm;
    constructor(settingsService) {
        this.settingsService = settingsService;
        this.llm = new LlmClientService_1.LlmClientService(settingsService);
    }
    /* ── contracts ──────────────────────────────────────────────────────── */
    /** Scaffold `.pacc/agents/*.md` for every role that does not have a contract yet. */
    ensureContracts(projectRoot) {
        const dir = path_1.default.join(projectRoot, AGENTS_DIR);
        (0, pathSecurity_1.ensureDirSync)(dir);
        const created = [];
        for (const meta of AGENT_META) {
            const file = path_1.default.join(dir, `${meta.role}.md`);
            if (!fs_1.default.existsSync(file)) {
                fs_1.default.writeFileSync(file, buildContractMarkdown(meta), 'utf-8');
                created.push(path_1.default.join(AGENTS_DIR, `${meta.role}.md`).replace(/\\/g, '/'));
            }
        }
        return created;
    }
    /** Raw per-role overrides as stored (every field optional → inherit). */
    storedOverrides() {
        let stored = {};
        try {
            const row = (0, db_1.getDb)().prepare('SELECT value FROM app_settings WHERE key = ?').get(CONFIG_KEY);
            if (row?.value)
                stored = JSON.parse(row.value) || {};
        }
        catch {
            stored = {};
        }
        return stored;
    }
    writeOverrides(overrides) {
        (0, db_1.getDb)()
            .prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
            .run(CONFIG_KEY, JSON.stringify(overrides));
    }
    /** Summary of the global engine the hub inherits from. */
    globalEngine() {
        const ai = this.settingsService.getSettings().ai;
        const resolved = (0, aiProviders_1.resolveAiEndpoint)(ai);
        const hasCredential = Boolean(this.settingsService.getApiKey(resolved.provider));
        return {
            provider: resolved.provider,
            model: resolved.model,
            baseUrl: resolved.baseUrl,
            hasCredential,
            llmAvailable: (0, aiProviders_1.isAiProviderConfigured)(ai, hasCredential),
        };
    }
    /**
     * Resolve one role: an explicit override wins, otherwise the agent inherits the global
     * provider/model/Base URL (the `'inherit'` default).
     */
    resolveRole(role, overrides = this.storedOverrides()) {
        const ai = this.settingsService.getSettings().ai;
        const override = overrides[role] || {};
        const providerOverride = String(override.provider ?? 'inherit').trim().toLowerCase();
        const modelOverride = String(override.model ?? '').trim();
        const endpointOverride = String(override.endpoint ?? '').trim();
        const inheritProvider = !providerOverride || providerOverride === 'inherit' || providerOverride === 'default';
        const inheritModel = !modelOverride || modelOverride === 'inherit' || modelOverride === 'default' || modelOverride === 'global';
        const inheritBaseUrl = !endpointOverride || endpointOverride === 'inherit' || endpointOverride === 'default';
        const provider = inheritProvider ? (0, aiProviders_1.canonicalAiProvider)(ai.provider) : (0, aiProviders_1.canonicalAiProvider)(providerOverride);
        const model = inheritModel ? ai.model : modelOverride;
        const baseUrl = inheritBaseUrl ? ai.baseUrl || ai.endpoint || '' : endpointOverride;
        const resolved = (0, aiProviders_1.resolveAiEndpoint)({ provider, model, baseUrl, endpoint: baseUrl });
        return {
            role,
            inherited: inheritProvider && inheritModel && inheritBaseUrl,
            override,
            effectiveProvider: resolved.provider,
            effectiveModel: resolved.model,
            effectiveBaseUrl: resolved.baseUrl,
            provider: resolved.provider,
            model: resolved.model,
            endpoint: resolved.baseUrl,
            // What the unified client should be told: inherit or an explicit override.
            overriddenProvider: inheritProvider ? 'inherit' : (0, aiProviders_1.canonicalAiProvider)(providerOverride),
            overriddenModel: inheritModel ? null : modelOverride,
            overriddenBaseUrl: inheritBaseUrl ? null : endpointOverride,
            // Tier suggestion only — the agent still inherits unless the user picks it.
            suggestedModel: metaFor(role).defaultModel(FRONTIER_MODEL_DEFAULT, FAST_MODEL_DEFAULT),
        };
    }
    /** Resolved configuration for every agent (inheritance applied). */
    roleConfigs() {
        const overrides = this.storedOverrides();
        const out = {};
        for (const meta of AGENT_META)
            out[meta.role] = this.resolveRole(meta.role, overrides);
        return out;
    }
    /** Public API: global engine + resolved configs (AI Agent Hub banner & per-agent selectors). */
    getAgentConfigs() {
        return { globalAi: this.globalEngine(), configs: this.roleConfigs() };
    }
    /**
     * Save one agent's override. `provider: 'inherit'` and an empty model reset that field to
     * the global value, so "Inherit Global Settings" round-trips exactly.
     */
    saveAgentOverride(role, override) {
        metaFor(role);
        const stored = this.storedOverrides();
        const providerValue = String(override.provider ?? 'inherit').trim().toLowerCase();
        const modelValue = String(override.model ?? '').trim();
        const endpointValue = String(override.endpoint ?? '').trim();
        const next = {};
        if (providerValue && providerValue !== 'inherit' && providerValue !== 'default') {
            next.provider = (0, aiProviders_1.canonicalAiProvider)(providerValue);
        }
        if (modelValue && !['inherit', 'default', 'global'].includes(modelValue.toLowerCase())) {
            next.model = modelValue;
        }
        if (endpointValue && endpointValue !== 'inherit' && endpointValue !== 'default') {
            next.endpoint = endpointValue;
        }
        if (next.provider || next.model || next.endpoint)
            stored[role] = next;
        else
            delete stored[role];
        this.writeOverrides(stored);
        return this.getAgentConfigs();
    }
    /** @deprecated kept for older callers — maps onto `saveAgentOverride`. */
    saveRoleConfig(config) {
        return this.saveAgentOverride(config.role, {
            provider: config.provider,
            model: config.model,
            endpoint: config.endpoint,
        }).configs;
    }
    saveContract(projectId, role, markdown) {
        const meta = metaFor(role);
        const { root } = readProject(projectId);
        const file = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, AGENTS_DIR, `${meta.role}.md`));
        (0, pathSecurity_1.ensureDirSync)(path_1.default.dirname(file));
        // Never let an edit silently drop a required section — re-append what is missing.
        let next = markdown;
        for (const section of REQUIRED_SECTIONS) {
            if (!next.includes(section))
                next += `\n${section}\n\n`;
        }
        fs_1.default.writeFileSync(file, next, 'utf-8');
        return this.buildContract(projectId, meta, next, this.roleConfigs()[meta.role]);
    }
    buildContract(projectId, meta, markdown, config) {
        const { root } = readProject(projectId);
        const absolutePath = path_1.default.join(root, AGENTS_DIR, `${meta.role}.md`);
        const sections = parseSections(markdown);
        const memory = sections['Learned Project Memory'] || '';
        const learnedRules = memory
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.startsWith('- '))
            .map((l) => l.slice(2).trim());
        return {
            role: meta.role,
            title: meta.title,
            relativePath: path_1.default.join(AGENTS_DIR, `${meta.role}.md`).replace(/\\/g, '/'),
            absolutePath,
            markdown,
            sections,
            learnedRules,
            config,
        };
    }
    hubState(projectId) {
        const { root } = readProject(projectId);
        this.ensureContracts(root);
        const configs = this.roleConfigs();
        const contracts = AGENT_META.map((meta) => {
            const absolutePath = path_1.default.join(root, AGENTS_DIR, `${meta.role}.md`);
            const markdown = readIfExists(absolutePath) ?? buildContractMarkdown(meta);
            return this.buildContract(projectId, meta, markdown, configs[meta.role]);
        });
        const globalAi = this.globalEngine();
        return {
            projectId,
            contracts,
            runs: this.listRuns(projectId),
            llmAvailable: globalAi.llmAvailable,
            globalAi,
            configs,
        };
    }
    /* ── run persistence ────────────────────────────────────────────────── */
    runsDir(projectId) {
        const { root } = readProject(projectId);
        return path_1.default.join(root, RUNS_DIR);
    }
    persistRun(run) {
        try {
            const dir = this.runsDir(run.projectId);
            (0, pathSecurity_1.ensureDirSync)(dir);
            fs_1.default.writeFileSync(path_1.default.join(dir, `${run.runId}.json`), JSON.stringify(run, null, 2), 'utf-8');
        }
        catch (err) {
            console.error('[Agents] Could not persist run:', err);
        }
    }
    listRuns(projectId) {
        const memory = this.runs.get(projectId) ?? [];
        let onDisk = [];
        try {
            const dir = this.runsDir(projectId);
            if (fs_1.default.existsSync(dir)) {
                onDisk = fs_1.default
                    .readdirSync(dir)
                    .filter((f) => f.endsWith('.json'))
                    .map((f) => {
                    try {
                        return JSON.parse(fs_1.default.readFileSync(path_1.default.join(dir, f), 'utf-8'));
                    }
                    catch {
                        return null;
                    }
                })
                    .filter((r) => Boolean(r));
            }
        }
        catch {
            onDisk = [];
        }
        const byId = new Map();
        for (const run of [...onDisk, ...memory])
            byId.set(run.runId, run);
        return Array.from(byId.values()).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 40);
    }
    remember(run) {
        const list = this.runs.get(run.projectId) ?? [];
        const next = [run, ...list.filter((r) => r.runId !== run.runId)].slice(0, 40);
        this.runs.set(run.projectId, next);
        this.persistRun(run);
    }
    getRun(projectId, runId) {
        const run = this.listRuns(projectId).find((r) => r.runId === runId);
        if (!run)
            throw new Error('Agent run not found — it may have been cleared.');
        return run;
    }
    /* ── execution ──────────────────────────────────────────────────────── */
    emitFactory(emit, run) {
        return (stepIndex, role, phase, message) => {
            emit('agent:progress-event', {
                runId: run.runId,
                projectId: run.projectId,
                stepIndex,
                role,
                phase,
                message,
                timestamp: new Date().toISOString(),
            });
        };
    }
    async runSingle(request, emit) {
        return this.execute(request.projectId, 'single', [request.role], request.input, request.targetPaths, emit);
    }
    async runWorkflow(request, emit) {
        if (!request.roles?.length)
            throw new Error('Pick at least one agent for the workflow.');
        return this.execute(request.projectId, 'chain', request.roles, request.input, request.targetPaths, emit);
    }
    async execute(projectId, kind, roles, input, targetPaths, emit) {
        const { root, name } = readProject(projectId);
        this.ensureContracts(root);
        const run = {
            runId: `AGENT-${Date.now().toString(36).toUpperCase()}-${(0, crypto_1.randomUUID)().slice(0, 4).toUpperCase()}`,
            projectId,
            kind,
            roles,
            steps: roles.map((role, index) => ({
                index,
                role,
                title: metaFor(role).title,
                status: 'pending',
                summary: '',
            })),
            status: 'running',
            startedAt: new Date().toISOString(),
            input,
        };
        this.remember(run);
        const progress = this.emitFactory(emit, run);
        roles.forEach((role, i) => progress(i, role, 'queued', `${metaFor(role).title} queued`));
        let context = this.projectContext(projectId, root, name, input, targetPaths);
        let previousOutput = null;
        try {
            for (let i = 0; i < roles.length; i += 1) {
                const role = roles[i];
                const meta = metaFor(role);
                const step = run.steps[i];
                step.status = 'running';
                step.startedAt = new Date().toISOString();
                this.remember(run);
                progress(i, role, 'start', `${meta.title} started`);
                const config = this.roleConfigs()[role];
                const contractPath = path_1.default.join(root, AGENTS_DIR, `${role}.md`);
                const contract = readIfExists(contractPath) ?? buildContractMarkdown(meta);
                const prompt = this.composePrompt(meta, contract, input, context, previousOutput, targetPaths);
                let output = null;
                let provider = config.provider;
                let usedModel = config.model;
                let summary = '';
                // One unified client: with no override this agent inherits the global AI settings and
                // the encrypted credential stored for that provider.
                const target = this.llm.resolveTarget({
                    overrideProvider: config.overriddenProvider ?? 'inherit',
                    overrideBaseUrl: config.overriddenBaseUrl ?? null,
                    overrideModel: config.overriddenModel ?? null,
                });
                const configLabel = config.inherited
                    ? `global ${target.provider}/${target.model}`
                    : `${target.provider}/${target.model} (override)`;
                if (target.available) {
                    progress(i, role, 'response', `Calling ${configLabel}…`);
                    const call = await this.llm.callConfiguredLlm({
                        systemPrompt: this.systemPrompt(meta, contract),
                        userPrompt: prompt,
                        overrideProvider: config.overriddenProvider ?? 'inherit',
                        overrideBaseUrl: config.overriddenBaseUrl ?? null,
                        overrideModel: config.overriddenModel ?? null,
                        json: true,
                        temperature: 0.1,
                        signal: AbortSignal.timeout(120_000),
                    });
                    provider = call.provider;
                    usedModel = call.resolvedModel || call.model;
                    output = extractJsonObject(call.text);
                    if (!output) {
                        step.status = 'error';
                        step.error = 'The provider returned text that is not valid JSON for the declared Output JSON Schema.';
                        step.summary = step.error;
                        step.finishedAt = new Date().toISOString();
                        progress(i, role, 'step_error', step.error);
                        run.status = 'failed';
                        run.steps = run.steps.map((s) => s);
                        this.remember(run);
                        throw new Error(step.error);
                    }
                }
                else {
                    provider = 'heuristic_offline';
                    usedModel = 'deterministic-project-analysis';
                    progress(i, role, 'response', 'No provider key configured — running the agent in deterministic offline mode.');
                    output = this.offlineOutput(role, projectId, root, input, targetPaths);
                    summary = 'offline';
                }
                if (branchesOn(role)) {
                    // Cross-agent context for the next hop: the previous agent's structured output.
                    previousOutput = output;
                }
                const files = this.filesFromOutput(output, root);
                step.output = output;
                step.confidence = coerceNumber(output?.confidence);
                step.fileChanges = files;
                step.provider = provider;
                step.model = usedModel;
                step.summary =
                    (typeof output?.summary === 'string' && output.summary.trim()) ||
                        (summary === 'offline' ? this.offlineSummary(role, output) : `${meta.title} completed.`);
                step.status = 'done';
                step.finishedAt = new Date().toISOString();
                context = `${context}\n\n### ${meta.title} output\n${JSON.stringify(output, null, 2)}`;
                this.remember(run);
                progress(i, role, 'step_done', step.summary);
            }
            run.status = run.steps.some((s) => (s.fileChanges?.length ?? 0) > 0) ? 'awaiting_approval' : 'completed';
            run.finishedAt = new Date().toISOString();
            this.remember(run);
            progress(run.steps.length - 1, roles[roles.length - 1], 'done', `Run ${run.runId} ${run.status.replace('_', ' ')}.`);
            return run;
        }
        catch (err) {
            run.status = 'failed';
            run.finishedAt = new Date().toISOString();
            const failing = run.steps.find((s) => s.status === 'running');
            if (failing) {
                failing.status = 'error';
                failing.error = err?.message || String(err);
                failing.finishedAt = new Date().toISOString();
            }
            this.remember(run);
            throw err;
        }
    }
    systemPrompt(meta, contract) {
        return [
            `You are the "${meta.title}" agent inside Playwright Automation Control Center (PACC).`,
            `Your contract, which is authoritative:`,
            ``,
            contract,
            ``,
            `Rules of engagement:`,
            `- Answer with a single JSON object that matches "Output JSON Schema". No prose outside the JSON.`,
            `- Never invent file paths: only reference files that appear in the provided project context.`,
            `- Deterministic, auditable output beats creative output.`,
        ].join('\n');
    }
    composePrompt(meta, contract, input, context, previousOutput, targetPaths) {
        const schema = (parseSections(contract)['Output JSON Schema'] || JSON.stringify(meta.schema, null, 2)).trim();
        return [
            `## Task input`,
            input?.trim() || '(none provided)',
            ``,
            targetPaths?.length ? `## Target files\n${targetPaths.join('\n')}\n` : '',
            previousOutput ? `## Previous agent output\n${JSON.stringify(previousOutput, null, 2)}\n` : '',
            `## Project context`,
            context,
            ``,
            `## Output JSON Schema`,
            schema,
        ]
            .filter(Boolean)
            .join('\n');
    }
    /** Compact, deterministic project snapshot shared by every agent in the run. */
    projectContext(projectId, root, name, input, targetPaths) {
        const db = (0, db_1.getDb)();
        const parts = [`Project: ${name} (${root})`];
        try {
            const tests = db
                .prepare('SELECT relative_path, full_title, tags, last_status FROM discovered_tests WHERE project_id = ? LIMIT 60')
                .all(projectId);
            parts.push(`Discovered tests (${tests.length}):\n${tests
                .map((t) => `- ${t.relative_path} :: ${t.full_title}${t.tags && t.tags !== '[]' ? ` ${t.tags}` : ''}`)
                .join('\n')}`);
        }
        catch {
            /* ignore */
        }
        const latest = (0, db_1.getLatestBatchRow)(db, projectId);
        if (latest) {
            parts.push(`Latest execution: ${latest.id} (${latest.start_time}) — status=${latest.status}, passed=${latest.passed}, failed=${latest.failed}, total=${latest.total_tests}.`);
            if (latest.failed > 0) {
                const failures = (0, db_1.listFailureRowsForBatch)(db, latest.id).slice(0, 15);
                parts.push(`Latest-execution failures:\n${failures
                    .map((f) => `- [${f.category}] ${f.test_title} (${f.file_path})\n  ${String(f.error_message || '').split('\n')[0]}`)
                    .join('\n')}`);
            }
        }
        else {
            parts.push('Latest execution: none yet.');
        }
        // File inventory for the files agents are allowed to touch.
        const wanted = new Set((targetPaths || []).map((p) => p.replace(/\\/g, '/')));
        const inventory = [];
        const collect = (dir, depth = 0) => {
            if (depth > 3)
                return;
            let entries;
            try {
                entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const entry of entries) {
                if (entry.name.startsWith('.') || ['node_modules', 'dist', 'test-results', 'playwright-report'].includes(entry.name))
                    continue;
                const abs = path_1.default.join(dir, entry.name);
                if (entry.isDirectory())
                    collect(abs, depth + 1);
                else if (/\.(ts|tsx)$/.test(entry.name)) {
                    const rel = path_1.default.relative(root, abs).replace(/\\/g, '/');
                    if (/(^|\/)(pages|tests|fixtures)\//.test(rel) || wanted.has(rel))
                        inventory.push(rel);
                }
            }
        };
        collect(root);
        if (inventory.length)
            parts.push(`Project files (${inventory.length}):\n${inventory.slice(0, 80).map((f) => `- ${f}`).join('\n')}`);
        if (wanted.size) {
            const sources = Array.from(wanted)
                .map((rel) => {
                const abs = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, rel));
                const code = readIfExists(abs);
                return code ? `### ${rel}\n\`\`\`ts\n${code.slice(0, 8000)}\n\`\`\`` : null;
            })
                .filter(Boolean);
            if (sources.length)
                parts.push(`Target file contents:\n${sources.join('\n')}`);
        }
        return parts.join('\n\n');
    }
    /* ── deterministic offline implementations (no provider configured) ──── */
    offlineOutput(role, projectId, root, input, targetPaths) {
        const db = (0, db_1.getDb)();
        const latest = (0, db_1.getLatestBatchRow)(db, projectId);
        if (role === 'triager') {
            const rows = latest ? (0, db_1.listFailureRowsForBatch)(db, latest.id) : [];
            const groups = new Map();
            for (const row of rows) {
                const key = `${row.category}`;
                const group = groups.get(key) || { rootCause: `${row.category} (deterministic grouping by recorded category)`, category: row.category, testTitles: [], evidence: [], recommendation: row.recommended_action };
                group.testTitles.push(row.test_title);
                group.evidence.push(String(row.error_message || '').split('\n')[0].slice(0, 160));
                groups.set(key, group);
            }
            return {
                groups: Array.from(groups.values()),
                summary: latest
                    ? `Latest execution ${latest.id}: ${rows.length} failure(s) across ${groups.size} category group(s).`
                    : 'No execution recorded yet.',
                confidence: 0.6,
            };
        }
        if (role === 'reviewer') {
            const findings = [];
            for (const rel of targetPaths || []) {
                const abs = (() => {
                    try {
                        return (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, rel));
                    }
                    catch {
                        return null;
                    }
                })();
                const code = abs ? readIfExists(abs) : null;
                if (!code)
                    continue;
                const isPageObject = /(^|\/)pages?\//.test(rel) || /Page\.tsx?$/.test(rel);
                if (isPageObject && /\bexpect\s*\(/.test(code)) {
                    findings.push({ path: rel, line: null, severity: 'critical', rule: 'pom-assertion', message: 'Assertions inside a page object — move expect() into the spec.' });
                }
                if (/page\.waitForTimeout\s*\(/.test(code)) {
                    findings.push({ path: rel, line: null, severity: 'high', rule: 'hard-wait', message: 'page.waitForTimeout() is a hard wait — use a web-first assertion instead.' });
                }
                if (/locator\(\s*['"](\/\/|css=)/.test(code) || /page\.\$\$?\(/.test(code)) {
                    findings.push({ path: rel, line: null, severity: 'medium', rule: 'brittle-locator', message: 'CSS/XPath locator found — prefer getByRole / getByLabel / getByTestId.' });
                }
            }
            const verdict = findings.some((f) => f.severity === 'critical') ? 'block' : findings.length ? 'approve_with_changes' : 'approve';
            return {
                verdict,
                findings,
                summary: findings.length ? `${findings.length} deterministic rule violation(s) found.` : 'No deterministic rule violations in the selected files.',
                confidence: 0.9,
            };
        }
        if (role === 'planner') {
            const tests = db.prepare('SELECT relative_path, full_title FROM discovered_tests WHERE project_id = ? LIMIT 20').all(projectId);
            return {
                scenarios: tests.slice(0, 8).map((t) => ({
                    title: `Regression: ${t.full_title}`,
                    type: 'regression',
                    tags: ['@regression'],
                    steps: [`Open the flow covered by ${t.relative_path}`, 'Exercise the change under test'],
                    assertion: 'The existing behaviour still holds.',
                })),
                outOfScopeNote: `Derived from ${tests.length} discovered test(s); offline mode does not invent new scenarios.`,
                confidence: 0.5,
            };
        }
        if (role === 'optimizer') {
            const flaky = db
                .prepare(`SELECT file_path, test_title, COUNT(*) AS runs,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS fails
             FROM test_results WHERE project_id = ? GROUP BY test_title HAVING fails > 0
             ORDER BY fails DESC LIMIT 10`)
                .all(projectId);
            return {
                recommendations: flaky.map((f) => ({
                    title: `Stabilise ${f.test_title}`,
                    kind: 'flakiness',
                    impact: `${f.fails} failure(s) across ${f.runs} recorded run(s)`,
                    evidence: `${path_1.default.basename(f.file_path)}`,
                    files: [String(f.file_path).replace(root, '').replace(/^[\\/]/, '')],
                })),
                summary: flaky.length ? `${flaky.length} test(s) failed at least once in recorded history.` : 'No recorded failures — nothing to optimise from history.',
                confidence: 0.6,
            };
        }
        if (role === 'analyst' || role === 'explorer') {
            // Offline inventory is computed from the project's OWN files — never invented.
            const inventory = scanProjectInventory(root);
            const specCount = db.prepare(`SELECT COUNT(DISTINCT relative_path) AS n FROM discovered_tests WHERE project_id = ?`).get(projectId);
            const tokens = selectorWords(input);
            const touched = [...inventory.pageObjects, ...inventory.specFiles].filter((rel) => {
                const haystack = rel.toLowerCase();
                return tokens.some((t) => haystack.includes(t));
            });
            if (role === 'explorer') {
                return {
                    routes: inventory.routes,
                    landmarks: inventory.pageObjects.map((rel) => ({ path: rel, hint: 'page object' })),
                    files: {
                        pageObjects: inventory.pageObjects,
                        specFiles: inventory.specFiles,
                        fixtures: inventory.fixtures,
                    },
                    summary: `Deterministic inventory of the working tree: ${inventory.pageObjects.length} page object(s), ${inventory.specFiles.length} spec file(s), ${inventory.fixtures.length} fixture file(s), ${inventory.routes.length} route(s); index knows ${specCount?.n ?? 0} spec file(s). Request "${input.slice(0, 120)}" — model reasoning requires a provider; offline mode reports files only.`,
                    confidence: 0.4,
                };
            }
            return {
                impactedFiles: touched,
                impactedTests: inventory.specFiles.filter((rel) => touched.includes(rel)),
                risk: touched.length > 3 ? 'high' : touched.length > 0 ? 'medium' : 'low',
                summary: touched.length
                    ? `Offline analysis matched ${touched.length} file(s) against the request using file-name tokens only.`
                    : `Offline analysis found no file whose path matches "${input.slice(0, 80)}". Request a provider for semantic reasoning.`,
                confidence: 0.4,
            };
        }
        if (role === 'generator' || role === 'healer') {
            return {
                files: [],
                ...(role === 'healer' ? { isProductDefect: false } : {}),
                summary: 'Offline mode never authors code. Configure an AI provider for this role (Settings → AI, then pick the model per agent) or use the deterministic Flow & Impact Studio.',
                confidence: 0,
            };
        }
        return { summary: 'No offline implementation for this role.', confidence: 0 };
    }
    offlineSummary(role, output) {
        if (typeof output?.summary === 'string' && output.summary)
            return output.summary;
        if (role === 'planner' && Array.isArray(output?.scenarios))
            return `${output.scenarios.length} scenario(s) planned.`;
        if (role === 'triager' && Array.isArray(output?.groups))
            return `${output.groups.length} root-cause group(s).`;
        return 'Deterministic offline result.';
    }
    /* ── file changes → reviewable diffs ────────────────────────────────── */
    filesFromOutput(output, root) {
        const files = Array.isArray(output?.files) ? output.files : [];
        const changes = [];
        for (const file of files) {
            const rel = String(file?.path || file?.relativePath || '').replace(/\\/g, '/').replace(/^\.?\//, '');
            const content = typeof file?.content === 'string' ? file.content : '';
            if (!rel || !content)
                continue;
            let abs;
            try {
                abs = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, rel));
            }
            catch {
                continue;
            }
            const exists = fs_1.default.existsSync(abs);
            const original = exists ? readIfExists(abs) ?? '' : '';
            const action = exists ? 'modify' : 'create';
            changes.push({
                relativePath: rel,
                action: file?.action === 'create' && !exists ? 'create' : action,
                originalCode: original,
                proposedCode: content,
                explanation: String(file?.explanation || 'Proposed by the agent.'),
                unifiedDiff: (0, changeApplier_1.unifiedDiff)(rel, original, content),
            });
        }
        return changes;
    }
    /* ── human decisions ────────────────────────────────────────────────── */
    approve(request, emit) {
        const run = this.getRun(request.projectId, request.runId);
        const { root } = readProject(request.projectId);
        const changes = run.steps.flatMap((s) => s.fileChanges ?? []);
        if (changes.length === 0)
            return { ok: false, message: 'This run produced no file changes to apply.', appliedFiles: [] };
        const writes = changes.map((change) => {
            const override = request.editedFiles?.find((f) => f.relativePath === change.relativePath)?.proposedCode;
            return {
                relativePath: change.relativePath,
                action: change.action,
                proposedCode: override ?? change.proposedCode,
                originalCode: change.originalCode,
            };
        });
        try {
            const outcome = (0, changeApplier_1.applyPlannedWrites)(root, `agent-${run.roles.join('-')}`, writes);
            run.status = 'applied';
            run.appliedFiles = outcome.appliedFiles;
            run.backupDir = outcome.backupDir;
            this.remember(run);
            for (const role of gatekeeperRoles(run)) {
                this.appendMemory(request.projectId, role, `APPROVED ${run.runId}: applied ${outcome.appliedFiles.join(', ')}.`);
            }
            emit('agent:progress-event', {
                runId: run.runId,
                projectId: run.projectId,
                stepIndex: run.steps.length - 1,
                role: run.roles[run.roles.length - 1],
                phase: 'apply',
                message: `Applied ${outcome.appliedFiles.length} file(s) — backups in ${outcome.backupDir}`,
                timestamp: new Date().toISOString(),
            });
            return {
                ok: true,
                message: `Applied ${outcome.appliedFiles.length} file(s) — backups in ${outcome.backupDir}`,
                appliedFiles: outcome.appliedFiles,
                backupDir: outcome.backupDir,
                contractUpdated: true,
            };
        }
        catch (err) {
            return { ok: false, message: err?.message || String(err), appliedFiles: [] };
        }
    }
    reject(request) {
        const run = this.getRun(request.projectId, request.runId);
        run.status = 'rejected';
        run.feedback = request.feedback || 'Rejected without written feedback.';
        this.remember(run);
        for (const role of gatekeeperRoles(run)) {
            this.appendMemory(request.projectId, role, `REJECTED ${run.runId}: ${run.feedback}`);
        }
        return {
            ok: true,
            message: 'Rejection recorded — the rule was appended to the agent contract.',
            appliedFiles: [],
            contractUpdated: true,
        };
    }
    /** Append a learned rule to a contract's `## Learned Project Memory` section. */
    appendMemory(projectId, role, note) {
        try {
            const { root } = readProject(projectId);
            const meta = metaFor(role);
            const file = path_1.default.join(root, AGENTS_DIR, `${meta.role}.md`);
            const markdown = readIfExists(file) ?? buildContractMarkdown(meta);
            const stamp = new Date().toISOString().slice(0, 10);
            const line = `- ${stamp}: ${note.replace(/\s+/g, ' ').trim()}`;
            const marker = '## Learned Project Memory';
            const idx = markdown.indexOf(marker);
            const next = idx >= 0
                ? `${markdown.slice(0, idx + marker.length)}\n\n${line}\n${markdown.slice(idx + marker.length)}`
                : `${markdown}\n\n${marker}\n\n${line}\n`;
            fs_1.default.writeFileSync(file, next, 'utf-8');
        }
        catch (err) {
            console.error('[Agents] Could not append learned memory:', err);
        }
    }
    /** Used by the Flow Studio hand-off: turn steps into a generator task input. */
    describeSteps(steps) {
        return steps
            .map((s, i) => `${i + 1}. ${s.type} ${s.target}${s.value ? ` = "${s.value}"` : ''}`)
            .join('\n');
    }
}
exports.AgentOrchestratorService = AgentOrchestratorService;
/**
 * Roles that must learn from a human decision: the final gatekeeper of the run plus every
 * agent that actually proposed a file change.
 */
function gatekeeperRoles(run) {
    const roles = new Set();
    const last = run.roles[run.roles.length - 1];
    if (last)
        roles.add(last);
    for (const step of run.steps) {
        if ((step.fileChanges?.length ?? 0) > 0)
            roles.add(step.role);
    }
    return [...roles];
}
/** Roles whose structured output is forwarded to the next agent in a chain. */
function branchesOn(_role) {
    return true;
}
exports.default = AgentOrchestratorService;
