"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentOrchestratorService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
const crypto_1 = require("crypto");
const db_1 = require("../database/db");
const changeApplier_1 = require("./changeApplier");
const LlmClientService_1 = require("./LlmClientService");
const HealingReportExportService_1 = require("./HealingReportExportService");
const aiProviders_1 = require("../../shared/aiProviders");
const pathSecurity_1 = require("../utils/pathSecurity");
const HEALER_JSON_SCHEMA = {
    batchId: 'string',
    overallVerdict: "'automation_healed'|'application_defect'|'mixed'",
    summary: 'string',
    confidence: 'number (0-1)',
    cases: [
        {
            testTitle: 'string',
            specFile: 'string',
            classification: "'automation_script_issue'|'application_defect'",
            rootCause: 'string',
            applicationDefectDetails: 'string | null',
            targetFile: 'string',
            originalSnippet: 'string',
            replacementSnippet: 'string',
            explanation: 'string',
        },
    ],
};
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
        objective: 'Analyze every failure in the latest execution batch using its test errors, stack traces, spec source and imported Page Objects/helpers. Distinguish automation-script issues from genuine application defects, then propose exact minimal snippet replacements that can be backed up, applied, and validated against the affected Playwright spec.',
        inputContract: 'Latest execution batch metadata + every failed/timed-out test + the complete failing spec and its imported Page Object/helper source files.',
        guardrails: [
            'Use only the single latest execution batch supplied in the prompt; never use historical failures.',
            'Never weaken or delete business assertions to make a test pass.',
            'No sleeps — use web-first assertions and proper waits.',
            'Only target a file supplied in the prompt; targetFile and specFile must be project-relative.',
            'Use exact, unique originalSnippet text from targetFile and provide a non-empty replacementSnippet.',
            'If the evidence indicates a genuine product defect, classify application_defect and do not propose a test-code change.',
            'Return exactly the required JSON object with one case for each analyzed failed test; no Markdown or prose.',
        ],
        schema: HEALER_JSON_SCHEMA,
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
    healingReports;
    constructor(settingsService, healingReports = new HealingReportExportService_1.HealingReportExportService()) {
        this.settingsService = settingsService;
        this.llm = new LlmClientService_1.LlmClientService(settingsService);
        this.healingReports = healingReports;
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
        // Both latest-batch agents share one grounded, immutable snapshot for the duration of a run.
        const healingEvidence = roles.some((role) => role === 'healer' || role === 'triager')
            ? this.loadLatestHealingEvidence(projectId, root)
            : null;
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
                const contractPath = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, AGENTS_DIR, `${role}.md`));
                const contract = readIfExists(contractPath) ?? buildContractMarkdown(meta);
                const prompt = this.composePrompt(meta, contract, input, context, previousOutput, targetPaths, healingEvidence ?? undefined);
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
                const latestBatchAgent = role === 'healer' || role === 'triager';
                const latestHasNoFailures = latestBatchAgent && (!healingEvidence || healingEvidence.failedTests.length === 0);
                if (latestHasNoFailures) {
                    provider = 'heuristic_offline';
                    usedModel = 'latest-execution-no-failures';
                    output = this.noFailureOutput(role, healingEvidence);
                    summary = 'offline';
                    progress(i, role, 'response', String(output.summary));
                }
                else if (target.available) {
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
                    if (role === 'healer') {
                        try {
                            output = JSON.parse(call.text.trim());
                        }
                        catch {
                            output = null;
                        }
                    }
                    else {
                        output = extractJsonObject(call.text);
                    }
                    if (!output) {
                        step.status = 'error';
                        step.error = 'The provider returned text that is not valid JSON for the declared Output JSON Schema.';
                        step.summary = step.error;
                        step.finishedAt = new Date().toISOString();
                        progress(i, role, 'step_error', step.error);
                        run.status = 'failed';
                        this.remember(run);
                        throw new Error(step.error);
                    }
                    if (role === 'healer')
                        output = this.validateHealerOutput(output, healingEvidence);
                }
                else {
                    provider = 'heuristic_offline';
                    usedModel = 'deterministic-project-analysis';
                    progress(i, role, 'response', 'No provider key configured — running the agent in deterministic offline mode.');
                    output = this.offlineOutput(role, projectId, root, input, targetPaths, healingEvidence ?? undefined);
                    summary = 'offline';
                }
                if (role === 'healer') {
                    output = await this.applyHealerCases(output, healingEvidence, root, (message) => progress(i, role, 'response', message));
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
            await this.generateHealingReport(run, healingEvidence);
            run.status = run.steps.some((s) => (s.fileChanges?.length ?? 0) > 0) ? 'awaiting_approval' : 'completed';
            run.finishedAt = new Date().toISOString();
            this.remember(run);
            progress(run.steps.length - 1, roles[roles.length - 1], 'done', `Run ${run.runId} ${run.status.replace('_', ' ')}.`);
            return run;
        }
        catch (err) {
            await this.generateHealingReport(run, healingEvidence);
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
        const healerRules = meta.role === 'healer'
            ? [
                'For healer runs, the canonical output schema below overrides any older schema in the project Markdown contract.',
                'Return exactly one raw JSON object with exactly these top-level keys: batchId, overallVerdict, summary, confidence, cases.',
                'Each case must include exactly: testTitle, specFile, classification, rootCause, applicationDefectDetails, targetFile, originalSnippet, replacementSnippet, explanation.',
                'Use the exact latest batchId from the grounded evidence, include one case for every failed/timedOut test, and use only evidence file paths.',
                'An application_defect case must not propose a test-code change; set applicationDefectDetails to a concise, evidence-based explanation.',
                'An automation_script_issue case must use a non-empty exact originalSnippet found once in targetFile and a non-empty replacementSnippet; never weaken/delete assertions.',
            ]
            : [];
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
            ...healerRules,
        ].join('\n');
    }
    composePrompt(meta, contract, input, context, previousOutput, targetPaths, healingEvidence) {
        const schema = meta.role === 'healer'
            ? JSON.stringify(HEALER_JSON_SCHEMA, null, 2)
            : (parseSections(contract)['Output JSON Schema'] || JSON.stringify(meta.schema, null, 2)).trim();
        const latestBatchPayload = (meta.role === 'healer' || meta.role === 'triager') && healingEvidence
            ? `## Grounded latest-batch failure evidence (JSON)\n${JSON.stringify(healingEvidence, null, 2)}\n`
            : '';
        return [
            `## Task input`,
            input?.trim() || '(none provided)',
            ``,
            targetPaths?.length ? `## Target files\n${targetPaths.join('\n')}\n` : '',
            previousOutput ? `## Previous agent output\n${JSON.stringify(previousOutput, null, 2)}\n` : '',
            latestBatchPayload,
            `## Project context`,
            context,
            ``,
            `## Output JSON Schema`,
            schema,
        ]
            .filter(Boolean)
            .join('\n');
    }
    /**
     * Loads the newest execution and all failed/timed-out test result rows. Spec files and the
     * transitive relative-import graph are resolved from the project root and guarded before every read.
     */
    loadLatestHealingEvidence(projectId, root) {
        const db = (0, db_1.getDb)();
        const row = db
            .prepare(`SELECT id, description, mode, environment, browsers, status, total_tests, passed, failed,
                timed_out, skipped, flaky, start_time AS started_at, end_time, duration_ms,
                html_report_path
           FROM execution_batches
          WHERE project_id = ?
          ORDER BY started_at DESC
          LIMIT 1`)
            .get(projectId);
        if (!row)
            return { batchMetadata: null, failedTests: [], specFileContents: [], pageObjectContents: [], allowedSourceFiles: [] };
        let browsers = [];
        try {
            const parsed = JSON.parse(row.browsers || '[]');
            browsers = Array.isArray(parsed) ? parsed.map(String) : [];
        }
        catch {
            browsers = [];
        }
        const batchMetadata = {
            id: String(row.id),
            startedAt: String(row.started_at || ''),
            endedAt: row.end_time ? String(row.end_time) : null,
            status: String(row.status || ''),
            totalTests: Number(row.total_tests || 0),
            passed: Number(row.passed || 0),
            failed: Number(row.failed || 0),
            timedOut: Number(row.timed_out || 0),
            skipped: Number(row.skipped || 0),
            flaky: Number(row.flaky || 0),
            durationMs: Number(row.duration_ms || 0),
            description: String(row.description || ''),
            mode: String(row.mode || ''),
            environment: String(row.environment || ''),
            browsers,
            htmlReportPath: String(row.html_report_path || ''),
        };
        const failedRows = db
            .prepare(`SELECT test_title, browser, duration_ms, error_message, stack_trace, file_path, status
           FROM test_results
          WHERE execution_id = ? AND project_id = ? AND status IN ('failed', 'timedOut')
          ORDER BY timestamp ASC`)
            .all(row.id, projectId);
        const allowed = new Map();
        const failedTests = [];
        const specFileContents = [];
        const pageObjectContents = [];
        const readProjectSource = (absolutePath) => {
            try {
                const safe = (0, pathSecurity_1.assertPathWithinRoot)(root, absolutePath);
                const stat = fs_1.default.statSync(safe);
                if (!stat.isFile())
                    return null;
                const relativePath = path_1.default.relative(root, safe).replace(/\\/g, '/');
                const contents = fs_1.default.readFileSync(safe, 'utf8');
                const cap = 120_000;
                return {
                    relativePath,
                    contents: contents.length > cap ? `${contents.slice(0, cap)}\n/* [source truncated at ${cap} characters] */` : contents,
                };
            }
            catch {
                return null;
            }
        };
        const resolveSpec = (filePath) => {
            try {
                const candidate = path_1.default.isAbsolute(filePath) ? filePath : path_1.default.resolve(root, filePath);
                const safe = (0, pathSecurity_1.assertPathWithinRoot)(root, candidate);
                const source = readProjectSource(safe);
                if (!source || !/\.spec\.[cm]?[jt]sx?$/.test(source.relativePath))
                    return null;
                return { absolutePath: safe, relativePath: source.relativePath };
            }
            catch {
                return null;
            }
        };
        const resolveImportedFile = (specPath, request) => {
            if (!request.startsWith('.'))
                return null;
            const base = path_1.default.resolve(path_1.default.dirname(specPath), request);
            const attempts = [base];
            const extension = path_1.default.extname(base).toLowerCase();
            if (!extension) {
                for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json'])
                    attempts.push(`${base}${ext}`);
                for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
                    attempts.push(path_1.default.join(base, `index${ext}`));
            }
            else if (extension === '.js' || extension === '.jsx' || extension === '.mjs' || extension === '.cjs') {
                const stem = base.slice(0, -extension.length);
                for (const ext of ['.ts', '.tsx', '.js', '.jsx'])
                    attempts.push(`${stem}${ext}`);
            }
            for (const candidate of attempts) {
                try {
                    const safe = (0, pathSecurity_1.assertPathWithinRoot)(root, candidate);
                    if (fs_1.default.existsSync(safe) && fs_1.default.statSync(safe).isFile())
                        return safe;
                }
                catch {
                    // A relative import that escapes project.rootPath is intentionally ignored.
                }
            }
            return null;
        };
        const visitedImportFiles = new Set();
        const collectRelativeImports = (sourcePath, sourceContents) => {
            const importPattern = /(?:\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s*)?|\bexport\s+(?:[\s\S]*?\s+from\s*))['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
            for (const match of sourceContents.matchAll(importPattern)) {
                const request = match[1] || match[2] || match[3] || '';
                const imported = resolveImportedFile(sourcePath, request);
                if (!imported)
                    continue;
                const importedSource = readProjectSource(imported);
                if (!importedSource || visitedImportFiles.has(importedSource.relativePath))
                    continue;
                visitedImportFiles.add(importedSource.relativePath);
                allowed.set(importedSource.relativePath, importedSource.contents);
                pageObjectContents.push({ filePath: importedSource.relativePath, contents: importedSource.contents });
                // Page Objects commonly delegate to small helper modules. Walk those relative imports too,
                // while every candidate is resolved and checked against project.rootPath before reading.
                collectRelativeImports(imported, importedSource.contents);
            }
        };
        for (const result of failedRows) {
            const spec = resolveSpec(String(result.file_path || ''));
            const specFilePath = spec?.relativePath || String(result.file_path || '');
            failedTests.push({
                title: String(result.test_title || ''),
                browser: String(result.browser || ''),
                duration: Number(result.duration_ms || 0),
                error: String(result.error_message || ''),
                stack: String(result.stack_trace || ''),
                specFilePath,
            });
            if (!spec)
                continue;
            const source = readProjectSource(spec.absolutePath);
            if (source && !allowed.has(source.relativePath)) {
                allowed.set(source.relativePath, source.contents);
                specFileContents.push({ specFilePath: source.relativePath, contents: source.contents });
            }
            if (source)
                collectRelativeImports(spec.absolutePath, source.contents);
        }
        return {
            batchMetadata,
            failedTests,
            specFileContents,
            pageObjectContents,
            allowedSourceFiles: [...allowed.keys()].sort(),
        };
    }
    noFailureOutput(role, evidence) {
        const hasBatch = Boolean(evidence?.batchMetadata);
        const summary = hasBatch
            ? 'Latest execution passed (0 failures to heal)'
            : 'No latest execution batch found (0 failures to heal)';
        if (role === 'triager')
            return { groups: [], summary, confidence: 1 };
        return {
            batchId: evidence?.batchMetadata?.id || '',
            overallVerdict: 'automation_healed',
            summary,
            confidence: 1,
            cases: [],
            batchMetadata: evidence?.batchMetadata ?? null,
            failedTests: [],
        };
    }
    validateHealerOutput(raw, evidence) {
        const expectedKeys = ['batchId', 'overallVerdict', 'summary', 'confidence', 'cases'].sort();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            throw new Error('Healer response must be a JSON object.');
        if (Object.keys(raw).sort().join('|') !== expectedKeys.join('|')) {
            throw new Error('Healer response must contain exactly batchId, overallVerdict, summary, confidence, and cases.');
        }
        const expectedBatchId = evidence.batchMetadata?.id || '';
        if (typeof raw.batchId !== 'string' || raw.batchId !== expectedBatchId) {
            throw new Error(`Healer response batchId must exactly match latest execution ${expectedBatchId || '(none)'}.`);
        }
        if (!['automation_healed', 'application_defect', 'mixed'].includes(raw.overallVerdict)) {
            throw new Error('Healer response overallVerdict is invalid.');
        }
        if (typeof raw.summary !== 'string' || !raw.summary.trim())
            throw new Error('Healer response summary must be a non-empty string.');
        const confidence = coerceNumber(raw.confidence);
        if (confidence === undefined || typeof raw.confidence !== 'number' || raw.confidence < 0 || raw.confidence > 1) {
            throw new Error('Healer response confidence must be a number from 0 to 1.');
        }
        if (!Array.isArray(raw.cases))
            throw new Error('Healer response cases must be an array.');
        const caseKeys = [
            'testTitle',
            'specFile',
            'classification',
            'rootCause',
            'applicationDefectDetails',
            'targetFile',
            'originalSnippet',
            'replacementSnippet',
            'explanation',
        ].sort();
        const cases = raw.cases.map((candidate, index) => {
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || Object.keys(candidate).sort().join('|') !== caseKeys.join('|')) {
                throw new Error(`Healer case ${index + 1} does not match the strict case schema.`);
            }
            for (const field of ['testTitle', 'specFile', 'rootCause', 'targetFile', 'originalSnippet', 'replacementSnippet', 'explanation']) {
                if (typeof candidate[field] !== 'string')
                    throw new Error(`Healer case ${index + 1} field ${field} must be a string.`);
            }
            if (!['automation_script_issue', 'application_defect'].includes(candidate.classification)) {
                throw new Error(`Healer case ${index + 1} classification is invalid.`);
            }
            if (candidate.applicationDefectDetails !== null && typeof candidate.applicationDefectDetails !== 'string') {
                throw new Error(`Healer case ${index + 1} applicationDefectDetails must be a string or null.`);
            }
            return {
                testTitle: candidate.testTitle,
                specFile: candidate.specFile,
                classification: candidate.classification,
                rootCause: candidate.rootCause,
                applicationDefectDetails: candidate.applicationDefectDetails,
                targetFile: candidate.targetFile,
                originalSnippet: candidate.originalSnippet,
                replacementSnippet: candidate.replacementSnippet,
                explanation: candidate.explanation,
            };
        });
        const readableSpecs = new Set(evidence.specFileContents.map((source) => source.specFilePath));
        const requiredCases = new Set(evidence.failedTests
            .filter((test) => readableSpecs.has(test.specFilePath))
            .map((test) => JSON.stringify([test.title, test.specFilePath])));
        const returnedCases = new Set();
        for (const entry of cases) {
            const key = JSON.stringify([entry.testTitle, entry.specFile]);
            if (!requiredCases.has(key))
                throw new Error(`Healer response included a case that is not a readable latest-batch failure: ${entry.testTitle}.`);
            if (returnedCases.has(key))
                throw new Error(`Healer response returned duplicate cases for ${entry.testTitle}.`);
            returnedCases.add(key);
        }
        const missingCases = [...requiredCases].filter((key) => !returnedCases.has(key));
        if (missingCases.length)
            throw new Error(`Healer response omitted ${missingCases.length} failed test case(s) from the latest batch.`);
        return {
            batchId: expectedBatchId,
            overallVerdict: raw.overallVerdict,
            summary: raw.summary.trim(),
            confidence,
            cases,
            batchMetadata: evidence.batchMetadata,
            failedTests: evidence.failedTests.map((test) => ({ ...test })),
        };
    }
    resolveHealerPath(root, rawPath, allowedPaths) {
        const trimmed = String(rawPath || '').trim();
        if (!trimmed)
            throw new Error('targetFile is empty.');
        const candidate = path_1.default.isAbsolute(trimmed) ? trimmed : path_1.default.resolve(root, trimmed);
        const safe = (0, pathSecurity_1.assertPathWithinRoot)(root, candidate);
        const relativePath = path_1.default.relative(root, safe).replace(/\\/g, '/');
        if (!allowedPaths.has(relativePath))
            throw new Error(`File ${relativePath} was not supplied in the grounded source context.`);
        if (!fs_1.default.existsSync(safe) || !fs_1.default.statSync(safe).isFile())
            throw new Error(`File ${relativePath} no longer exists.`);
        return { absolutePath: safe, relativePath };
    }
    createHealerBackup(root, targetPath) {
        const backupDir = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, '.pw-control-center-backups'));
        (0, pathSecurity_1.ensureDirSync)(backupDir);
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const fileName = `${timestamp}-${(0, crypto_1.randomUUID)().slice(0, 8)}-${path_1.default.basename(targetPath)}.bak`;
        const backupPath = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(backupDir, fileName));
        fs_1.default.copyFileSync((0, pathSecurity_1.assertPathWithinRoot)(root, targetPath), backupPath, fs_1.default.constants.COPYFILE_EXCL);
        return backupPath;
    }
    async applyHealerCases(output, evidence, root, onProgress) {
        const allowlist = new Set(evidence.allowedSourceFiles);
        const specAllowlist = new Set(evidence.specFileContents.map((source) => source.specFilePath));
        const cases = output.cases.map((entry) => ({
            ...entry,
            codeUpdatedInProject: false,
            validationStatus: (entry.classification === 'application_defect' ? 'NOT_RUN' : 'NOT_APPLIED'),
            validationDurationMs: 0,
            validationLog: '',
        }));
        const groups = new Map();
        for (const entry of cases) {
            if (entry.classification === 'application_defect') {
                entry.validationStatus = 'NOT_RUN';
                entry.validationLog = entry.applicationDefectDetails || 'Application defects are reported only; test code was not modified.';
                continue;
            }
            try {
                const spec = this.resolveHealerPath(root, entry.specFile, specAllowlist);
                entry.specFile = spec.relativePath;
                const group = groups.get(spec.relativePath) ?? [];
                group.push(entry);
                groups.set(spec.relativePath, group);
            }
            catch (error) {
                entry.validationStatus = 'NOT_APPLIED';
                entry.validationLog = error?.message || String(error);
            }
        }
        for (const [specFile, groupedCases] of groups) {
            const patchedCases = [];
            const originalBackups = new Map();
            const applyErrors = [];
            for (const entry of groupedCases) {
                try {
                    if (!entry.originalSnippet.trim())
                        throw new Error('originalSnippet must not be empty.');
                    if (!entry.replacementSnippet.trim())
                        throw new Error('replacementSnippet must not be empty.');
                    const target = this.resolveHealerPath(root, entry.targetFile, allowlist);
                    const current = fs_1.default.readFileSync(target.absolutePath, 'utf8');
                    const occurrences = current.split(entry.originalSnippet).length - 1;
                    if (occurrences !== 1) {
                        throw new Error(occurrences === 0
                            ? `originalSnippet was not found in ${target.relativePath}.`
                            : `originalSnippet matched ${occurrences} times in ${target.relativePath}; refusing an ambiguous patch.`);
                    }
                    const assertionCount = (text) => (text.match(/\b(?:expect|assert)\s*\(/g) || []).length;
                    if (assertionCount(entry.replacementSnippet) < assertionCount(entry.originalSnippet)) {
                        throw new Error('Patch refused because it removes an existing test assertion.');
                    }
                    // Keep the standing POM invariant: Page Object modules never own test assertions.
                    const pageObjectDirectories = new Set(['page', 'pages', 'pageobject', 'pageobjects', 'page-object', 'page-objects', 'page_object', 'page_objects', 'pom', 'poms']);
                    const isPageObject = target.relativePath.split('/').slice(0, -1).some((segment) => pageObjectDirectories.has(segment.toLowerCase()));
                    const updated = current.replace(entry.originalSnippet, entry.replacementSnippet);
                    if (isPageObject && /\bexpect\s*\(/.test(updated)) {
                        throw new Error('POM guardrail: expect() assertions must remain inside test(...) specs, not Page Objects.');
                    }
                    // Every write receives a fresh .bak; the first backup is also the rollback point for this spec.
                    const backupPath = this.createHealerBackup(root, target.absolutePath);
                    if (!originalBackups.has(target.absolutePath))
                        originalBackups.set(target.absolutePath, backupPath);
                    entry.backupFilePath = backupPath;
                    fs_1.default.writeFileSync((0, pathSecurity_1.assertPathWithinRoot)(root, target.absolutePath), updated, 'utf8');
                    entry.targetFile = target.relativePath;
                    patchedCases.push({ entry, targetPath: target.absolutePath });
                    onProgress(`Applied backed-up candidate patch to ${target.relativePath}; validating ${specFile} next.`);
                }
                catch (error) {
                    entry.validationStatus = 'NOT_APPLIED';
                    entry.codeUpdatedInProject = false;
                    entry.validationLog = error?.message || String(error);
                    applyErrors.push(`${entry.targetFile}: ${entry.validationLog}`);
                }
            }
            if (!patchedCases.length)
                continue;
            onProgress(`Running targeted Playwright validation: npx playwright test ${specFile}`);
            const validation = await this.runTargetedPlaywright(root, specFile, onProgress);
            let rollbackError = '';
            if (!validation.passed) {
                for (const [targetPath, backupPath] of originalBackups) {
                    try {
                        fs_1.default.copyFileSync((0, pathSecurity_1.assertPathWithinRoot)(root, backupPath), (0, pathSecurity_1.assertPathWithinRoot)(root, targetPath));
                    }
                    catch (error) {
                        rollbackError += `${rollbackError ? '\n' : ''}Rollback failed for ${path_1.default.relative(root, targetPath)}: ${error?.message || String(error)}`;
                    }
                }
            }
            for (const { entry } of patchedCases) {
                entry.codeUpdatedInProject = validation.passed && !rollbackError;
                entry.validationStatus = validation.passed && !rollbackError ? 'PASSED' : 'FAILED_ROLLED_BACK';
                entry.validationDurationMs = validation.durationMs;
                entry.validationLog = [
                    `Exit code: ${validation.exitCode ?? 'unavailable'} | Timed out: ${validation.timedOut} | Duration: ${(validation.durationMs / 1000).toFixed(2)}s`,
                    validation.log,
                    applyErrors.length ? `Other patch cases not applied:\n${applyErrors.join('\n')}` : '',
                    rollbackError,
                ].filter(Boolean).join('\n').slice(-64 * 1024);
            }
            onProgress(validation.passed && !rollbackError
                ? `Validation passed for ${specFile} in ${(validation.durationMs / 1000).toFixed(2)}s; project source kept.`
                : rollbackError
                    ? `Validation failed for ${specFile}; rollback reported an error: ${rollbackError}`
                    : `Validation failed for ${specFile}; target file(s) restored from .pw-control-center-backups.`);
        }
        const passed = cases.filter((entry) => entry.validationStatus === 'PASSED').length;
        const rolledBack = cases.filter((entry) => entry.validationStatus === 'FAILED_ROLLED_BACK').length;
        if (rolledBack)
            output.summary = `${output.summary} ${rolledBack} automation patch(es) failed validation and were rolled back.`;
        else if (passed)
            output.summary = `${output.summary} ${passed} automation patch(es) passed targeted validation and remain in the project.`;
        output.cases = cases;
        output.batchMetadata = evidence.batchMetadata;
        output.failedTests = evidence.failedTests.map((test) => ({ ...test }));
        return output;
    }
    runTargetedPlaywright(projectRoot, specFile, onOutput) {
        const startedAt = Date.now();
        const executable = process.platform === 'win32' ? 'npx.cmd' : 'npx';
        const args = ['playwright', 'test', specFile];
        const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', npm_config_yes: 'true' };
        let log = '';
        let timedOut = false;
        let spawnError = '';
        const cap = 64 * 1024;
        return new Promise((resolve) => {
            let settled = false;
            let timer = null;
            const finish = (exitCode) => {
                if (settled)
                    return;
                settled = true;
                if (timer)
                    clearTimeout(timer);
                if (spawnError)
                    log = `${log}${log ? '\n' : ''}[PACC] Could not launch npx: ${spawnError}`;
                if (timedOut)
                    log = `${log}${log ? '\n' : ''}[PACC] Targeted Playwright validation timed out after 120 seconds.`;
                const durationMs = Date.now() - startedAt;
                resolve({ passed: exitCode === 0 && !timedOut && !spawnError, durationMs, exitCode, timedOut, log: log.slice(-cap) });
            };
            const append = (chunk) => {
                const text = chunk.toString('utf8');
                if (log.length < cap)
                    log += text.slice(0, cap - log.length);
                for (const line of text.split(/\r?\n/).map((value) => value.trim()).filter(Boolean))
                    onOutput(line.slice(0, 400));
            };
            let child;
            try {
                child = (0, child_process_1.spawn)(executable, args, { cwd: projectRoot, env, shell: process.platform === 'win32' });
            }
            catch (error) {
                spawnError = error?.message || String(error);
                finish(null);
                return;
            }
            timer = setTimeout(() => {
                timedOut = true;
                try {
                    child.kill('SIGKILL');
                }
                catch { /* process already exited */ }
            }, 120_000);
            child.stdout?.on('data', append);
            child.stderr?.on('data', append);
            child.on('error', (error) => {
                spawnError = error?.message || String(error);
            });
            child.on('close', (code) => finish(code));
        });
    }
    async generateHealingReport(run, evidence) {
        const step = run.steps.find((candidate) => candidate.role === 'healer' && candidate.output);
        if (!step || !step.output || typeof step.output !== 'object')
            return;
        const output = step.output;
        if (output.reportArtifacts)
            return;
        try {
            const summary = await this.healingReports.generate({
                agentRunId: run.runId,
                batchMetadata: evidence?.batchMetadata ?? output.batchMetadata ?? null,
                output,
            });
            output.reportArtifacts = summary;
        }
        catch (error) {
            output.reportError = error?.message || String(error);
            step.summary = `${step.summary}${step.summary ? ' ' : ''}Report export failed: ${output.reportError}`;
        }
        step.output = output;
        this.remember(run);
    }
    /** Resolve a generated healing artifact for the IPC and download-serving surfaces. */
    getHealingReportArtifactPath(agentRunId, kind) {
        return this.healingReports.getArtifactPath(agentRunId, kind === 'bundle' ? 'bundle' : 'pdf');
    }
    /** Resolve the latest archived Playwright report for the desktop Open action. */
    getHealingHtmlReportPath(batchId) {
        return this.healingReports.getExecutionHtmlReportPath(batchId);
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
    offlineOutput(role, projectId, root, input, targetPaths, healingEvidence) {
        const db = (0, db_1.getDb)();
        const latest = (0, db_1.getLatestBatchRow)(db, projectId);
        if (role === 'triager') {
            const rows = healingEvidence?.failedTests ?? [];
            const groups = new Map();
            for (const row of rows) {
                const text = `${row.error}\n${row.stack}`;
                const category = /timeout|timed out/i.test(text)
                    ? 'Timeout Issue'
                    : /locator|selector|strict mode|element.*not found/i.test(text)
                        ? 'Locator Issue'
                        : 'Unknown';
                const group = groups.get(category) || {
                    rootCause: `${category} (deterministic grouping from latest-batch failure evidence)`,
                    category,
                    testTitles: [],
                    evidence: [],
                    recommendation: 'Review the supplied error and stack trace; configure an AI provider for semantic triage.',
                };
                group.testTitles.push(row.title);
                group.evidence.push(String(row.error || '').split('\n')[0].slice(0, 160));
                groups.set(category, group);
            }
            return {
                groups: Array.from(groups.values()),
                summary: latest
                    ? `Latest execution ${latest.id}: ${rows.length} failure(s) across ${groups.size} deterministic category group(s).`
                    : 'No execution recorded yet.',
                confidence: 0.4,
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
        if (role === 'healer') {
            return {
                batchId: healingEvidence?.batchMetadata?.id || latest?.id || '',
                overallVerdict: 'mixed',
                summary: 'AI provider unavailable; the latest-batch failures were grounded, but no automated classification or code change was made.',
                confidence: 0,
                cases: [],
                batchMetadata: healingEvidence?.batchMetadata ?? null,
                failedTests: (healingEvidence?.failedTests || []).map((test) => ({ ...test })),
            };
        }
        if (role === 'generator') {
            return {
                files: [],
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
