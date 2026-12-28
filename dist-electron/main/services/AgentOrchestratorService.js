"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentOrchestratorService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
const util_1 = require("util");
const typescript_1 = __importDefault(require("typescript"));
const crypto_1 = require("crypto");
const tree_kill_1 = __importDefault(require("tree-kill"));
const db_1 = require("../database/db");
const changeApplier_1 = require("./changeApplier");
const LlmClientService_1 = require("./LlmClientService");
const HealingReportExportService_1 = require("./HealingReportExportService");
const ArtifactRetentionService_1 = require("./ArtifactRetentionService");
const aiProviders_1 = require("../../shared/aiProviders");
const pathSecurity_1 = require("../utils/pathSecurity");
const SELF_CRITIQUE_SCHEMA = {
    passed: 'boolean',
    checks: ['string (evidence-backed quality checks performed)'],
    issuesFound: ['string (remaining or corrected defect)'],
    correctionsMade: ['string (specific correction applied)'],
};
const HEALER_JSON_SCHEMA = {
    batchId: 'string',
    overallVerdict: "'automation_healed'|'application_defect'|'mixed'",
    summary: 'string',
    confidence: 'number (0-1)',
    selfCritique: SELF_CRITIQUE_SCHEMA,
    cases: [
        {
            testTitle: 'string',
            specFile: 'string',
            classification: "'automation_script_issue'|'application_defect'",
            issueType: "'stale_locator'|'strict_mode_collision'|'timing_sync'|'navigation_state'|'other'|null",
            rootCause: 'string',
            applicationDefectDetails: 'string | null',
            subtype: 'string (Jira-ready defect or automation subtype)',
            exactEvidence: 'string (verbatim failing assertion/error evidence)',
            expectedBehavior: 'string (what the product/test contract expects)',
            actualBehavior: 'string (what happened in this run)',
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
        title: 'Principal App & DOM Topology Architect',
        objective: 'Produce a grounded AppTopologyMap of routes, authentication boundaries, DOM landmarks, frame/shadow-DOM boundaries, state transitions, existing Page Objects, and resilient locator candidates. Facts must cite inspected project evidence; unknowns stay explicit.',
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
        title: 'Principal Change & Blast-Radius Strategist',
        objective: 'Cross-reference requested changes and defect evidence with routes, AST symbols, Page Object dependencies, fixtures, and specs. Calculate a defensible risk score and the smallest smoke set versus full regression set.',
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
        title: 'Principal Test Architecture & Edge-Case Designer',
        objective: 'Design a compact, nonredundant test matrix for happy paths, boundaries, negative inputs, authentication/permission states, network failures, and recovery. Specify reusable fixtures and evidence-backed assertions.',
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
        title: 'Principal Playwright & TypeScript POM Engineer',
        objective: 'Generate strictly typed, zero-flake Page Objects and Playwright specs with atomic reusable actions, web-first assertions, and the established project fixture architecture. Return only grounded full-file changes.',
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
        title: 'Principal Code Quality & Anti-Pattern Gatekeeper',
        objective: 'Review source and diffs at line level. Block POM violations, worker-shared mutable state, missing assertions, secrets, unsafe concurrency, hard waits, and brittle selectors; prescribe minimal deterministic fixes.',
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
        title: 'Principal Forensic Failure & Root-Cause Investigator',
        objective: 'Correlate latest-batch stack frames, HTTP/network evidence, iframe and DOM timeouts, and historical pass/fail telemetry. Classify each failure as Application Defect, Automation Script Issue, or Environment Outage with explicit confidence and falsifiable evidence.',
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
        title: 'Principal Autonomous Self-Healing Architect',
        objective: 'Diagnose only the latest execution batch. Propose surgical verbatim Page Object patches only for proven automation defects, preserve test code for product defects, validate one affected spec in isolation, roll back failures, and produce the Jira-ready PDF plus HTML report bundle.',
        inputContract: 'Latest execution batch metadata + every failed/timed-out test + the failing test(...) block + only the referenced Page Object methods and relevant stack frames.',
        guardrails: [
            'Use only the single latest execution batch supplied in the prompt; never use historical failures.',
            'Never weaken or delete business assertions to make a test pass.',
            'No sleeps: never emit waitForTimeout; use web-first assertions, locator auto-waiting, and event-based synchronization.',
            'Never emit { force: true }; repair the selector/state evidence instead.',
            'Only target a file supplied in the prompt; targetFile and specFile must be project-relative.',
            'Ground originalSnippet in targetFile exactly; a whitespace-normalized match may be used only when the exact snippet differs by whitespace and still resolves uniquely.',
            'If a POM is changed, edit only locator/action/wait methods; keep expect/assert assertions in test(...) specs only.',
            'If the evidence indicates a genuine product defect, classify application_defect, set issueType to null, and do not propose a test-code change.',
            'Automation issues must select stale_locator, strict_mode_collision, timing_sync, navigation_state, or other using the forensic matrix.',
            'Return exactly the required JSON object with one case for each analyzed failed test; no Markdown or prose.',
        ],
        schema: HEALER_JSON_SCHEMA,
        producesCode: true,
        defaultModel: (frontier) => frontier,
    },
    {
        role: 'optimizer',
        title: 'Principal Suite Speed & Flakiness Performance Engineer',
        objective: 'Use SQLite execution telemetry to quantify chronic flakes, repeated login/setup cost, and independent parallelizable specs. Recommend storageState auth reuse, evidence-based quarantine, and the largest safe suite-runtime reduction.',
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
const ELITE_V3_SPECIALIST_CONTRACTS = {
    explorer: [
        'Emit an AppTopologyMap with routes, route-to-component evidence, authentication/authorization boundaries, shadow-root and iframe ancestry, dynamic states/transitions, and existing Page Objects.',
        'For every locator candidate provide visible name/role/label/test id, source evidence, scope, and confidence. Prefer getByRole, getByLabel, and getByTestId; never invent DOM facts from route names.',
    ].join(' '),
    analyst: [
        'Cross-reference the requested change, git diff, route/component ownership, AST symbol graph, Page Object imports/callers, fixtures, and discovered tests.',
        'Return exact impacted files/tests, evidence paths, risk score 0–100 with factors, minimal smoke selection, and full-regression selection. Separate verified facts from assumptions.',
    ].join(' '),
    planner: [
        'Build a traceable matrix for happy paths, boundaries, malformed/negative inputs, authentication and permissions, network/HTTP failures, retries/recovery, and relevant accessibility states.',
        'Reuse fixtures and existing coverage; name acceptance criteria, observable assertions, and test data. Do not multiply cases that prove the same invariant.',
    ].join(' '),
    generator: [
        'Return strictly typed *Page.ts Page Objects and *.spec.ts files using the repository’s imports, fixtures, and naming. Page Objects own locators and atomic reusable actions; specs own all expect() assertions.',
        'Use web-first assertions and event/response-based synchronization. Never emit waitForTimeout, CSS/XPath brittle selectors, force clicks, sleeps, ungrounded files, or shared mutable worker state.',
    ].join(' '),
    reviewer: [
        'Inspect every supplied diff for POM-layer violations, shared mutable state under parallel workers, missing/weak assertions, hard-coded credentials, unsafe async races, hard waits, CSS/XPath brittleness, and broken fixture isolation.',
        'Return a merge/block verdict and findings with exact path, line, violated invariant, failure mode, and minimal refactoring. Do not report a defect without a cited source line.',
    ].join(' '),
    triager: [
        'Correlate stack traces and non-framework frames, HTTP/network status and request failures, iframe/DOM/locator timeouts, latest-batch traces, and SQLite historical pass/fail/retry rates.',
        'Classify each group as Application Defect, Automation Script Issue, Environment Outage, or Unknown. Cite discriminating evidence, confidence, next falsifiable check, and never infer a product defect from a timeout alone.',
    ].join(' '),
    healer: [
        'Use the newest batch only. Patch a Page Object only when an automation defect is proven and an exact unique source replacement is grounded; never edit spec assertions or test code to hide a product defect.',
        'Keep application defects report-only. Back up before writing, run the affected Playwright spec in isolation, preserve passing changes, and roll back every failed/cancelled validation. Finish with the Jira-ready PDF and HTML report bundle.',
    ].join(' '),
    optimizer: [
        'Use SQLite batch/test telemetry to quantify runtime, retry and failure clusters. Identify duplicate UI logins and recommend storageState reuse with safe expiry/isolation.',
        'Recommend parallelizing only independent specs, quarantine only chronic flakes with explicit thresholds/owners, preserve coverage, and quantify expected suite-time and stability impact from observed baselines.',
    ].join(' '),
};
const AGENT_PIPELINE_STAGES = ['grounding', 'reasoning', 'self_critique', 'verification', 'report'];
const MAX_AGENT_PROMPT_CONTEXT_CHARS = 16_000;
const MAX_AGENT_SYSTEM_CHARS = 4_000;
const MAX_AGENT_USER_CHARS = MAX_AGENT_PROMPT_CONTEXT_CHARS - MAX_AGENT_SYSTEM_CHARS;
const MAX_CONTEXT_FILE_LINES = 250;
const EXCLUDED_CONTEXT_DIRS = new Set(['node_modules', '.git', 'dist', '.pw-control-center-backups', 'playwright-report']);
const execFileAsync = (0, util_1.promisify)(child_process_1.execFile);
function outputSchemaFor(meta) {
    return meta.role === 'healer' ? HEALER_JSON_SCHEMA : { ...meta.schema, selfCritique: SELF_CRITIQUE_SCHEMA };
}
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
const HEALER_MISSION_STAGES = ['inspect', 'diagnose', 'patch', 'validate', 'report'];
const HEALER_ISSUE_TYPES = new Set(['stale_locator', 'strict_mode_collision', 'timing_sync', 'navigation_state', 'other']);
function abortError() {
    const error = new Error('Agent run cancelled by user.');
    error.name = 'AbortError';
    return error;
}
function throwIfAborted(signal) {
    if (signal?.aborted)
        throw abortError();
}
function findClosingBrace(source, openIndex) {
    let depth = 0;
    let quote = '';
    let escaped = false;
    let lineComment = false;
    let blockComment = false;
    for (let index = openIndex; index < source.length; index += 1) {
        const char = source[index];
        const next = source[index + 1];
        if (lineComment) {
            if (char === '\n')
                lineComment = false;
            continue;
        }
        if (blockComment) {
            if (char === '*' && next === '/') {
                blockComment = false;
                index += 1;
            }
            continue;
        }
        if (quote) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (char === '\\') {
                escaped = true;
                continue;
            }
            if (char === quote)
                quote = '';
            continue;
        }
        if (char === '/' && next === '/') {
            lineComment = true;
            index += 1;
            continue;
        }
        if (char === '/' && next === '*') {
            blockComment = true;
            index += 1;
            continue;
        }
        if (char === "'" || char === '"' || char === '`') {
            quote = char;
            continue;
        }
        if (char === '{')
            depth += 1;
        if (char === '}') {
            depth -= 1;
            if (depth === 0)
                return index;
        }
    }
    return -1;
}
function findClosingParen(source, openIndex) {
    let depth = 0;
    let quote = '';
    let escaped = false;
    for (let index = openIndex; index < source.length; index += 1) {
        const char = source[index];
        if (quote) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (char === '\\') {
                escaped = true;
                continue;
            }
            if (char === quote)
                quote = '';
            continue;
        }
        if (char === "'" || char === '"' || char === '`') {
            quote = char;
            continue;
        }
        if (char === '(')
            depth += 1;
        if (char === ')') {
            depth -= 1;
            if (depth === 0)
                return index;
        }
    }
    return -1;
}
function extractFailingTestBlock(source, title) {
    const testCalls = Array.from(source.matchAll(/\b(?:test|it)(?:\.(?:only|skip|fixme|fail|slow))?\s*\(/g));
    const blocks = testCalls.flatMap((match) => {
        const start = match.index ?? -1;
        if (start < 0)
            return [];
        const callEnd = start + match[0].length;
        const firstString = /(['"])(.*?)\1/.exec(source.slice(callEnd, Math.min(source.length, callEnd + 1000)));
        const blockTitle = firstString?.[2] || '';
        const titleOffset = source.indexOf('=>', callEnd);
        const functionOffset = source.indexOf('function', callEnd);
        const callbackOffset = titleOffset >= 0 && (functionOffset < 0 || titleOffset < functionOffset) ? titleOffset : functionOffset;
        if (callbackOffset < 0)
            return [];
        const open = source.indexOf('{', callbackOffset);
        if (open < 0)
            return [];
        const close = findClosingBrace(source, open);
        if (close < 0)
            return [];
        let end = close + 1;
        while (end < source.length && /\s/.test(source[end]))
            end += 1;
        if (source.slice(end, end + 2) === ');')
            end += 2;
        else if (source[end] === ')')
            end += 1;
        return [{ title: blockTitle, text: source.slice(start, end) }];
    });
    if (!blocks.length)
        return null;
    const normalizedTitle = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const matching = blocks.find((block) => {
        const candidate = block.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        return candidate && (normalizedTitle.includes(candidate) || candidate.includes(normalizedTitle));
    });
    return (matching || blocks[0]).text;
}
function extractPageObjectMethod(source, methodName) {
    const methodPattern = /(?:^|\n)\s*(?:(?:public|private|protected|static|async|readonly|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\(/gm;
    for (const match of source.matchAll(methodPattern)) {
        if (match[1] !== methodName)
            continue;
        const openParen = source.indexOf('(', match.index ?? 0);
        const closeParen = findClosingParen(source, openParen);
        if (closeParen < 0)
            continue;
        const openBrace = source.indexOf('{', closeParen + 1);
        if (openBrace < 0)
            continue;
        const closeBrace = findClosingBrace(source, openBrace);
        if (closeBrace < 0)
            continue;
        const start = match.index ?? 0;
        return source.slice(start, closeBrace + 1);
    }
    return null;
}
function compactStack(stack) {
    const lines = String(stack || '').split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean);
    const frames = lines.filter((line) => /^\s*at\s/.test(line));
    const relevant = frames.filter((line) => !/(?:node_modules|node:internal|internal\/process|\bnode:)/i.test(line));
    const chosen = (relevant.length ? relevant : frames).slice(0, 25);
    const leading = lines.find((line) => !frames.includes(line));
    return [leading, ...chosen].filter(Boolean).join('\n').slice(0, 10_000);
}
const HEALER_EVIDENCE_TOKEN_BUDGET = 2_000;
const HEALER_EVIDENCE_CHAR_BUDGET = HEALER_EVIDENCE_TOKEN_BUDGET * 4;
function clipContext(value, maxChars) {
    if (value.length <= maxChars)
        return value;
    if (maxChars <= 0)
        return '';
    if (maxChars < 80)
        return value.slice(0, maxChars);
    const head = Math.ceil((maxChars - 40) * 0.72);
    const tail = maxChars - 40 - head;
    return `${value.slice(0, head)}\n// … source clipped to the healer context token budget …\n${value.slice(-tail)}`;
}
function compactHealingEvidence(evidence, maxChars = HEALER_EVIDENCE_CHAR_BUDGET) {
    const sourceByPath = new Map(evidence.specFileContents.map((source) => [source.specFilePath, source.contents]));
    const failureCount = Math.max(1, evidence.failedTests.length);
    const sourceBudget = Math.floor(22_000 / failureCount);
    const compactSpecs = [];
    for (const specPath of new Set(evidence.failedTests.map((test) => test.specFilePath))) {
        const source = sourceByPath.get(specPath);
        if (!source)
            continue;
        const testBlocks = evidence.failedTests
            .filter((test) => test.specFilePath === specPath)
            .map((test) => {
            const block = extractFailingTestBlock(source, test.title) || '// Could not isolate test block from source.';
            return `// Grounded failing test: ${test.title}\n${clipContext(block, Math.max(0, sourceBudget - test.title.length - 40))}`;
        });
        compactSpecs.push({ specFilePath: specPath, contents: testBlocks.join('\n\n') });
    }
    const instanceTypes = new Map();
    for (const spec of compactSpecs) {
        for (const match of spec.contents.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Za-z_$][\w$]*)\b/g)) {
            const variables = instanceTypes.get(match[2]) ?? new Set();
            variables.add(match[1]);
            instanceTypes.set(match[2], variables);
        }
    }
    const pageObjectSources = evidence.pageObjectContents.filter((item) => {
        const normalizedPath = item.filePath.replace(/\\/g, '/');
        return /(?:^|\/)(?:pages?|poms?|page[-_]?objects?)(?:\/|$)/i.test(normalizedPath) ||
            /(?:page|pageobject)s?\.(?:tsx?|jsx?)$/i.test(normalizedPath) ||
            /\bclass\s+[A-Za-z_$][\w$]*(?:Page|PageObject)\b/.test(item.contents);
    });
    const neededMethods = new Set();
    for (const spec of compactSpecs) {
        for (const match of spec.contents.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
            const [variableName, methodName] = [match[1], match[2]];
            const constructedPageObject = Array.from(instanceTypes.values()).some((variables) => variables.has(variableName));
            const referencedPageObjectMethod = pageObjectSources.some((item) => Boolean(extractPageObjectMethod(item.contents, methodName)));
            if (constructedPageObject || referencedPageObjectMethod)
                neededMethods.add(methodName);
        }
    }
    let remainingPomChars = 8_000;
    const compactPages = pageObjectSources.flatMap((item) => {
        if (remainingPomChars <= 0)
            return [];
        const classMatch = item.contents.match(/(?:export\s+)?(?:default\s+)?class\s+[A-Za-z_$][^\n{]*\{/);
        const selected = Array.from(neededMethods)
            .map((method) => extractPageObjectMethod(item.contents, method))
            .filter((value) => Boolean(value));
        if (!selected.length)
            return [];
        const prefix = `${item.filePath}\n${classMatch?.[0] || ''}\n`;
        const methods = [];
        for (const method of Array.from(new Set(selected))) {
            if (remainingPomChars <= 0)
                break;
            const snippet = clipContext(method, Math.min(3_000, remainingPomChars));
            methods.push(snippet);
            remainingPomChars -= snippet.length;
        }
        const contents = `${prefix}${methods.join('\n\n')}\n`;
        remainingPomChars -= prefix.length;
        return [{ filePath: item.filePath, contents }];
    });
    const errorBudget = Math.floor(5_000 / failureCount);
    const stackBudget = Math.floor(3_000 / failureCount);
    const compactFailures = evidence.failedTests.map((test) => ({
        ...test,
        error: clipContext(String(test.error || ''), errorBudget),
        stack: clipContext(compactStack(test.stack), stackBudget),
    }));
    const relevantPaths = Array.from(new Set([
        ...evidence.failedTests.map((test) => test.specFilePath),
        ...compactPages.map((item) => item.filePath),
    ])).filter((item) => evidence.allowedSourceFiles.includes(item));
    const compact = {
        batchMetadata: evidence.batchMetadata,
        failedTests: compactFailures,
        specFileContents: compactSpecs,
        pageObjectContents: compactPages,
        // Only the failing specs and referenced POM sources are legal patch targets for this prompt.
        allowedSourceFiles: relevantPaths,
    };
    // Guard against high-overhead JSON/path payloads too; trim optional POM context first, then
    // source tails, while preserving each failing case's title, metadata and test block header.
    let serializedLength = JSON.stringify(compact).length;
    while (serializedLength > maxChars && compact.pageObjectContents.length) {
        const last = compact.pageObjectContents[compact.pageObjectContents.length - 1];
        if (last.contents.length <= 100)
            compact.pageObjectContents.pop();
        else
            last.contents = clipContext(last.contents, Math.max(100, last.contents.length - Math.ceil((serializedLength - maxChars) / 2)));
        serializedLength = JSON.stringify(compact).length;
    }
    while (serializedLength > maxChars && compact.specFileContents.length) {
        const last = compact.specFileContents[compact.specFileContents.length - 1];
        if (last.contents.length <= 120)
            compact.specFileContents.pop();
        else
            last.contents = clipContext(last.contents, Math.max(120, last.contents.length - (serializedLength - maxChars)));
        serializedLength = JSON.stringify(compact).length;
    }
    while (serializedLength > maxChars) {
        let largest = null;
        for (let index = 0; index < compact.failedTests.length; index += 1) {
            const test = compact.failedTests[index];
            for (const field of ['error', 'stack']) {
                const size = test[field].length;
                if (size > (largest?.size ?? 0))
                    largest = { index, field, size };
            }
        }
        if (largest === null || largest.size === 0)
            break;
        const selected = largest;
        const current = compact.failedTests[selected.index][selected.field];
        const overBy = serializedLength - maxChars;
        compact.failedTests[selected.index][selected.field] = clipContext(current, Math.max(0, current.length - overBy - 32));
        serializedLength = JSON.stringify(compact).length;
    }
    return compact;
}
function normalizeWhitespaceWithOffsets(value) {
    let normalized = '';
    const starts = [];
    const ends = [];
    for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (/\s/.test(char)) {
            if (!normalized || normalized.endsWith(' ')) {
                if (normalized.endsWith(' '))
                    ends[ends.length - 1] = index + 1;
                continue;
            }
            normalized += ' ';
            starts.push(index);
            ends.push(index + 1);
        }
        else {
            normalized += char;
            starts.push(index);
            ends.push(index + 1);
        }
    }
    if (normalized.endsWith(' ')) {
        normalized = normalized.slice(0, -1);
        starts.pop();
        ends.pop();
    }
    return { normalized, starts, ends };
}
function locateUniqueSnippet(source, snippet) {
    const exactMatches = [];
    let cursor = 0;
    while (true) {
        const found = source.indexOf(snippet, cursor);
        if (found < 0)
            break;
        exactMatches.push(found);
        cursor = found + Math.max(snippet.length, 1);
    }
    if (exactMatches.length) {
        return { start: exactMatches[0], end: exactMatches[0] + snippet.length, count: exactMatches.length, mode: 'exact' };
    }
    const haystack = normalizeWhitespaceWithOffsets(source);
    const needle = normalizeWhitespaceWithOffsets(snippet).normalized;
    const normalizedMatches = [];
    if (needle) {
        let offset = 0;
        while (true) {
            const found = haystack.normalized.indexOf(needle, offset);
            if (found < 0)
                break;
            const last = found + needle.length - 1;
            normalizedMatches.push({ start: haystack.starts[found], end: haystack.ends[last] });
            offset = found + 1;
        }
    }
    return {
        start: normalizedMatches[0]?.start ?? -1,
        end: normalizedMatches[0]?.end ?? -1,
        count: normalizedMatches.length,
        mode: 'whitespace-normalized',
    };
}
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
        `> PACC agent contract — Elite v3 — \`.pacc/agents/${meta.role}.md\`.`,
        `> Edit freely: PACC composes this file into the ${meta.role} agent's prompt on every run.`,
        ``,
        `## Elite v3 Specialist Mandate`,
        ``,
        ELITE_V3_SPECIALIST_CONTRACTS[meta.role],
        ``,
        `## Agentic Execution Protocol`,
        ``,
        `1. Ground: cite the live project inventory, AST/POM symbols, latest batch evidence, history, and diff supplied by PACC; label missing evidence.`,
        `2. Analyze: produce the role-specific artifact against the declared schema and acceptance criteria.`,
        `3. Self-Critique: adversarially check edge cases, race conditions, POM boundaries, false positives, and evidence traceability; return a concise structured selfCritique object. Do not reveal hidden chain-of-thought.`,
        `4. Deterministic Verify: satisfy every role guardrail; code-producing TypeScript is compiler-transpiled before the result can be accepted. Correct any reported diagnostic once, then fail closed if it remains.`,
        ``,
        `## Role & Objective`,
        ``,
        meta.objective,
        ``,
        `## Input Contract`,
        ``,
        meta.inputContract,
        ``,
        ...(meta.role === 'healer'
            ? [
                `## Forensic Decision Matrix (Elite v3)`,
                ``,
                `Classify from the latest-batch evidence before proposing any edit. If product behavior is demonstrably broken, choose application_defect; otherwise choose automation_script_issue and one issueType. When evidence is ambiguous, do not patch and state the uncertainty.`,
                ``,
                `| Finding | Required classification | Evidence / safe response |`,
                `| --- | --- | --- |`,
                `| Application/API behavior violates the expected product contract (for example a reproducible 4xx/5xx, missing business behavior, or incorrect rendered state) | application_defect; issueType=null | Report evidence only; targetFile, originalSnippet, and replacementSnippet must be empty; PACC must not edit or validate test code. |`,
                `| Selector no longer identifies the intended element | automation_script_issue; issueType=stale_locator | Verify the current Page Object and use a grounded semantic locator; keep the action/assertion in its proper layer. |`,
                `| Locator resolves to multiple elements / strict-mode collision | automation_script_issue; issueType=strict_mode_collision | Scope by role/name/container or a stable relationship; never silence ambiguity with .first(), .nth(), or force. |`,
                `| Async work, network response, or render synchronization races | automation_script_issue; issueType=timing_sync | Use Playwright auto-waiting, web-first expect(), response/event waits, or expect.poll(); never sleep. |`,
                `| Wrong route, redirect, modal, or navigation lifecycle state | automation_script_issue; issueType=navigation_state | Ground a route/state transition and wait for its observable URL or UI condition. |`,
                `| Automation cause is proven but does not fit the four named patterns | automation_script_issue; issueType=other | Explain the evidence and propose only a minimal grounded edit. |`,
                ``,
                `## Grounded Patch Protocol`,
                ``,
                `Return an exact source snippet and one minimal replacement. PACC applies an exact unique match first, then permits a unique whitespace-normalized fallback. Create a backup before writing and validate only the affected spec in isolation; a failed validation is rolled back. Preserve every assertion. Page Objects may own locators, actions, and waits but never expect/assert; test(...) specs own assertions. Never add waitForTimeout or { force: true }.`,
                ``,
            ]
            : []),
        `## Strict Guardrails`,
        ``,
        ...meta.guardrails.map((g) => `- ${g}`),
        ``,
        `## Output JSON Schema`,
        ``,
        '```json',
        JSON.stringify(outputSchemaFor(meta), null, 2),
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
/** Select a bounded, anchor-centered excerpt for a source file used as prompt context. */
function selectRelevantExcerpt(contents, anchors = [], maxLines = MAX_CONTEXT_FILE_LINES) {
    const lines = contents.split(/\r?\n/);
    if (lines.length <= maxLines)
        return contents;
    const terms = anchors.map((value) => value.trim().toLowerCase()).filter((value) => value.length >= 3);
    let center = Math.floor(maxLines / 2);
    if (terms.length) {
        let bestIndex = -1;
        let bestScore = 0;
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index].toLowerCase();
            const score = terms.reduce((total, term) => total + (line.includes(term) ? 1 : 0), 0);
            if (score > bestScore) {
                bestScore = score;
                bestIndex = index;
            }
        }
        if (bestIndex >= 0)
            center = bestIndex;
    }
    const from = Math.max(0, Math.min(lines.length - maxLines, center - Math.floor(maxLines / 2)));
    const to = Math.min(lines.length, from + maxLines);
    return `${from ? `// [excerpt begins at source line ${from + 1}]\n` : ''}${lines.slice(from, to).join('\n')}${to < lines.length ? `\n// [excerpt ends at source line ${to}]` : ''}`;
}
async function readIfExistsAsync(absolutePath, maxBytes = 512_000, anchors = []) {
    try {
        const stat = await fs_1.default.promises.stat(absolutePath);
        if (!stat.isFile() || stat.size > maxBytes)
            return null;
        const contents = await fs_1.default.promises.readFile(absolutePath, 'utf-8');
        return selectRelevantExcerpt(contents, anchors);
    }
    catch {
        return null;
    }
}
/** Async, bounded inventory with a compact TypeScript AST symbol/POM graph. */
async function scanProjectInventory(root, anchors = []) {
    const pageObjects = [];
    const specFiles = [];
    const fixtures = [];
    const routes = new Set();
    const symbols = new Set();
    let filesVisited = 0;
    let sourceReads = 0;
    const maxFilesVisited = 600;
    const maxSourceReads = 80;
    const walk = async (dir, depth = 0) => {
        if (depth > 8 || filesVisited >= maxFilesVisited || sourceReads >= maxSourceReads)
            return;
        let entries;
        try {
            entries = await fs_1.default.promises.readdir(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (filesVisited >= maxFilesVisited || sourceReads >= maxSourceReads)
                return;
            if (entry.isDirectory() && (EXCLUDED_CONTEXT_DIRS.has(entry.name) || entry.name.startsWith('.')))
                continue;
            const absolute = path_1.default.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(absolute, depth + 1);
                continue;
            }
            filesVisited += 1;
            if (!/\.tsx?$/.test(entry.name) || entry.name.endsWith('.d.ts'))
                continue;
            const relative = path_1.default.relative(root, absolute).replace(/\\/g, '/');
            const isPage = /(^|\/)(?:pages?|poms?|page[-_]?objects?)\//i.test(relative) || /Page\.tsx?$/.test(entry.name);
            const isSpec = /\.spec\.tsx?$/.test(entry.name);
            const isFixture = /(^|\/)fixtures?\//i.test(relative);
            if (!isPage && !isSpec && !isFixture)
                continue;
            if (isPage)
                pageObjects.push(relative);
            if (isSpec)
                specFiles.push(relative);
            if (isFixture)
                fixtures.push(relative);
            sourceReads += 1;
            const code = await readIfExistsAsync(absolute, 512_000, anchors);
            if (!code)
                continue;
            for (const match of code.matchAll(/goto\(\s*['"`]([^'"`]+)['"`]/g))
                routes.add(match[1]);
            const source = typescript_1.default.createSourceFile(relative, code, typescript_1.default.ScriptTarget.Latest, true, /\.tsx?$/.test(relative) ? typescript_1.default.ScriptKind.TSX : typescript_1.default.ScriptKind.TS);
            const visit = (node) => {
                if (typescript_1.default.isClassDeclaration(node) && node.name) {
                    const methods = node.members
                        .filter((member) => typescript_1.default.isMethodDeclaration(member))
                        .map((method) => typescript_1.default.isMethodDeclaration(method) && method.name && typescript_1.default.isIdentifier(method.name) ? method.name.text : '')
                        .filter(Boolean);
                    symbols.add(`class ${node.name.text}${methods.length ? ` { ${methods.slice(0, 18).join(', ')} }` : ''} — ${relative}`);
                }
                else if ((typescript_1.default.isFunctionDeclaration(node) || typescript_1.default.isInterfaceDeclaration(node) || typescript_1.default.isTypeAliasDeclaration(node)) && node.name) {
                    symbols.add(`${typescript_1.default.SyntaxKind[node.kind].replace('Declaration', '').toLowerCase()} ${node.name.text} — ${relative}`);
                }
                node.forEachChild(visit);
            };
            visit(source);
        }
    };
    await walk(root);
    return {
        pageObjects: pageObjects.sort(),
        specFiles: specFiles.sort(),
        fixtures: fixtures.sort(),
        routes: [...routes].sort(),
        symbols: [...symbols].sort().slice(0, 120),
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
function normalizeSelfCritique(value) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = value;
    if (typeof raw.passed !== 'boolean')
        return null;
    const strings = (items) => Array.isArray(items) ? items.filter((item) => typeof item === 'string').slice(0, 20) : [];
    return { passed: raw.passed, checks: strings(raw.checks), issuesFound: strings(raw.issuesFound), correctionsMade: strings(raw.correctionsMade) };
}
class AgentOrchestratorService {
    settingsService;
    /** In-memory run cache; durable run state is stored in the agent_runs SQLite table. */
    runs = new Map();
    /** Controllers and queued tasks are keyed by opaque run id for immediate cancellation. */
    activeRuns = new Map();
    pendingRuns = new Map();
    projectRoots = new Map();
    runFileWrites = new Map();
    dbFlushTimers = new WeakMap();
    initializedRunDatabases = new WeakSet();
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
    /** Async scaffold path used by the background agent pipeline; never blocks the renderer. */
    async ensureContractsAsync(projectRoot) {
        const dir = path_1.default.join(projectRoot, AGENTS_DIR);
        await fs_1.default.promises.mkdir(dir, { recursive: true });
        await Promise.all(AGENT_META.map(async (meta) => {
            const file = path_1.default.join(dir, `${meta.role}.md`);
            try {
                await fs_1.default.promises.writeFile(file, buildContractMarkdown(meta), { encoding: 'utf-8', flag: 'wx' });
            }
            catch (error) {
                if (error?.code !== 'EEXIST')
                    throw error;
            }
        }));
    }
    /** Replace every project contract with Elite v3 while retaining its learned project memory. */
    async upgradeAllContracts(projectId) {
        const { root } = readProject(projectId);
        const dir = path_1.default.join(root, AGENTS_DIR);
        await fs_1.default.promises.mkdir(dir, { recursive: true });
        const files = [];
        for (const meta of AGENT_META) {
            const file = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, AGENTS_DIR, `${meta.role}.md`));
            let learnedMemory = '';
            try {
                const stat = await fs_1.default.promises.stat(file);
                if (stat.isFile() && stat.size <= 512_000) {
                    const existing = await fs_1.default.promises.readFile(file, 'utf-8');
                    learnedMemory = parseSections(existing)['Learned Project Memory'] || '';
                }
            }
            catch { /* new role contract; use the Elite v3 default memory section */ }
            let markdown = buildContractMarkdown(meta);
            const defaultMemory = '<!-- PACC appends approved/rejected feedback here automatically. Keep it factual. -->';
            if (learnedMemory && learnedMemory.trim() !== defaultMemory) {
                markdown = markdown.replace(/## Learned Project Memory\s*[\s\S]*$/m, `## Learned Project Memory\n\n${learnedMemory.trim()}\n`);
            }
            await fs_1.default.promises.writeFile(file, markdown, 'utf-8');
            files.push(path_1.default.join(AGENTS_DIR, `${meta.role}.md`).replace(/\\/g, '/'));
        }
        return { upgraded: files.length, files };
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
    /** Replaces an existing project contract with the built-in Elite v3 baseline. */
    resetContract(projectId, role) {
        const meta = metaFor(role);
        const { root } = readProject(projectId);
        const file = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, AGENTS_DIR, `${meta.role}.md`));
        (0, pathSecurity_1.ensureDirSync)(path_1.default.dirname(file));
        const markdown = buildContractMarkdown(meta);
        fs_1.default.writeFileSync(file, markdown, 'utf-8');
        return this.buildContract(projectId, meta, markdown, this.roleConfigs()[meta.role]);
    }
    /** Request immediate cooperative cancellation for one active run owned by the given project. */
    cancelAgentRun(projectId, runId) {
        const active = this.activeRuns.get(String(runId || ''));
        if (!active || active.projectId !== projectId)
            return { ok: false, message: 'No active agent run was found to stop.' };
        if (!active.controller.signal.aborted)
            this.llm.cancelAgentRun(runId);
        return { ok: true, message: `Cancellation requested for ${runId}.` };
    }
    /** Backwards-compatible alias used by older renderer builds. */
    abortRun(projectId, runId) {
        return this.cancelAgentRun(projectId, runId);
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
    /** Load one project-scoped Markdown contract only after the user opens that agent. */
    getContract(projectId, role) {
        const meta = metaFor(role);
        const { root } = readProject(projectId);
        this.ensureContracts(root);
        const file = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, AGENTS_DIR, `${meta.role}.md`));
        const markdown = readIfExists(file) ?? buildContractMarkdown(meta);
        return this.buildContract(projectId, meta, markdown, this.roleConfigs()[meta.role]);
    }
    hubState(projectId) {
        this.ensureRunStoreInitialized();
        const { root } = readProject(projectId);
        this.ensureContracts(root);
        const configs = this.roleConfigs();
        const contracts = AGENT_META.map((meta) => ({
            role: meta.role,
            title: meta.title,
            relativePath: path_1.default.join(AGENTS_DIR, `${meta.role}.md`).replace(/\\/g, '/'),
        }));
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
    scheduleDatabaseFlush(db) {
        const key = db;
        if (this.dbFlushTimers.has(key))
            return;
        const timer = setTimeout(() => {
            this.dbFlushTimers.delete(key);
            try {
                db.flush();
            }
            catch (error) {
                console.error('[Agents] Could not flush run state:', error);
            }
        }, 25);
        timer.unref?.();
        this.dbFlushTimers.set(key, timer);
    }
    persistRun(run) {
        try {
            const db = (0, db_1.getDb)();
            const now = new Date().toISOString();
            const serialized = JSON.stringify(run);
            db.prepare(`INSERT INTO agent_runs (id, project_id, kind, roles, status, input, started_at, finished_at, result_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, finished_at = excluded.finished_at,
          result_json = excluded.result_json, updated_at = excluded.updated_at`).runDeferred(run.runId, run.projectId, run.kind, JSON.stringify(run.roles), run.status, run.input, run.startedAt, run.finishedAt ?? null, serialized, now);
            this.scheduleDatabaseFlush(db);
            // Keep the project-local run archive for existing consumers, but never synchronously
            // serialize/write large run JSON on the main-process event loop.
            const projectRoot = this.projectRoots.get(run.projectId) || readProject(run.projectId).root;
            this.projectRoots.set(run.projectId, projectRoot);
            const target = path_1.default.join(projectRoot, RUNS_DIR, `${run.runId}.json`);
            const previous = this.runFileWrites.get(run.runId) ?? Promise.resolve();
            const next = previous.catch(() => undefined).then(async () => {
                await fs_1.default.promises.mkdir(path_1.default.dirname(target), { recursive: true });
                await fs_1.default.promises.writeFile(target, JSON.stringify(run, null, 2), 'utf-8');
            }).catch((error) => console.error('[Agents] Could not persist run archive:', error));
            this.runFileWrites.set(run.runId, next);
            void next.then(() => { if (this.runFileWrites.get(run.runId) === next)
                this.runFileWrites.delete(run.runId); });
        }
        catch (err) {
            console.error('[Agents] Could not persist run:', err);
        }
    }
    ensureRunStoreInitialized() {
        const db = (0, db_1.getDb)();
        if (!this.initializedRunDatabases.has(db))
            this.interruptStaleRuns();
    }
    /** Any queued/running state from a prior process is terminalized before the UI loads. */
    interruptStaleRuns() {
        const db = (0, db_1.getDb)();
        this.initializedRunDatabases.add(db);
        const stale = db.prepare("SELECT id, result_json FROM agent_runs WHERE status IN ('queued', 'running')").all();
        let interrupted = 0;
        for (const row of stale) {
            let run = null;
            try {
                run = JSON.parse(row.result_json);
            }
            catch {
                run = null;
            }
            const finishedAt = new Date().toISOString();
            if (run) {
                run.status = 'interrupted';
                run.finishedAt = finishedAt;
                run.steps = run.steps.map((step) => step.status === 'running'
                    ? { ...step, status: 'cancelled', error: 'Interrupted because the application restarted.', finishedAt }
                    : step);
                run.pipelineStages = run.pipelineStages?.map((stage) => stage.status === 'running'
                    ? { ...stage, status: 'cancelled', message: 'Interrupted because the application restarted.', finishedAt }
                    : stage);
                run.missionStages = run.missionStages?.map((stage) => stage.status === 'running'
                    ? { ...stage, status: 'cancelled', message: 'Interrupted because the application restarted.', finishedAt }
                    : stage);
                db.prepare('UPDATE agent_runs SET status = ?, finished_at = ?, result_json = ?, updated_at = ? WHERE id = ?').runDeferred('interrupted', finishedAt, JSON.stringify(run), finishedAt, row.id);
                const list = this.runs.get(run.projectId) ?? [];
                this.runs.set(run.projectId, [run, ...list.filter((entry) => entry.runId !== run.runId)].slice(0, 40));
            }
            else {
                db.prepare('UPDATE agent_runs SET status = ?, finished_at = ?, updated_at = ? WHERE id = ?').runDeferred('interrupted', finishedAt, finishedAt, row.id);
            }
            interrupted += 1;
        }
        if (interrupted)
            this.scheduleDatabaseFlush(db);
        return interrupted;
    }
    listRuns(projectId) {
        const memory = this.runs.get(projectId) ?? [];
        let stored = [];
        try {
            const rows = (0, db_1.getDb)().prepare('SELECT result_json FROM agent_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 40').all(projectId);
            stored = rows.flatMap((row) => {
                try {
                    return [JSON.parse(row.result_json)];
                }
                catch {
                    return [];
                }
            });
        }
        catch {
            stored = [];
        }
        const byId = new Map();
        for (const run of [...stored, ...memory])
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
        return (stepIndex, role, phase, message, details = {}) => {
            emit('agent:progress-event', {
                ...details,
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
    reportMissionStage(run, progress, stepIndex, role, stageId, status, message) {
        const now = new Date();
        const previous = run.missionStages?.find((stage) => stage.id === stageId);
        const startedAt = status === 'running' ? previous?.startedAt || now.toISOString() : previous?.startedAt;
        const finishedAt = status === 'running' || status === 'pending' ? undefined : now.toISOString();
        const durationMs = startedAt && finishedAt
            ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
            : undefined;
        const next = {
            id: stageId,
            status,
            ...(startedAt ? { startedAt } : {}),
            ...(finishedAt ? { finishedAt } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            message,
        };
        const stages = run.missionStages ?? HEALER_MISSION_STAGES.map((id) => ({ id, status: 'pending' }));
        run.missionStages = [...stages.filter((stage) => stage.id !== stageId), next]
            .sort((a, b) => HEALER_MISSION_STAGES.indexOf(a.id) - HEALER_MISSION_STAGES.indexOf(b.id));
        this.remember(run);
        progress(stepIndex, role, 'response', message, {
            stageId,
            stageStatus: status,
            ...(startedAt ? { stageStartedAt: startedAt } : {}),
            ...(finishedAt ? { stageFinishedAt: finishedAt } : {}),
            ...(durationMs !== undefined ? { stageDurationMs: durationMs } : {}),
        });
    }
    reportPipelineStage(run, progress, stepIndex, role, stageId, status, message) {
        const now = new Date();
        const previous = run.pipelineStages?.find((stage) => stage.id === stageId);
        const startedAt = status === 'running' ? previous?.startedAt || now.toISOString() : previous?.startedAt;
        const finishedAt = status === 'running' || status === 'pending' ? undefined : now.toISOString();
        const durationMs = startedAt && finishedAt ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) : undefined;
        const snapshot = {
            id: stageId,
            status,
            ...(startedAt ? { startedAt } : {}),
            ...(finishedAt ? { finishedAt } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            message,
        };
        run.pipelineStages = [...(run.pipelineStages ?? []).filter((stage) => stage.id !== stageId), snapshot]
            .sort((a, b) => AGENT_PIPELINE_STAGES.indexOf(a.id) - AGENT_PIPELINE_STAGES.indexOf(b.id));
        this.remember(run);
        progress(stepIndex, role, 'response', message, {
            pipelineStageId: stageId,
            pipelineStageStatus: status,
            ...(startedAt ? { pipelineStageStartedAt: startedAt } : {}),
            ...(finishedAt ? { pipelineStageFinishedAt: finishedAt } : {}),
            ...(durationMs !== undefined ? { pipelineStageDurationMs: durationMs } : {}),
        });
    }
    runSingle(request, emit) {
        return this.enqueueAgentRun(request.projectId, 'single', [request.role], request.input, request.targetPaths, emit);
    }
    runWorkflow(request, emit) {
        if (!request.roles?.length)
            throw new Error('Pick at least one agent for the workflow.');
        return this.enqueueAgentRun(request.projectId, 'chain', request.roles, request.input, request.targetPaths, emit);
    }
    /** Fire-and-ack entry point: persist queued state, schedule work, return without awaiting it. */
    enqueueAgentRun(projectId, kind, roles, input, targetPaths, emit) {
        this.ensureRunStoreInitialized();
        if (!roles.length)
            throw new Error('Pick at least one agent for the workflow.');
        roles.forEach((role) => metaFor(role));
        const { root } = readProject(projectId);
        this.projectRoots.set(projectId, root);
        const healerIndex = roles.indexOf('healer');
        const controller = new AbortController();
        const run = {
            runId: `AGENT-${Date.now().toString(36).toUpperCase()}-${(0, crypto_1.randomUUID)().slice(0, 4).toUpperCase()}`,
            projectId,
            kind,
            roles: [...roles],
            steps: roles.map((role, index) => ({
                index,
                role,
                title: metaFor(role).title,
                status: 'pending',
                summary: '',
            })),
            status: 'queued',
            startedAt: new Date().toISOString(),
            input: String(input || ''),
            pipelineStages: AGENT_PIPELINE_STAGES.map((id) => ({ id, status: 'pending' })),
            ...(healerIndex >= 0
                ? { missionStages: HEALER_MISSION_STAGES.map((id) => ({ id, status: 'pending' })) }
                : {}),
        };
        const task = { projectId, kind, roles: [...roles], input: run.input, targetPaths, emit };
        this.activeRuns.set(run.runId, { projectId, controller });
        this.pendingRuns.set(run.runId, task);
        this.llm.registerAgentRun(run.runId, controller);
        this.remember(run);
        setImmediate(() => {
            const progress = this.emitFactory(emit, run);
            roles.forEach((role, index) => progress(index, role, 'queued', `${metaFor(role).title} queued`));
            const queuedTask = this.pendingRuns.get(run.runId);
            if (!queuedTask)
                return;
            this.pendingRuns.delete(run.runId);
            void this.executeAgentPipeline(run.runId, queuedTask).catch((error) => {
                console.error(`[Agents] Background run ${run.runId} failed:`, error?.message || error);
            });
        });
        // The caller gets an immutable acknowledgement snapshot; background execution updates the
        // persisted run independently and cannot mutate this already-returned `queued` response.
        return {
            ...run,
            roles: [...run.roles],
            steps: run.steps.map((step) => ({ ...step })),
            pipelineStages: run.pipelineStages?.map((stage) => ({ ...stage })),
            missionStages: run.missionStages?.map((stage) => ({ ...stage })),
        };
    }
    /** Multi-step background pipeline; called only by the setImmediate fire-and-ack scheduler. */
    async executeAgentPipeline(runId, task) {
        const { projectId, kind, roles, input, targetPaths, emit } = task;
        const run = this.getRun(projectId, runId);
        const active = this.activeRuns.get(runId);
        if (!active)
            throw new Error(`Agent run ${runId} is no longer active.`);
        const controller = active.controller;
        const { root, name } = readProject(projectId);
        this.projectRoots.set(projectId, root);
        const healerIndex = roles.indexOf('healer');
        const progress = this.emitFactory(emit, run);
        let healingEvidence = null;
        let activeRole = roles[0];
        let activeStepIndex = 0;
        let context = '';
        let previousOutput = null;
        let runStreamChars = 0;
        try {
            throwIfAborted(controller.signal);
            await this.ensureContractsAsync(root);
            run.status = 'running';
            this.remember(run);
            this.reportPipelineStage(run, progress, 0, roles[0], 'grounding', 'running', 'Collecting bounded project, AST/POM, execution, history, and git evidence.');
            if (roles.some((role) => role === 'healer' || role === 'triager')) {
                if (healerIndex >= 0) {
                    this.reportMissionStage(run, progress, healerIndex, 'healer', 'inspect', 'running', 'Inspecting the latest batch and resolving grounded source evidence.');
                }
                healingEvidence = await this.loadLatestHealingEvidence(projectId, root);
                if (healerIndex >= 0) {
                    this.reportMissionStage(run, progress, healerIndex, 'healer', 'inspect', 'completed', `Inspected latest batch ${healingEvidence.batchMetadata?.id || '(none)'}: ${healingEvidence.failedTests.length} failed/timed-out test(s), ${healingEvidence.allowedSourceFiles.length} grounded source file(s).`);
                }
            }
            context = await this.projectContext(projectId, root, name, input, targetPaths);
            throwIfAborted(controller.signal);
            this.reportPipelineStage(run, progress, 0, roles[0], 'grounding', 'completed', 'Grounded project inventory, AST/POM symbols, latest execution/history, target excerpts, and git diff are ready.');
            for (let i = 0; i < roles.length; i += 1) {
                const role = roles[i];
                activeRole = role;
                activeStepIndex = i;
                const meta = metaFor(role);
                const step = run.steps[i];
                throwIfAborted(controller.signal);
                step.status = 'running';
                step.startedAt = new Date().toISOString();
                this.remember(run);
                progress(i, role, 'start', `${meta.title} started`);
                const config = this.roleConfigs()[role];
                const contractPath = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, AGENTS_DIR, `${role}.md`));
                const contract = (await readIfExistsAsync(contractPath, 128_000)) ?? buildContractMarkdown(meta);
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
                const hasHealerFailures = role === 'healer' && !latestHasNoFailures;
                if (role === 'healer' && latestHasNoFailures) {
                    this.reportMissionStage(run, progress, i, role, 'diagnose', 'skipped', 'No failed or timed-out test exists in the latest batch; AI diagnosis was not needed.');
                }
                else if (role === 'healer') {
                    this.reportMissionStage(run, progress, i, role, 'diagnose', 'running', 'AI is diagnosing the latest-batch evidence and synthesizing a grounded patch decision.');
                }
                const callAgentLlm = async (userPrompt, pipelineStageId) => {
                    return this.llm.callConfiguredLlm({
                        runId: run.runId,
                        systemPrompt: this.systemPrompt(meta, contract),
                        userPrompt: clipContext(userPrompt, MAX_AGENT_USER_CHARS),
                        overrideProvider: config.overriddenProvider ?? 'inherit',
                        overrideBaseUrl: config.overriddenBaseUrl ?? null,
                        overrideModel: config.overriddenModel ?? null,
                        json: true,
                        temperature: 0.1,
                        signal: controller.signal,
                        onTokenChunk: (chunk, metaForChunk) => {
                            runStreamChars += chunk.length;
                            emit('agent:stream-event', {
                                runId: run.runId,
                                projectId: run.projectId,
                                stepIndex: i,
                                role,
                                chunk,
                                tokenCount: Math.max(1, Math.ceil(runStreamChars / 4)),
                                elapsedMs: Date.now() - Date.parse(run.startedAt),
                                provider: target.provider,
                                model: target.model,
                                attempt: metaForChunk.attempt,
                                pipelineStageId,
                                timestamp: new Date().toISOString(),
                            });
                        },
                        onRetry: (retry) => progress(i, role, 'response', retry.message, { retryAttempt: retry.attempt, pipelineStageId }),
                    });
                };
                const parseAgentJson = (text) => {
                    if (role !== 'healer')
                        return extractJsonObject(text);
                    try {
                        return JSON.parse(text.trim());
                    }
                    catch {
                        return null;
                    }
                };
                if (latestHasNoFailures) {
                    provider = 'heuristic_offline';
                    usedModel = 'latest-execution-no-failures';
                    this.reportPipelineStage(run, progress, i, role, 'reasoning', 'running', 'No latest-batch failures; applying deterministic role rules.');
                    output = this.noFailureOutput(role, healingEvidence);
                    output.selfCritique = normalizeSelfCritique(output.selfCritique) || this.offlineSelfCritique(role);
                    this.reportPipelineStage(run, progress, i, role, 'reasoning', 'completed', 'Deterministic analysis completed against the latest-batch record.');
                    this.reportPipelineStage(run, progress, i, role, 'self_critique', 'running', 'Checking evidence scope, false positives, and role guardrails.');
                    this.reportPipelineStage(run, progress, i, role, 'self_critique', 'completed', 'Deterministic quality gate passed; no failure was reclassified or patched.');
                    this.reportPipelineStage(run, progress, i, role, 'verification', 'running', 'Verifying the structured result and required selfCritique contract.');
                    this.assertSelfCritique(output);
                    this.reportPipelineStage(run, progress, i, role, 'verification', 'completed', 'Output schema and latest-batch invariants verified.');
                    summary = 'offline';
                    progress(i, role, 'response', String(output.summary));
                }
                else if (target.available) {
                    this.reportPipelineStage(run, progress, i, role, 'reasoning', 'running', `Analyzing grounded evidence with ${configLabel}.`);
                    progress(i, role, 'response', `Calling ${configLabel}…`);
                    const reasoningCall = await callAgentLlm(prompt, 'reasoning');
                    provider = reasoningCall.provider;
                    usedModel = reasoningCall.resolvedModel || reasoningCall.model;
                    output = parseAgentJson(reasoningCall.text);
                    if (!output || typeof output !== 'object') {
                        throw new Error('The provider returned text that is not valid JSON for the declared Output JSON Schema.');
                    }
                    this.reportPipelineStage(run, progress, i, role, 'reasoning', 'completed', 'Role-specific analysis draft received.');
                    this.reportPipelineStage(run, progress, i, role, 'self_critique', 'running', 'Running an adversarial self-critique for edge cases, races, POM rules, and false positives.');
                    const critiquePrompt = this.composeSelfCritiquePrompt(meta, contract, prompt, output);
                    const critiqueCall = await callAgentLlm(critiquePrompt, 'self_critique');
                    provider = critiqueCall.provider;
                    usedModel = critiqueCall.resolvedModel || critiqueCall.model;
                    const critiquedOutput = parseAgentJson(critiqueCall.text);
                    if (!critiquedOutput || typeof critiquedOutput !== 'object') {
                        throw new Error('The self-critique pass did not return a valid final JSON object.');
                    }
                    output = role === 'healer'
                        ? this.validateHealerOutput(critiquedOutput, healingEvidence)
                        : critiquedOutput;
                    this.assertSelfCritique(output);
                    this.reportPipelineStage(run, progress, i, role, 'self_critique', 'completed', 'Adversarial self-critique passed and the final structured output is ready.');
                    this.reportPipelineStage(run, progress, i, role, 'verification', 'running', 'Running deterministic output and TypeScript checks before accepting any code.');
                    let diagnostics = await this.verifyGeneratedTypeScript(role, output, root, healingEvidence ?? undefined);
                    if (diagnostics.length) {
                        progress(i, role, 'response', `TypeScript verification found ${diagnostics.length} diagnostic(s); requesting one self-correction pass.`);
                        const correctionPrompt = this.composeCompilerCorrectionPrompt(meta, contract, prompt, output, diagnostics);
                        const correctionCall = await callAgentLlm(correctionPrompt, 'verification');
                        provider = correctionCall.provider;
                        usedModel = correctionCall.resolvedModel || correctionCall.model;
                        const corrected = parseAgentJson(correctionCall.text);
                        if (!corrected || typeof corrected !== 'object')
                            throw new Error('Compiler self-correction did not return valid JSON.');
                        output = role === 'healer'
                            ? this.validateHealerOutput(corrected, healingEvidence)
                            : corrected;
                        this.assertSelfCritique(output);
                        diagnostics = await this.verifyGeneratedTypeScript(role, output, root, healingEvidence ?? undefined);
                        if (diagnostics.length)
                            throw new Error(`TypeScript deterministic verification failed after one correction pass:\n${diagnostics.join('\n')}`);
                    }
                    this.reportPipelineStage(run, progress, i, role, 'verification', 'completed', diagnostics.length ? 'Compiler correction verified successfully.' : 'Structured output passed deterministic verification.');
                }
                else {
                    provider = 'heuristic_offline';
                    usedModel = 'deterministic-project-analysis';
                    progress(i, role, 'response', 'No provider key configured — running the agent in deterministic offline mode.');
                    this.reportPipelineStage(run, progress, i, role, 'reasoning', 'running', 'Applying deterministic project analysis from verified local evidence.');
                    output = await this.offlineOutput(role, projectId, root, input, targetPaths, healingEvidence ?? undefined);
                    output.selfCritique = this.offlineSelfCritique(role);
                    this.reportPipelineStage(run, progress, i, role, 'reasoning', 'completed', 'Deterministic analysis completed without model-generated claims.');
                    this.reportPipelineStage(run, progress, i, role, 'self_critique', 'running', 'Checking deterministic result against evidence and role guardrails.');
                    this.assertSelfCritique(output);
                    this.reportPipelineStage(run, progress, i, role, 'self_critique', 'completed', 'Deterministic self-critique passed.');
                    this.reportPipelineStage(run, progress, i, role, 'verification', 'running', 'Verifying output schema and code-safety invariants.');
                    const diagnostics = await this.verifyGeneratedTypeScript(role, output, root, healingEvidence ?? undefined);
                    if (diagnostics.length)
                        throw new Error(`Offline TypeScript verification failed:\n${diagnostics.join('\n')}`);
                    this.reportPipelineStage(run, progress, i, role, 'verification', 'completed', 'Output passed deterministic verification.');
                    summary = 'offline';
                }
                if (role === 'healer') {
                    if (hasHealerFailures) {
                        this.reportMissionStage(run, progress, i, role, 'diagnose', 'completed', 'Forensic classification and patch synthesis are complete; application defects remain report-only.');
                        const healingOutput = output;
                        step.output = healingOutput;
                        this.remember(run);
                        const allApplicationDefects = healingOutput.cases.length > 0 && healingOutput.cases.every((entry) => entry.classification === 'application_defect');
                        if (allApplicationDefects) {
                            healingOutput.cases = healingOutput.cases.map((entry) => ({
                                ...entry,
                                targetFile: '',
                                originalSnippet: '',
                                replacementSnippet: '',
                                codeUpdatedInProject: false,
                                validationStatus: 'NOT_RUN',
                                validationDurationMs: 0,
                                validationLog: 'Application Defect (Test Code Preserved)',
                            }));
                            this.reportMissionStage(run, progress, i, role, 'patch', 'skipped', 'Application Defect (Test Code Preserved) — no test source was patched.');
                            this.reportMissionStage(run, progress, i, role, 'validate', 'skipped', 'Application Defect (Test Code Preserved) — targeted test-code validation was not run.');
                            output = healingOutput;
                        }
                        else {
                            this.reportMissionStage(run, progress, i, role, 'patch', 'running', 'Creating a fresh backup before each uniquely grounded patch; assertions and POM boundaries remain guarded.');
                            output = await this.applyHealerCases(healingOutput, healingEvidence, root, (message, outputStream, stageId) => progress(i, role, 'response', message, { ...(outputStream ? { outputStream } : {}), ...(stageId ? { stageId } : {}) }), (stageId, status, message) => this.reportMissionStage(run, progress, i, role, stageId, status, message), controller.signal);
                        }
                    }
                    else {
                        this.reportMissionStage(run, progress, i, role, 'patch', 'skipped', 'No failing test requires a source patch.');
                        this.reportMissionStage(run, progress, i, role, 'validate', 'skipped', 'Targeted validation was not needed for a green latest batch.');
                    }
                }
                throwIfAborted(controller.signal);
                if (branchesOn(role)) {
                    // Cross-agent context for the next hop: the previous agent's structured output.
                    previousOutput = output;
                }
                const files = await this.filesFromOutput(output, root);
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
            this.reportPipelineStage(run, progress, run.steps.length - 1, roles[roles.length - 1], 'report', 'running', 'Finalizing the run report and durable result record.');
            if (healerIndex >= 0) {
                this.reportMissionStage(run, progress, healerIndex, 'healer', 'report', 'running', 'Generating the forensic PDF and HTML/ZIP report bundle.');
            }
            await this.generateHealingReport(run, healingEvidence);
            if (healerIndex >= 0) {
                const output = run.steps[healerIndex]?.output;
                const reportStatus = output?.reportError ? 'failed' : output?.reportArtifacts ? 'completed' : 'skipped';
                this.reportMissionStage(run, progress, healerIndex, 'healer', 'report', reportStatus, output?.reportError ? `Report export failed: ${output.reportError}` : output?.reportArtifacts ? 'PDF and HTML/ZIP report artifacts are ready to download.' : 'No healer result was produced for report export.');
            }
            this.reportPipelineStage(run, progress, run.steps.length - 1, roles[roles.length - 1], 'report', 'completed', 'Final structured result and report metadata are persisted.');
            run.status = run.steps.some((step) => (step.fileChanges?.length ?? 0) > 0) ? 'awaiting_approval' : 'completed';
            run.finishedAt = new Date().toISOString();
            this.remember(run);
            progress(run.steps.length - 1, roles[roles.length - 1], 'done', `Run ${run.runId} ${run.status.replace('_', ' ')}.`);
            return run;
        }
        catch (error) {
            const cancelled = controller.signal.aborted || error?.name === 'AbortError';
            for (const stage of run.pipelineStages || []) {
                if (stage.status === 'running') {
                    this.reportPipelineStage(run, progress, activeStepIndex, activeRole, stage.id, cancelled ? 'cancelled' : 'failed', cancelled ? 'Stopped by user.' : error?.message || String(error));
                }
                else if (stage.status === 'pending') {
                    this.reportPipelineStage(run, progress, activeStepIndex, activeRole, stage.id, cancelled ? 'cancelled' : 'skipped', cancelled ? 'Not started because the run was stopped.' : 'Not reached because an earlier stage failed.');
                }
            }
            if (healerIndex >= 0) {
                const healerOutput = run.steps[healerIndex]?.output;
                if (!cancelled && healerOutput && !healerOutput.reportArtifacts && !healerOutput.reportError) {
                    this.reportMissionStage(run, progress, healerIndex, 'healer', 'report', 'running', 'Finishing the forensic report for the cancelled/failed run.');
                    await this.generateHealingReport(run, healingEvidence);
                    const completedOutput = run.steps[healerIndex]?.output;
                    this.reportMissionStage(run, progress, healerIndex, 'healer', 'report', completedOutput?.reportError ? 'failed' : completedOutput?.reportArtifacts ? 'completed' : 'skipped', completedOutput?.reportError ? `Report export failed: ${completedOutput.reportError}` : 'Forensic report export finished.');
                }
                for (const snapshot of run.missionStages || []) {
                    if (snapshot.status === 'running') {
                        this.reportMissionStage(run, progress, healerIndex, 'healer', snapshot.id, cancelled ? 'cancelled' : 'failed', cancelled ? 'Stage cancelled by user.' : error?.message || String(error));
                    }
                    else if (snapshot.status === 'pending') {
                        this.reportMissionStage(run, progress, healerIndex, 'healer', snapshot.id, cancelled ? 'cancelled' : 'skipped', cancelled ? 'Not started because the run was cancelled.' : 'Not reached because an earlier stage failed.');
                    }
                }
            }
            if (cancelled) {
                run.status = 'cancelled';
                run.finishedAt = new Date().toISOString();
                run.steps = run.steps.map((step) => step.status === 'running' || step.status === 'pending'
                    ? { ...step, status: 'cancelled', error: 'Cancelled by user.', finishedAt: run.finishedAt }
                    : step);
                this.remember(run);
                progress(activeStepIndex, activeRole, 'cancelled', `Run ${run.runId} was cancelled.`);
                return run;
            }
            await this.generateHealingReport(run, healingEvidence);
            run.status = 'failed';
            run.finishedAt = new Date().toISOString();
            const failing = run.steps.find((step) => step.status === 'running');
            if (failing) {
                failing.status = 'error';
                failing.error = error?.message || String(error);
                failing.finishedAt = run.finishedAt;
            }
            this.remember(run);
            progress(activeStepIndex, activeRole, 'step_error', error?.message || String(error));
            throw error;
        }
        finally {
            this.pendingRuns.delete(run.runId);
            this.activeRuns.delete(run.runId);
            this.llm.releaseAgentRun(run.runId);
        }
    }
    systemPrompt(meta, contract) {
        const healerRules = meta.role === 'healer'
            ? [
                'For healer runs, the canonical output schema below overrides any older schema in the project Markdown contract.',
                'Return exactly one raw JSON object with exactly these top-level keys: batchId, overallVerdict, summary, confidence, selfCritique, cases.',
                'Each case must include testTitle, specFile, classification, issueType, rootCause, applicationDefectDetails, targetFile, originalSnippet, replacementSnippet, and explanation; also provide subtype, exactEvidence, expectedBehavior, and actualBehavior for the Jira-ready report when the evidence supports them.',
                'Use the exact latest batchId from the grounded evidence, include one case for every failed/timedOut test, and use only evidence file paths.',
                'An application_defect case must set issueType to null, leave targetFile/originalSnippet/replacementSnippet empty, and provide concise evidence in applicationDefectDetails plus exactEvidence, expectedBehavior, and actualBehavior.',
                'An automation_script_issue case must choose issueType from stale_locator, strict_mode_collision, timing_sync, navigation_state, or other; use a non-empty uniquely grounded originalSnippet and non-empty replacementSnippet.',
                'Never weaken/delete assertions, add waitForTimeout, or use { force: true }. Keep Page Object changes free of expect/assert; assertions remain in test(...) specs.',
            ]
            : [];
        const contractForPrompt = clipContext(contract, 3_100);
        return clipContext([
            `You are the "${meta.title}" agent inside Playwright Automation Control Center (PACC), operating under Elite v3.`,
            `Your project contract is authoritative:`,
            contractForPrompt,
            `Rules: complete Ground → Analyze → Self-Critique → Deterministic Verify before reporting. Return one final JSON object matching the output schema, including a structured selfCritique { passed, checks, issuesFound, correctionsMade }. No prose outside JSON. Never invent files or evidence; distinguish uncertainty. Do not reveal chain-of-thought.`,
            `Deterministic, auditable output beats creative output.`,
            ...healerRules,
        ].join('\n'), MAX_AGENT_SYSTEM_CHARS);
    }
    composePrompt(meta, contract, input, context, previousOutput, targetPaths, healingEvidence) {
        const schema = JSON.stringify(outputSchemaFor(meta), null, 2);
        const usesLatestBatchEvidence = (meta.role === 'healer' || meta.role === 'triager') && Boolean(healingEvidence);
        const evidenceHeader = usesLatestBatchEvidence ? '## Grounded latest-batch failure evidence (JSON)\n' : '';
        const evidenceAwareRole = meta.role === 'healer' || meta.role === 'triager';
        const boundedInput = meta.role === 'healer'
            ? clipContext(String(input || '').trim(), 800)
            : meta.role === 'triager'
                ? clipContext(String(input || '').trim(), 1_500)
                : input?.trim();
        const boundedTargets = targetPaths?.length
            ? (evidenceAwareRole ? clipContext(targetPaths.join('\n'), 800) : targetPaths.join('\n'))
            : '';
        const boundedPreviousOutput = previousOutput
            ? (evidenceAwareRole ? clipContext(JSON.stringify(previousOutput, null, 2), 1_200) : JSON.stringify(previousOutput, null, 2))
            : '';
        const projectContext = meta.role === 'healer'
            ? context.split(/\n\n(?=Target file contents:)/)[0]
            : context;
        const boundedProjectContext = evidenceAwareRole
            ? clipContext(projectContext, meta.role === 'healer' ? 1_500 : 2_500)
            : context;
        const makePrompt = (latestBatchPayload) => [
            `## Task input`,
            boundedInput || '(none provided)',
            ``,
            boundedTargets ? `## Target files\n${boundedTargets}\n` : '',
            boundedPreviousOutput ? `## Previous agent output\n${boundedPreviousOutput}\n` : '',
            latestBatchPayload,
            `## Project context`,
            boundedProjectContext,
            ``,
            `## Output JSON Schema`,
            schema,
        ]
            .filter(Boolean)
            .join('\n');
        if (usesLatestBatchEvidence && healingEvidence) {
            // Keep this structured block valid JSON: clipping the assembled prompt can truncate an
            // error string mid-escape and make the entire evidence payload unusable to the model.
            const emptyEvidencePrompt = makePrompt(evidenceHeader);
            const availableEvidenceChars = Math.max(0, MAX_AGENT_USER_CHARS - emptyEvidencePrompt.length);
            const evidenceBudget = Math.min(HEALER_EVIDENCE_CHAR_BUDGET, availableEvidenceChars);
            const compactEvidence = compactHealingEvidence(healingEvidence, evidenceBudget);
            return makePrompt(`${evidenceHeader}${JSON.stringify(compactEvidence)}`);
        }
        return makePrompt('');
    }
    composeSelfCritiquePrompt(meta, contract, groundedPrompt, draft) {
        const schema = meta.role === 'healer' ? HEALER_JSON_SCHEMA : outputSchemaFor(meta);
        return clipContext([
            'SELF-CRITIQUE PASS: adversarially inspect the draft, then return the complete corrected final JSON object matching the exact schema. Do not reveal chain-of-thought.',
            'Check evidence traceability, edge/boundary cases, false positives, asynchronous races, selector resilience, POM separation, and every role-specific contract rule. Correct concrete issues before setting selfCritique.passed=true.',
            'selfCritique must be { passed: boolean, checks: string[], issuesFound: string[], correctionsMade: string[] }; list concise audit outcomes only.',
            `## Grounded task/evidence (bounded)\n${clipContext(groundedPrompt, 2_200)}`,
            `## Candidate JSON to audit\n${clipContext(JSON.stringify(draft, null, 2), 4_400)}`,
            `## Required output schema\n${clipContext(JSON.stringify(schema, null, 2), 1_100)}`,
            `## Role contract\n${clipContext(ELITE_V3_SPECIALIST_CONTRACTS[meta.role], 900)}\n${clipContext(contract, 700)}`,
        ].join('\n\n'), MAX_AGENT_USER_CHARS);
    }
    composeCompilerCorrectionPrompt(meta, contract, groundedPrompt, output, diagnostics) {
        return clipContext([
            'DETERMINISTIC COMPILER CORRECTION: fix every supplied TypeScript transpile diagnostic in exactly one pass. Return the complete final JSON object matching the declared schema; preserve all behavior and grounded evidence.',
            'Do not weaken assertions, add sleeps, widen selectors, or change unrelated files. Include a concise selfCritique of the correction. Do not reveal chain-of-thought.',
            `## Grounded task (bounded)\n${clipContext(groundedPrompt, 1_500)}`,
            `## Compiler diagnostics\n${clipContext(diagnostics.join('\n'), 2_000)}`,
            `## Candidate output to correct\n${clipContext(JSON.stringify(output, null, 2), 3_600)}`,
            `## Role rules\n${clipContext(ELITE_V3_SPECIALIST_CONTRACTS[meta.role], 900)}\n${clipContext(contract, 500)}`,
        ].join('\n\n'), MAX_AGENT_USER_CHARS);
    }
    offlineSelfCritique(role) {
        return {
            passed: true,
            checks: [
                'Output is derived only from the supplied SQLite and project-file evidence.',
                `The deterministic ${role} implementation emitted no unsupported model-generated claims.`,
                'Role guardrails and required output shape were checked before acceptance.',
            ],
            issuesFound: [],
            correctionsMade: [],
        };
    }
    assertSelfCritique(output) {
        const critique = normalizeSelfCritique(output?.selfCritique);
        if (!critique || !critique.checks.length)
            throw new Error('Final output is missing the required structured selfCritique quality gate.');
        if (!critique.passed) {
            const detail = critique.issuesFound.slice(0, 3).join('; ') || 'unresolved quality gate';
            throw new Error(`Agent self-critique did not pass: ${detail}`);
        }
        output.selfCritique = critique;
        return critique;
    }
    /** In-memory syntax/transpile diagnostics for every generated or healed TypeScript file. */
    async verifyGeneratedTypeScript(role, output, root, evidence) {
        const candidates = [];
        if (role === 'generator') {
            const files = Array.isArray(output?.files) ? output.files : [];
            for (const file of files.slice(0, 30)) {
                const filePath = String(file?.path || file?.relativePath || '').replace(/\\/g, '/');
                if (/\.tsx?$/.test(filePath) && typeof file?.content === 'string')
                    candidates.push({ filePath, source: file.content });
            }
        }
        else if (role === 'healer' && evidence) {
            const allowed = new Set(evidence.allowedSourceFiles);
            for (const entry of (Array.isArray(output?.cases) ? output.cases : [])) {
                if (entry?.classification !== 'automation_script_issue')
                    continue;
                const rawPath = String(entry.targetFile || '').replace(/\\/g, '/');
                if (!/\.tsx?$/.test(rawPath))
                    continue;
                try {
                    const target = this.resolveHealerPath(root, rawPath, allowed);
                    const source = await fs_1.default.promises.readFile(target.absolutePath, 'utf-8');
                    const match = locateUniqueSnippet(source, String(entry.originalSnippet || ''));
                    if (match.count !== 1) {
                        return [`${target.relativePath}: expected one grounded source match, found ${match.count}; no patch was accepted.`];
                    }
                    const updated = `${source.slice(0, match.start)}${String(entry.replacementSnippet || '')}${source.slice(match.end)}`;
                    candidates.push({ filePath: target.relativePath, source: updated });
                }
                catch (error) {
                    return [`${rawPath}: ${error?.message || String(error)}`];
                }
            }
        }
        const diagnostics = [];
        for (const candidate of candidates) {
            const result = typescript_1.default.transpileModule(candidate.source, {
                fileName: candidate.filePath,
                reportDiagnostics: true,
                compilerOptions: {
                    target: typescript_1.default.ScriptTarget.ES2022,
                    module: typescript_1.default.ModuleKind.ESNext,
                    jsx: typescript_1.default.JsxEmit.ReactJSX,
                    isolatedModules: true,
                    noEmit: true,
                },
            });
            for (const diagnostic of result.diagnostics || []) {
                if (diagnostic.category !== typescript_1.default.DiagnosticCategory.Error)
                    continue;
                const location = diagnostic.file && diagnostic.start !== undefined
                    ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
                    : null;
                const line = location ? `:${location.line + 1}:${location.character + 1}` : '';
                diagnostics.push(`${candidate.filePath}${line}: TS${diagnostic.code} ${typescript_1.default.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
            }
            if (/\bwaitForTimeout\s*\(/.test(candidate.source))
                diagnostics.push(`${candidate.filePath}: PACC-VERIFY waitForTimeout is forbidden; use observable Playwright synchronization.`);
            if (/Page\.tsx?$/.test(candidate.filePath) && /\b(?:expect|assert)\s*\(/.test(candidate.source))
                diagnostics.push(`${candidate.filePath}: PACC-VERIFY Page Objects must not own test assertions.`);
        }
        return diagnostics;
    }
    /**
     * Loads newest-batch failures and a bounded relative-import graph using async file I/O.
     * Each prompt source excerpt is capped at 250 lines and guarded by project-root containment.
     */
    async loadLatestHealingEvidence(projectId, root) {
        const db = (0, db_1.getDb)();
        const row = db.prepare(`SELECT id, description, mode, environment, browsers, status, total_tests, passed, failed,
              timed_out, skipped, flaky, start_time AS started_at, end_time, duration_ms, html_report_path
         FROM execution_batches WHERE project_id = ? ORDER BY started_at DESC LIMIT 1`).get(projectId);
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
            id: String(row.id), startedAt: String(row.started_at || ''), endedAt: row.end_time ? String(row.end_time) : null,
            status: String(row.status || ''), totalTests: Number(row.total_tests || 0), passed: Number(row.passed || 0),
            failed: Number(row.failed || 0), timedOut: Number(row.timed_out || 0), skipped: Number(row.skipped || 0),
            flaky: Number(row.flaky || 0), durationMs: Number(row.duration_ms || 0), description: String(row.description || ''),
            mode: String(row.mode || ''), environment: String(row.environment || ''), browsers,
            htmlReportPath: String(row.html_report_path || ''),
        };
        const failedRows = db.prepare(`SELECT test_title, browser, duration_ms, error_message, stack_trace, file_path, status
         FROM test_results WHERE execution_id = ? AND project_id = ? AND status IN ('failed', 'timedOut') ORDER BY timestamp ASC`).all(row.id, projectId);
        const allowed = new Map();
        const failedTests = [];
        const specFileContents = [];
        const pageObjectContents = [];
        let sourceFilesRead = 0;
        const readProjectSource = async (absolutePath, anchors = []) => {
            try {
                if (sourceFilesRead >= 120)
                    return null;
                const safe = (0, pathSecurity_1.assertPathWithinRoot)(root, absolutePath);
                const contents = await readIfExistsAsync(safe, 1_000_000, anchors);
                if (!contents)
                    return null;
                sourceFilesRead += 1;
                return { relativePath: path_1.default.relative(root, safe).replace(/\\/g, '/'), contents };
            }
            catch {
                return null;
            }
        };
        const resolveSpec = async (filePath, title) => {
            try {
                const candidate = path_1.default.isAbsolute(filePath) ? filePath : path_1.default.resolve(root, filePath);
                const safe = (0, pathSecurity_1.assertPathWithinRoot)(root, candidate);
                const source = await readProjectSource(safe, [title]);
                if (!source || !/\.spec\.[cm]?[jt]sx?$/.test(source.relativePath))
                    return null;
                allowed.set(source.relativePath, source.contents);
                return { absolutePath: safe, relativePath: source.relativePath };
            }
            catch {
                return null;
            }
        };
        const resolveImportedFile = async (specPath, request) => {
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
            else if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) {
                const stem = base.slice(0, -extension.length);
                for (const ext of ['.ts', '.tsx', '.js', '.jsx'])
                    attempts.push(`${stem}${ext}`);
            }
            for (const candidate of attempts) {
                try {
                    const safe = (0, pathSecurity_1.assertPathWithinRoot)(root, candidate);
                    const stat = await fs_1.default.promises.stat(safe);
                    if (stat.isFile() && !EXCLUDED_CONTEXT_DIRS.has(path_1.default.relative(root, safe).split(path_1.default.sep)[0]))
                        return safe;
                }
                catch { /* imports outside the project or absent files are intentionally ignored */ }
            }
            return null;
        };
        const visitedImportFiles = new Set();
        const collectRelativeImports = async (sourcePath, sourceContents, depth = 0) => {
            if (depth > 6 || visitedImportFiles.size >= 100)
                return;
            const importPattern = /(?:\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s*)?|\bexport\s+(?:[\s\S]*?\s+from\s*))['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
            for (const match of sourceContents.matchAll(importPattern)) {
                const request = match[1] || match[2] || match[3] || '';
                const imported = await resolveImportedFile(sourcePath, request);
                if (!imported)
                    continue;
                const importedSource = await readProjectSource(imported);
                if (!importedSource || visitedImportFiles.has(importedSource.relativePath))
                    continue;
                visitedImportFiles.add(importedSource.relativePath);
                allowed.set(importedSource.relativePath, importedSource.contents);
                pageObjectContents.push({ filePath: importedSource.relativePath, contents: importedSource.contents });
                await collectRelativeImports(imported, importedSource.contents, depth + 1);
            }
        };
        for (const result of failedRows.slice(0, 60)) {
            const title = String(result.test_title || '');
            const spec = await resolveSpec(String(result.file_path || ''), title);
            const specFilePath = spec?.relativePath || String(result.file_path || '');
            failedTests.push({
                title, browser: String(result.browser || ''), duration: Number(result.duration_ms || 0),
                error: String(result.error_message || ''), stack: String(result.stack_trace || ''), specFilePath,
            });
            if (!spec)
                continue;
            const source = await readProjectSource(spec.absolutePath, [title]);
            if (!source)
                continue;
            const existingSpec = specFileContents.find((item) => item.specFilePath === source.relativePath);
            if (!existingSpec)
                specFileContents.push({ specFilePath: source.relativePath, contents: source.contents });
            await collectRelativeImports(spec.absolutePath, source.contents);
        }
        return {
            batchMetadata,
            failedTests,
            specFileContents,
            pageObjectContents,
            allowedSourceFiles: [...allowed.keys()].sort(),
        };
    }
    validateHealerOutput(raw, evidence) {
        const expectedKeys = ['batchId', 'overallVerdict', 'summary', 'confidence', 'selfCritique', 'cases'].sort();
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            throw new Error('Healer response must be a JSON object.');
        if (Object.keys(raw).sort().join('|') !== expectedKeys.join('|')) {
            throw new Error('Healer response must contain exactly batchId, overallVerdict, summary, confidence, selfCritique, and cases.');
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
        const selfCritique = normalizeSelfCritique(raw.selfCritique);
        if (!selfCritique || !selfCritique.checks.length || !selfCritique.passed)
            throw new Error('Healer selfCritique must pass and include at least one explicit check.');
        if (!Array.isArray(raw.cases))
            throw new Error('Healer response cases must be an array.');
        const requiredCaseKeys = [
            'testTitle', 'specFile', 'classification', 'issueType', 'rootCause', 'applicationDefectDetails',
            'targetFile', 'originalSnippet', 'replacementSnippet', 'explanation',
        ];
        const reportCaseKeys = ['subtype', 'exactEvidence', 'expectedBehavior', 'actualBehavior'];
        const allowedCaseKeys = new Set([...requiredCaseKeys, ...reportCaseKeys]);
        const cases = raw.cases.map((candidate, index) => {
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
                throw new Error(`Healer case ${index + 1} does not match the strict case schema.`);
            }
            const candidateKeys = Object.keys(candidate);
            if (requiredCaseKeys.some((key) => !candidateKeys.includes(key)) || candidateKeys.some((key) => !allowedCaseKeys.has(key))) {
                throw new Error(`Healer case ${index + 1} does not match the strict case schema.`);
            }
            for (const field of ['testTitle', 'specFile', 'rootCause', 'targetFile', 'originalSnippet', 'replacementSnippet', 'explanation']) {
                if (typeof candidate[field] !== 'string')
                    throw new Error(`Healer case ${index + 1} field ${field} must be a string.`);
            }
            for (const field of reportCaseKeys) {
                if (candidate[field] !== undefined && typeof candidate[field] !== 'string') {
                    throw new Error(`Healer case ${index + 1} field ${field} must be a string when provided.`);
                }
            }
            if (!['automation_script_issue', 'application_defect'].includes(candidate.classification)) {
                throw new Error(`Healer case ${index + 1} classification is invalid.`);
            }
            if (candidate.applicationDefectDetails !== null && typeof candidate.applicationDefectDetails !== 'string') {
                throw new Error(`Healer case ${index + 1} applicationDefectDetails must be a string or null.`);
            }
            if (candidate.classification === 'application_defect') {
                if (candidate.issueType !== null)
                    throw new Error(`Application-defect case ${index + 1} must set issueType to null.`);
                // Even a malformed/model-suggested source edit is discarded. Product defects are report-only.
            }
            else if (typeof candidate.issueType !== 'string' || !HEALER_ISSUE_TYPES.has(candidate.issueType)) {
                throw new Error(`Automation case ${index + 1} issueType is invalid.`);
            }
            const failingTest = evidence.failedTests.find((test) => test.title === candidate.testTitle && test.specFilePath === candidate.specFile);
            const source = evidence.specFileContents.find((item) => item.specFilePath === candidate.specFile)?.contents || '';
            const failingBlock = source ? extractFailingTestBlock(source, candidate.testTitle) || source : '';
            const assertions = failingBlock.split(/\r?\n/).map((line) => line.trim()).filter((line) => /\b(?:expect|assert)\s*\(/.test(line)).slice(0, 8);
            const exactEvidence = [failingTest?.error, failingTest?.stack].map((value) => String(value || '').trim()).filter(Boolean).join('\n').slice(0, 16_000) || String(candidate.exactEvidence || '').trim().slice(0, 16_000);
            const applicationDetails = candidate.applicationDefectDetails === null ? '' : String(candidate.applicationDefectDetails || '').trim();
            const rootCause = String(candidate.rootCause || '').trim();
            const inferredSubtype = candidate.classification === 'application_defect'
                ? /\b5\d\d\b|HTTP\s*5\d\d|server error|service unavailable/i.test(`${failingTest?.error || ''} ${applicationDetails}`)
                    ? 'API / service availability'
                    : /\b4\d\d\b|HTTP\s*4\d\d|unauthorized|forbidden|validation response/i.test(`${failingTest?.error || ''} ${applicationDetails}`)
                        ? 'API contract / response'
                        : /render|visible|text|UI state|display/i.test(`${failingTest?.error || ''} ${applicationDetails}`)
                            ? 'Incorrect rendered/product state'
                            : 'Product behavior regression'
                : String(candidate.issueType || 'other').replace(/_/g, ' ');
            const expectedBehavior = String(candidate.expectedBehavior || '').trim() || (assertions.length
                ? `The failing test expects the product to satisfy: ${assertions.join(' ')}\nTest: ${candidate.testTitle}`
                : `The product should satisfy the behavior asserted by the failing test “${candidate.testTitle}”.`);
            const actualBehavior = String(candidate.actualBehavior || '').trim() || applicationDetails || String(failingTest?.error || '').trim() || 'The latest execution failed; see the exact evidence and stack trace below.';
            return {
                testTitle: candidate.testTitle,
                specFile: candidate.specFile,
                classification: candidate.classification,
                issueType: candidate.issueType,
                rootCause: rootCause || actualBehavior,
                applicationDefectDetails: candidate.classification === 'application_defect'
                    ? applicationDetails || actualBehavior
                    : candidate.applicationDefectDetails,
                subtype: String(candidate.subtype || inferredSubtype).trim().slice(0, 500),
                exactEvidence,
                expectedBehavior: expectedBehavior.slice(0, 4_000),
                actualBehavior: actualBehavior.slice(0, 4_000),
                targetFile: candidate.classification === 'application_defect' ? '' : candidate.targetFile,
                originalSnippet: candidate.classification === 'application_defect' ? '' : candidate.originalSnippet,
                replacementSnippet: candidate.classification === 'application_defect' ? '' : candidate.replacementSnippet,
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
        const hasApplicationDefect = cases.some((entry) => entry.classification === 'application_defect');
        const hasAutomationIssue = cases.some((entry) => entry.classification === 'automation_script_issue');
        const overallVerdict = hasApplicationDefect && hasAutomationIssue
            ? 'mixed'
            : hasApplicationDefect
                ? 'application_defect'
                : cases.length
                    ? 'automation_healed'
                    : raw.overallVerdict;
        return {
            batchId: expectedBatchId,
            overallVerdict,
            summary: raw.summary.trim(),
            confidence,
            selfCritique,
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
        try {
            ArtifactRetentionService_1.artifactRetentionService.pruneProjectBackups(root);
        }
        catch (error) {
            console.warn('[Artifact Retention] Could not prune old project backups:', error?.message || error);
        }
        return backupPath;
    }
    async applyHealerCases(output, evidence, root, onProgress, onStage, signal) {
        const allowlist = new Set(evidence.allowedSourceFiles);
        const specAllowlist = new Set(evidence.specFileContents.map((source) => source.specFilePath));
        const cases = output.cases.map((entry) => ({
            ...entry,
            ...(entry.classification === 'application_defect' ? { targetFile: '', originalSnippet: '', replacementSnippet: '' } : {}),
            codeUpdatedInProject: false,
            validationStatus: (entry.classification === 'application_defect' ? 'NOT_RUN' : 'NOT_APPLIED'),
            validationDurationMs: 0,
            validationLog: entry.classification === 'application_defect' ? 'Application Defect (Test Code Preserved)' : '',
        }));
        const groups = new Map();
        for (const entry of cases) {
            if (entry.classification === 'application_defect') {
                entry.targetFile = '';
                entry.originalSnippet = '';
                entry.replacementSnippet = '';
                entry.codeUpdatedInProject = false;
                entry.validationStatus = 'NOT_RUN';
                entry.validationLog = 'Application Defect (Test Code Preserved)';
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
        let validatedGroups = 0;
        let appliedCandidates = 0;
        for (const [specFile, groupedCases] of groups) {
            throwIfAborted(signal);
            const patchedCases = [];
            const originalBackups = new Map();
            const applyErrors = [];
            onStage('patch', 'running', `Backing up and applying grounded patch candidates for ${specFile}.`);
            for (const entry of groupedCases) {
                throwIfAborted(signal);
                try {
                    if (!entry.originalSnippet.trim())
                        throw new Error('originalSnippet must not be empty.');
                    if (!entry.replacementSnippet.trim())
                        throw new Error('replacementSnippet must not be empty.');
                    if (/\bwaitForTimeout\s*\(/i.test(entry.replacementSnippet)) {
                        throw new Error('Patch refused: waitForTimeout is forbidden; use observable Playwright synchronization.');
                    }
                    if (/\bforce\s*:\s*true\b/i.test(entry.replacementSnippet)) {
                        throw new Error('Patch refused: { force: true } is forbidden.');
                    }
                    const target = this.resolveHealerPath(root, entry.targetFile, allowlist);
                    const current = fs_1.default.readFileSync(target.absolutePath, 'utf8');
                    const snippetMatch = locateUniqueSnippet(current, entry.originalSnippet);
                    if (snippetMatch.count !== 1) {
                        throw new Error(snippetMatch.count === 0
                            ? `originalSnippet was not found in ${target.relativePath} (including whitespace-normalized matching).`
                            : `originalSnippet matched ${snippetMatch.count} times in ${target.relativePath}; refusing an ambiguous patch.`);
                    }
                    const actualOriginal = current.slice(snippetMatch.start, snippetMatch.end);
                    const assertionCount = (text) => (text.match(/\b(?:expect|assert)\s*\(/g) || []).length;
                    if (assertionCount(entry.replacementSnippet) < assertionCount(actualOriginal)) {
                        throw new Error('Patch refused because it removes an existing test assertion.');
                    }
                    // Keep the standing Page Object invariant: assertions live in specs only.
                    const pageObjectDirectories = new Set(['page', 'pages', 'pageobject', 'pageobjects', 'page-object', 'page-objects', 'page_object', 'page_objects', 'pom', 'poms']);
                    const isPageObject = target.relativePath.split('/').slice(0, -1).some((segment) => pageObjectDirectories.has(segment.toLowerCase())) ||
                        /(?:page|pageobject)s?\.(?:tsx?|jsx?)$/i.test(target.relativePath) ||
                        /\bclass\s+[A-Za-z_$][\w$]*(?:Page|PageObject)\b/.test(current);
                    const updated = `${current.slice(0, snippetMatch.start)}${entry.replacementSnippet}${current.slice(snippetMatch.end)}`;
                    if (isPageObject && /\b(?:expect|assert)\s*\(/.test(updated)) {
                        throw new Error('POM guardrail: expect()/assert() assertions must remain inside test(...) specs, not Page Objects.');
                    }
                    // Every write receives a fresh .bak; the first backup is the rollback point for this spec.
                    const backupPath = this.createHealerBackup(root, target.absolutePath);
                    if (!originalBackups.has(target.absolutePath))
                        originalBackups.set(target.absolutePath, backupPath);
                    entry.backupFilePath = backupPath;
                    fs_1.default.writeFileSync((0, pathSecurity_1.assertPathWithinRoot)(root, target.absolutePath), updated, 'utf8');
                    entry.targetFile = target.relativePath;
                    patchedCases.push({ entry, targetPath: target.absolutePath });
                    appliedCandidates += 1;
                    onProgress(`Created backup and applied ${snippetMatch.mode === 'exact' ? 'exact' : 'whitespace-normalized'} grounded patch to ${target.relativePath}.`);
                }
                catch (error) {
                    entry.validationStatus = 'NOT_APPLIED';
                    entry.codeUpdatedInProject = false;
                    entry.validationLog = error?.message || String(error);
                    applyErrors.push(`${entry.targetFile}: ${entry.validationLog}`);
                    onProgress(`Patch candidate refused for ${entry.targetFile}: ${entry.validationLog}`, 'stderr');
                }
            }
            if (!patchedCases.length)
                continue;
            onStage('patch', 'completed', `Backup and patch complete for ${specFile}; ${patchedCases.length} candidate edit(s) are ready for isolated validation.`);
            onStage('validate', 'running', `Running isolated Playwright validation: npx playwright test ${specFile}`);
            onProgress(`Running targeted Playwright validation: npx playwright test ${specFile}`, undefined, 'validate');
            const validation = await this.runTargetedPlaywright(root, specFile, (message, outputStream) => onProgress(message, outputStream, 'validate'), signal);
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
                    `Exit code: ${validation.exitCode ?? 'unavailable'} | Timed out: ${validation.timedOut} | Cancelled: ${Boolean(validation.aborted)} | Duration: ${(validation.durationMs / 1000).toFixed(2)}s`,
                    validation.log,
                    applyErrors.length ? `Other patch cases not applied:\n${applyErrors.join('\n')}` : '',
                    rollbackError,
                    validation.aborted ? 'Validation was cancelled; this spec patch was restored from its backup.' : '',
                ].filter(Boolean).join('\n').slice(-64 * 1024);
            }
            validatedGroups += 1;
            onProgress(validation.passed && !rollbackError
                ? `Validation passed for ${specFile} in ${(validation.durationMs / 1000).toFixed(2)}s; project source kept.`
                : rollbackError
                    ? `Validation failed for ${specFile}; rollback reported an error: ${rollbackError}`
                    : validation.aborted
                        ? `Validation cancelled for ${specFile}; target file(s) restored from .pw-control-center-backups.`
                        : `Validation failed for ${specFile}; target file(s) restored from .pw-control-center-backups.`, validation.passed ? 'stdout' : 'stderr', 'validate');
            if (validation.aborted || signal.aborted)
                throw abortError();
        }
        onStage('patch', 'completed', appliedCandidates
            ? `Backup and patch stage finished: ${appliedCandidates} grounded candidate edit(s), with a backup created before each write.`
            : 'No automation patch was applied; application defects and unsafe candidates remain report-only.');
        onStage('validate', validatedGroups
            ? 'completed'
            : 'skipped', validatedGroups
            ? `Isolated Playwright validation finished for ${validatedGroups} affected spec file(s); failed candidates were rolled back.`
            : 'No safe automation patch required targeted Playwright validation.');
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
    runTargetedPlaywright(projectRoot, specFile, onOutput, signal) {
        const startedAt = Date.now();
        const executable = process.platform === 'win32' ? 'npx.cmd' : 'npx';
        const args = ['playwright', 'test', specFile];
        const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', npm_config_yes: 'true' };
        let log = '';
        let timedOut = false;
        let aborted = signal.aborted;
        let spawnError = '';
        const cap = 64 * 1024;
        return new Promise((resolve) => {
            let settled = false;
            let timer = null;
            let child = null;
            const terminateTree = () => {
                if (!child)
                    return;
                try {
                    if (child.pid)
                        (0, tree_kill_1.default)(child.pid, 'SIGKILL', () => undefined);
                    else
                        child.kill('SIGKILL');
                }
                catch {
                    try {
                        child.kill('SIGKILL');
                    }
                    catch { /* already exited */ }
                }
            };
            const onAbort = () => {
                aborted = true;
                terminateTree();
            };
            const finish = (exitCode) => {
                if (settled)
                    return;
                settled = true;
                if (timer)
                    clearTimeout(timer);
                signal.removeEventListener('abort', onAbort);
                if (spawnError)
                    log = `${log}${log ? '\n' : ''}[PACC] Could not launch npx: ${spawnError}`;
                if (timedOut)
                    log = `${log}${log ? '\n' : ''}[PACC] Targeted Playwright validation timed out after 120 seconds.`;
                if (aborted)
                    log = `${log}${log ? '\n' : ''}[PACC] Targeted Playwright validation was cancelled.`;
                const durationMs = Date.now() - startedAt;
                resolve({ passed: exitCode === 0 && !timedOut && !spawnError && !aborted, durationMs, exitCode, timedOut, aborted, log: log.slice(-cap) });
            };
            const append = (chunk, outputStream) => {
                const text = chunk.toString('utf8');
                if (log.length < cap)
                    log += text.slice(0, cap - log.length);
                for (const line of text.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
                    try {
                        onOutput(line.slice(0, 400), outputStream);
                    }
                    catch { /* UI/SSE telemetry cannot fail validation */ }
                }
            };
            if (aborted) {
                finish(null);
                return;
            }
            try {
                child = (0, child_process_1.spawn)(executable, args, { cwd: projectRoot, env, shell: process.platform === 'win32' });
            }
            catch (error) {
                spawnError = error?.message || String(error);
                finish(null);
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
            timer = setTimeout(() => {
                timedOut = true;
                terminateTree();
            }, 120_000);
            child.stdout?.on('data', (chunk) => append(chunk, 'stdout'));
            child.stderr?.on('data', (chunk) => append(chunk, 'stderr'));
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
    /** Bounded live evidence shared by all specialists; filesystem traversal and reads are async. */
    async projectContext(projectId, root, name, input, targetPaths) {
        const db = (0, db_1.getDb)();
        const parts = [`Project: ${name} (${root})`];
        const anchorTerms = [...selectorWords(input), ...(targetPaths || []).map((target) => path_1.default.basename(target))].slice(0, 24);
        try {
            const tests = db.prepare('SELECT relative_path, full_title, tags, last_status FROM discovered_tests WHERE project_id = ? LIMIT 60').all(projectId);
            parts.push(`Discovered tests (${tests.length}):\n${tests.map((test) => `- ${test.relative_path} :: ${test.full_title}${test.tags && test.tags !== '[]' ? ` ${test.tags}` : ''} [${test.last_status || 'unknown'}]`).join('\n')}`);
        }
        catch { /* a missing discovery cache is not fatal */ }
        try {
            const latest = (0, db_1.getLatestBatchRow)(db, projectId);
            if (latest) {
                parts.push(`Latest execution: ${latest.id} (${latest.start_time}) — status=${latest.status}, passed=${latest.passed}, failed=${latest.failed}, total=${latest.total_tests}.`);
                if (latest.failed > 0) {
                    const failures = (0, db_1.listFailureRowsForBatch)(db, latest.id).slice(0, 12);
                    parts.push(`Latest-batch failure evidence:\n${failures.map((failure) => `- [${failure.category || 'unclassified'}] ${failure.test_title} (${failure.file_path})\n  ${String(failure.error_message || '').split('\n')[0]}\n  ${compactStack(String(failure.stack_trace || '')).split('\n').slice(0, 4).join('\n  ')}`).join('\n')}`);
                }
            }
            else
                parts.push('Latest execution: none yet.');
        }
        catch {
            parts.push('Latest execution evidence: unavailable.');
        }
        try {
            const history = db.prepare(`SELECT id, status, total_tests, passed, failed, flaky, duration_ms, start_time
        FROM execution_batches WHERE project_id = ? ORDER BY start_time DESC LIMIT 6`).all(projectId);
            parts.push(`Recent execution history (SQLite):\n${history.map((batch) => `- ${batch.id} ${batch.status}: ${batch.passed}/${batch.total_tests} passed, ${batch.failed} failed, ${batch.flaky} flaky, ${(Number(batch.duration_ms || 0) / 1000).toFixed(1)}s (${batch.start_time})`).join('\n') || '(none)'}`);
        }
        catch { /* older schemas may not contain all telemetry columns */ }
        try {
            const flaky = db.prepare(`SELECT file_path, test_title, COUNT(*) AS runs,
          SUM(CASE WHEN status = 'failed' OR status = 'timedOut' THEN 1 ELSE 0 END) AS failures,
          SUM(CASE WHEN retry > 0 THEN 1 ELSE 0 END) AS retried,
          ROUND(AVG(duration_ms), 0) AS avg_duration_ms
        FROM test_results WHERE project_id = ? GROUP BY file_path, test_title
        HAVING failures > 0 OR retried > 0 ORDER BY (failures + retried) * 1.0 / COUNT(*) DESC LIMIT 16`).all(projectId);
            parts.push(`Historical flakiness metrics (SQLite):\n${flaky.map((row) => `- ${row.test_title} (${row.file_path}): ${row.failures}/${row.runs} failures, ${row.retried} retries, avg ${row.avg_duration_ms || 0}ms`).join('\n') || '(no failures or retries recorded)'}`);
        }
        catch { /* no telemetry yet */ }
        const inventory = await scanProjectInventory(root, anchorTerms);
        parts.push(`AST/POM inventory: ${inventory.pageObjects.length} page/POM files; ${inventory.specFiles.length} specs; ${inventory.fixtures.length} fixtures.\nPage/POM: ${inventory.pageObjects.slice(0, 45).join(', ') || '(none)'}\nSpecs: ${inventory.specFiles.slice(0, 45).join(', ') || '(none)'}\nFixtures: ${inventory.fixtures.slice(0, 25).join(', ') || '(none)'}\nRoutes observed in goto() calls: ${inventory.routes.slice(0, 40).join(', ') || '(none found)'}\nAST symbols / POM methods:\n${inventory.symbols.slice(0, 80).map((symbol) => `- ${symbol}`).join('\n') || '(none found)'}`);
        try {
            const diff = await execFileAsync('git', ['diff', '--no-ext-diff', '--unified=1', 'HEAD', '--'], {
                cwd: root,
                timeout: 2_500,
                maxBuffer: 256 * 1024,
                windowsHide: true,
            });
            const text = String(diff.stdout || '').trim();
            parts.push(`Recent working-tree git diff (bounded):\n${text ? clipContext(text, 2_500) : '(clean working tree or git unavailable)'}`);
        }
        catch (error) {
            const text = String(error?.stdout || '').trim();
            parts.push(`Recent git diff: ${text ? clipContext(text, 1_500) : 'unavailable (not a git checkout, no HEAD, or git timed out)'}`);
        }
        const wanted = new Set((targetPaths || []).map((value) => value.replace(/\\/g, '/')).filter(Boolean));
        const targetSources = [];
        let remainingSourceChars = 5_000;
        for (const relative of Array.from(wanted).slice(0, 12)) {
            if (remainingSourceChars <= 0)
                break;
            try {
                const absolute = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, relative));
                const code = await readIfExistsAsync(absolute, 512_000, anchorTerms);
                if (!code)
                    continue;
                const excerpt = clipContext(code, Math.min(1_800, remainingSourceChars));
                targetSources.push(`### ${relative}\n\`\`\`ts\n${excerpt}\n\`\`\``);
                remainingSourceChars -= excerpt.length;
            }
            catch { /* target paths outside the repository are excluded */ }
        }
        if (targetSources.length)
            parts.push(`Target file excerpts (max ${MAX_CONTEXT_FILE_LINES} lines per source):\n${targetSources.join('\n')}`);
        // Keep the shared context small enough that the final role prompt + contract remain bounded.
        return clipContext(parts.join('\n\n'), 7_200);
    }
    /* ── deterministic offline implementations (no provider configured) ──── */
    noFailureOutput(role, evidence) {
        const selfCritique = this.offlineSelfCritique(role);
        if (role === 'healer') {
            return {
                batchId: evidence?.batchMetadata?.id || '',
                overallVerdict: 'automation_healed',
                summary: 'Latest execution passed (0 failures to heal)',
                confidence: 1,
                selfCritique,
                cases: [],
                batchMetadata: evidence?.batchMetadata ?? null,
                failedTests: [],
            };
        }
        return {
            groups: [],
            summary: 'Latest execution has no failed or timed-out tests to triage.',
            confidence: 1,
            selfCritique,
        };
    }
    async offlineOutput(role, projectId, root, input, targetPaths, healingEvidence) {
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
                const code = abs ? await readIfExistsAsync(abs, 512_000, selectorWords(input)) : null;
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
            const inventory = await scanProjectInventory(root, selectorWords(input));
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
                selfCritique: this.offlineSelfCritique('healer'),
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
    async filesFromOutput(output, root) {
        const files = Array.isArray(output?.files) ? output.files : [];
        const changes = [];
        for (const file of files.slice(0, 40)) {
            const relativePath = String(file?.path || file?.relativePath || '').replace(/\\/g, '/').replace(/^\.?\//, '');
            const content = typeof file?.content === 'string' ? file.content : '';
            if (!relativePath || !content)
                continue;
            let absolutePath;
            try {
                absolutePath = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, relativePath));
            }
            catch {
                continue;
            }
            let exists = false;
            let original = '';
            try {
                const stat = await fs_1.default.promises.stat(absolutePath);
                exists = stat.isFile();
                if (exists)
                    original = await fs_1.default.promises.readFile(absolutePath, 'utf-8');
            }
            catch {
                exists = false;
            }
            changes.push({
                relativePath,
                action: file?.action === 'create' && !exists ? 'create' : exists ? 'modify' : 'create',
                originalCode: original,
                proposedCode: content,
                explanation: String(file?.explanation || 'Proposed by the agent.'),
                unifiedDiff: (0, changeApplier_1.unifiedDiff)(relativePath, original, content),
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
