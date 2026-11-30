"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.frameworkAuditService = exports.FrameworkAuditService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const db_1 = require("../database/db");
const pathSecurity_1 = require("../utils/pathSecurity");
const SettingsService_1 = require("./SettingsService");
/**
 * Framework & Code Quality Auditor — a full-framework review that runs on import
 * and on demand. Unlike the Test Advisor (which scores individual tests), the audit
 * scores the FRAMEWORK: POM architecture, locator strategy, synchronization hygiene,
 * folder structure & naming, Playwright configuration and TypeScript strictness.
 *
 * Two finding kinds:
 *  - auto-fixable: carries `fileChanges` (create/modify ops with original/proposed
 *    contents and literal before→after edits). Applying backs up every touched file
 *    into <root>/.pw-control-center-backups/<ts>/ + a manifest, writes the change,
 *    flips the finding to 'applied'. Rollback restores/removes via the manifest.
 *  - advisory: architecture/config/process recommendations displayed as structured
 *    cards (current vs recommended, checklist, impact badge). Never auto-applied.
 *
 * Every auto-fixable POM change follows the Page Object Model strictly: locators and
 * atomic actions live in the page object (assertions stay in the spec); the spec only
 * imports and calls the page object.
 */
const SPEC_FILE_RE = /\.(spec|test|e2e)\.[cm]?[jt]sx?$/i;
const SOURCE_FILE_RE = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;
const POM_DIR_CANDIDATES = ['pages', 'page-objects', 'pageobjects', 'pom', 'screens'];
const POM_NAME_RE = /(Page|Screen)s?\.(tsx?|jsx?|mts|cts|mjs|cjs)$/i;
const SKIP_DIRS = new Set([
    'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'coverage',
    'playwright-report', 'test-results', 'blob-report', '.next', '.nuxt', '.turbo',
    '.cache', '.vercel', '.output', '.pw-control-center-backups',
]);
const MAX_SPEC_FILES = 400;
const MAX_SPEC_BYTES = 512 * 1024;
const MAX_DEPTH = 10;
const AI_TIMEOUT_MS = 10_000;
const sha256 = (text) => crypto_1.default.createHash('sha256').update(text).digest('hex');
function walk(root, match, limit) {
    const found = [];
    const visit = (dir, depth) => {
        if (depth > MAX_DEPTH || found.length >= limit)
            return;
        let entries;
        try {
            entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (found.length >= limit)
                return;
            const full = path_1.default.join(dir, entry.name);
            const rel = path_1.default.relative(root, full).replace(/\\/g, '/');
            if (entry.isDirectory()) {
                if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.'))
                    continue;
                visit(full, depth + 1);
            }
            else if (entry.isFile() && match(rel, entry.name, false)) {
                try {
                    if (fs_1.default.statSync(full).size <= MAX_SPEC_BYTES)
                        found.push(full);
                }
                catch {
                    /* unreadable — skip */
                }
            }
        }
    };
    visit(root, 0);
    return found.sort();
}
const walkSpecFiles = (root) => walk(root, (rel, name) => SPEC_FILE_RE.test(name), MAX_SPEC_FILES);
const walkPageObjectFiles = (root) => walk(root, (rel, name) => {
    if (!SOURCE_FILE_RE.test(name) || SPEC_FILE_RE.test(name))
        return false;
    if (POM_NAME_RE.test(name))
        return true;
    const segments = rel.split('/');
    return segments.slice(0, -1).some((seg) => POM_DIR_CANDIDATES.includes(seg.toLowerCase()));
}, 200);
const camelize = (input) => {
    const words = input.replace(/['"`]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
    if (words.length === 0)
        return '';
    return words
        .map((w, i) => {
        const lower = w.toLowerCase();
        return i === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
        .join('');
};
const pascalize = (input) => {
    const c = camelize(input);
    return c ? c.charAt(0).toUpperCase() + c.slice(1) : '';
};
/** Index of the ')' matching the '(' at openIndex, honoring strings. -1 when unbalanced. */
function matchParen(text, openIndex) {
    let depth = 0;
    let inStr = null;
    for (let i = openIndex; i < text.length; i++) {
        const ch = text[i];
        if (inStr) {
            if (ch === '\\') {
                i += 1;
                continue;
            }
            if (ch === inStr)
                inStr = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            inStr = ch;
            continue;
        }
        if (ch === '(')
            depth += 1;
        else if (ch === ')') {
            depth -= 1;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
const GETTER_RE = /\bpage\.(getByRole|getByTestId|getByLabel|getByPlaceholder|getByText|getByAltText|getByTitle|locator|xpath)\s*\(/g;
const firstStringArg = (inner) => /['"`]([^'"`]{0,120})['"`]/.exec(inner)?.[1] ?? '';
const namePropArg = (inner) => /name:\s*['"`]([^'"`]{0,120})['"`]/.exec(inner)?.[1] ?? null;
/** Derive a stable member name from the locator expression at the audit site. */
function memberNameFromGetter(getter, inner, fallbackIndex) {
    if (getter === 'getByRole') {
        const role = pascalize(firstStringArg(inner) || 'element');
        const name = namePropArg(inner);
        if (name)
            return camelize(name) + role;
        return camelize(role) + 'Locator';
    }
    if (getter === 'locator' || getter === 'xpath') {
        const testid = /data-testid=["']([^"']{0,120})["']/.exec(inner)?.[1];
        if (testid)
            return camelize(testid) || `rawLocator${fallbackIndex}`;
        return `rawLocator${fallbackIndex}`;
    }
    const first = firstStringArg(inner);
    return camelize(first) || `${getter.replace(/^getBy/, '').toLowerCase()}Locator${fallbackIndex}`;
}
const RAW_ACTION_RE = /^[a-zA-Z_]\w*\s*(\(([^)]*)\))?\s*;?\s*$/;
/** Extract raw `page.<getter>(…)` usages from a spec, line by line. */
function extractRawUsages(content, className, outMemberNames) {
    const usages = [];
    const lines = content.split('\n');
    let fallback = 0;
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex];
        GETTER_RE.lastIndex = 0;
        let match;
        while ((match = GETTER_RE.exec(line)) !== null) {
            const getterStart = match.index;
            const parenOpen = getterStart + match[0].length - 1;
            const parenClose = matchParen(line, parenOpen);
            if (parenClose === -1)
                continue; // multi-line locator — counted via different rule, skip mechanical fix
            const locExpr = line.slice(getterStart, parenClose + 1);
            const inner = locExpr.slice(locExpr.indexOf('(') + 1, -1);
            fallback += 1;
            let memberName = memberNameFromGetter(match[1], inner, fallback);
            const baseName = memberName;
            let n = 2;
            while (outMemberNames.has(memberName))
                memberName = `${baseName}${n++}`;
            outMemberNames.add(memberName);
            const after = line.slice(parenClose + 1);
            const before = line.slice(0, getterStart);
            const indent = /^\s*/.exec(line)?.[0] ?? '';
            // assertion: await expect(<locExpr>).toXxx(...)
            if (/^\s*await\s+expect\s*\(\s*$/.test(before) || /^\s*await\s+expect\s*\($/.test(before)) {
                usages.push({ kind: 'assertion', lineIndex, indent, line, locExpr, locatorTail: locExpr.slice('page.'.length), memberName });
                continue;
            }
            // action: await <locExpr>.<action>(<args>);
            const actionMatch = /^\.\s*(click|dblclick|fill|type|press|check|uncheck|tap|selectOption|hover|selectText)\s*\(/.exec(after);
            if (/^\s*await\s+$/.test(before) && actionMatch) {
                const actionParenOpen = getterStart + match[0].length - 1;
                void actionParenOpen;
                const actionOpenInAfter = actionMatch[0].length - 1;
                const absActionOpen = parenClose + 1 + actionOpenInAfter;
                const absActionClose = matchParen(line, absActionOpen);
                if (absActionClose === -1)
                    continue;
                const actionArgs = line.slice(absActionOpen + 1, absActionClose).trim();
                usages.push({
                    kind: 'action',
                    lineIndex,
                    indent,
                    line,
                    locExpr,
                    locatorTail: locExpr.slice('page.'.length),
                    memberName,
                    action: actionMatch[1],
                    actionArgs,
                });
                continue;
            }
            usages.push({ kind: 'standalone', lineIndex, indent, line, locExpr, locatorTail: locExpr.slice('page.'.length), memberName });
        }
    }
    return usages;
}
/** Simulate literal before→after edits; returns the result or null when an anchor is missing. */
function applyEdits(content, edits) {
    let out = content;
    for (const edit of edits) {
        if (!edit.before)
            return null;
        if (!out.includes(edit.before))
            return null;
        out = out.split(edit.before).join(edit.after);
    }
    return out;
}
/** CheckoutPage -> checkoutPage (class names carry intentional inner caps). */
const decapitalize = (className) => className.charAt(0).toLowerCase() + className.slice(1);
const methodNameFor = (action, member) => action + member.charAt(0).toUpperCase() + member.slice(1);
/** Signature of the action method's single pass-through parameter, when it takes a value. */
function paramForAction(action) {
    switch (action) {
        case 'fill':
        case 'type':
            return { param: 'value', type: 'string' };
        case 'press':
            return { param: 'key', type: 'string' };
        case 'selectOption':
            return { param: 'value', type: 'string' };
        default:
            return null;
    }
}
const cssChainRe = /[>+~]\s*(?::|\.|\[)|\w+\s*>\s*\w+|:nth-(child|of-type|last-child)\(\s*\d+/;
const classOnlyRe = /^\.[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/;
const xpathRe = /^(\/\/|xpath=)/i;
/**
 * Rewrite a locator tail to a user-facing selector when it is obviously brittle.
 * Placeholders ('…') are deliberate — the reviewer confirms the accessible name.
 */
function upgradeLocatorTail(tail) {
    // Outer call parens only — the inner argument may itself contain parens.
    const getterInner = tail.slice(tail.indexOf('(') + 1, tail.length - 1);
    if (xpathRe.test(getterInner.trim().replace(/^['"`]|['"`]$/g, ''))) {
        return { tail: `getByRole('…') /* was xpath: ${getterInner.slice(0, 60)} */`, upgraded: true };
    }
    if (classOnlyRe.test(getterInner.trim().replace(/^['"`]|['"`]$/g, '')) || cssChainRe.test(getterInner)) {
        return { tail: `getByRole('…') /* was css: ${getterInner.slice(0, 60)} */`, upgraded: true };
    }
    return { tail, upgraded: false };
}
function specStemToClass(relSpec) {
    const base = relSpec.split('/').pop();
    const stem = base.replace(/\.(spec|test|e2e)\.[cm]?[jt]sx?$/i, '').replace(/\.[cm]?[jt]sx?$/i, '');
    const cls = pascalize(camelize(stem));
    return `${cls || 'Generated'}Page`;
}
function buildPomSource(className, members, methods) {
    const decls = members.map((m) => `  readonly ${m.member}: Locator;`).join('\n');
    const assigns = members.map((m) => `    this.${m.member} = this.page.${m.tail};`).join('\n');
    const methodBlock = methods.join('\n\n');
    return `import { Page, Locator } from '@playwright/test';

/**
 * ${className} — Page Object auto-generated by Framework Auditor.
 * Locators + atomic actions only; assertions stay in the spec. Safe to extend.
 */
export class ${className} {
  readonly page: Page;
${decls}

  constructor(page: Page) {
    this.page = page;
${assigns}
  }

${methodBlock}
}
`;
}
function buildMethod(action, member, tail) {
    const param = paramForAction(action);
    const method = methodNameFor(action, member);
    const signature = param ? `${param.param}: ${param.type}` : '';
    const callArgs = param ? param.param : '';
    return `  async ${method}(${signature}): Promise<void> {
    await this.${member}.${action}(${callArgs});
  }`;
}
function importPathFromSpec(relSpec, pomRel) {
    const fromDir = path_1.default.posix.dirname(relSpec);
    let rel = path_1.default.posix.relative(fromDir, pomRel.replace(/\.tsx?$/, ''));
    if (!rel.startsWith('.'))
        rel = './' + rel;
    return rel;
}
/** Apply the same edit semantics used at apply time; used to self-check generation. */
function simulateEdits(content, edits) {
    return applyEdits(content, edits);
}
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Group a spec's usages by line so multi-usage lines are rewritten atomically. */
function rewriteSpecContent(content, relSpec, pomRel, className, varName, usages) {
    const lines = content.split('\n');
    const edits = [];
    const byLine = new Map();
    for (const usage of usages) {
        if (usage.kind === 'standalone')
            continue;
        const list = byLine.get(usage.lineIndex) ?? [];
        list.push(usage);
        byLine.set(usage.lineIndex, list);
    }
    for (const [lineIndex, lineUsages] of byLine) {
        let working = lines[lineIndex];
        const sorted = [...lineUsages].sort((a, b) => working.indexOf(b.locExpr) - working.indexOf(a.locExpr));
        let local = working;
        for (const usage of sorted) {
            const start = local.indexOf(usage.locExpr);
            if (start === -1)
                return null;
            if (usage.kind === 'assertion') {
                local = local.slice(0, start) + `${varName}.${usage.memberName}` + local.slice(start + usage.locExpr.length);
            }
            else {
                const before = local.slice(0, start);
                if (!/^\s*await\s+$/.test(before))
                    return null;
                const afterArgs = usage.actionArgs ?? '';
                local = `${usage.indent}await ${varName}.${methodNameFor(usage.action, usage.memberName)}(${afterArgs});`;
            }
        }
        if (local !== working)
            edits.push({ before: working, after: local });
        working = local;
    }
    // Import + instantiation block, anchored to a UNIQUE import line.
    const importPath = importPathFromSpec(relSpec, pomRel);
    const needImport = !new RegExp(`from\\s*['"]${escapeRegExp(importPath)}['"]`).test(content);
    const needSetup = !content.includes(`new ${className}(`);
    if (needSetup && !/import[^;]*\btest\b[^;]*from\s*['"]/m.test(content))
        return null; // cannot wire beforeEach
    let insertBlock = '';
    if (needImport)
        insertBlock += `\nimport { ${className} } from '${importPath}';`;
    if (needSetup) {
        insertBlock += `\n\nlet ${varName}: ${className};\n\ntest.beforeEach(async ({ page }) => {\n  ${varName} = new ${className}(page);\n});`;
    }
    if (insertBlock) {
        const importLines = lines
            .map((line, index) => ({ line, index }))
            .filter(({ line }) => /^import\s/.test(line));
        let anchor;
        for (let i = importLines.length - 1; i >= 0; i -= 1) {
            const candidate = importLines[i].line;
            const occurrences = content.split(candidate).length - 1;
            if (occurrences === 1) {
                anchor = importLines[i];
                break;
            }
        }
        if (!anchor)
            return null;
        edits.push({ before: anchor.line, after: anchor.line + insertBlock });
    }
    if (edits.length === 0)
        return { proposed: content, edits: [], applied: 0 };
    const proposed = simulateEdits(content, edits);
    if (proposed == null)
        return null;
    return { proposed, edits, applied: edits.length };
}
/* ── Audit report assembly ────────────────────────────────────────────────── */
const nowIso = () => new Date().toISOString();
const newId = () => crypto_1.default.randomUUID();
const SEVERITY_DEDUCTION = { critical: 20, high: 10, medium: 5, low: 2 };
const ALL_CATEGORIES = ['pom', 'locators', 'sync', 'structure', 'config', 'typescript'];
const emptyCategoryScores = () => ALL_CATEGORIES.reduce((acc, c) => ({ ...acc, [c]: 100 }), {});
function applyDeductions(findings) {
    const categoryScores = emptyCategoryScores();
    let total = 0;
    for (const finding of findings) {
        const deduction = SEVERITY_DEDUCTION[finding.severity];
        total += deduction;
        categoryScores[finding.category] = Math.max(0, categoryScores[finding.category] - deduction);
    }
    return { healthScore: Math.max(0, 100 - total), categoryScores };
}
class FrameworkAuditService {
    settingsService = new SettingsService_1.SettingsService();
    /** Full audit — clears stale findings by replacing the persisted row wholesale. */
    async auditProject(projectId) {
        const db = (0, db_1.getDb)();
        const project = db.prepare('SELECT root_path FROM projects WHERE id = ?').get(projectId);
        if (!project?.root_path)
            throw new Error('Imported project not found — re-import it first.');
        const root = path_1.default.resolve(project.root_path);
        if (!fs_1.default.existsSync(root))
            throw new Error(`Project root does not exist on disk anymore: ${root}`);
        const findings = [];
        const specs = walkSpecFiles(root).map((filePath) => ({
            filePath,
            rel: path_1.default.relative(root, filePath).replace(/\\/g, '/'),
            content: fs_1.default.readFileSync(filePath, 'utf-8'),
        }));
        findings.push(...this.analyzePomArchitecture(root, specs));
        findings.push(...this.analyzeLocatorQuality(root, specs));
        findings.push(...this.analyzeSync(root, specs));
        findings.push(...this.analyzeStructure(root, specs));
        findings.push(...this.analyzeConfig(root, projectId));
        findings.push(...this.analyzeTypescript(root, specs));
        // Deterministic first, then (optionally) LLM-enriched POM diffs — always with
        // deterministic fallback inside the enrichment helper.
        await this.maybeEnrichWithLlm(findings);
        const { healthScore, categoryScores } = applyDeductions(findings);
        const severities = { critical: 0, high: 0, medium: 0, low: 0 };
        for (const f of findings)
            severities[f.severity] += 1;
        const autoFixable = findings.filter((f) => f.isAutoFixable).length;
        const report = {
            projectId,
            generatedAt: nowIso(),
            healthScore,
            categoryScores,
            summary: {
                total: findings.length,
                critical: severities.critical,
                high: severities.high,
                medium: severities.medium,
                low: severities.low,
                autoFixable,
                applied: findings.filter((f) => f.status === 'applied').length,
                open: findings.filter((f) => f.status === 'open').length,
            },
            findings,
        };
        this.persistReport(report);
        return report;
    }
    getAudit(projectId) {
        const db = (0, db_1.getDb)();
        const row = db.prepare('SELECT * FROM framework_audits WHERE project_id = ?').get(projectId);
        if (!row)
            return null;
        try {
            return {
                projectId,
                generatedAt: row.generated_at,
                healthScore: row.health_score,
                categoryScores: JSON.parse(row.category_scores),
                summary: JSON.parse(row.summary),
                findings: JSON.parse(row.findings),
            };
        }
        catch {
            return null;
        }
    }
    persistReport(report) {
        const db = (0, db_1.getDb)();
        db.prepare(`INSERT INTO framework_audits (project_id, generated_at, health_score, category_scores, summary, findings)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         generated_at = excluded.generated_at,
         health_score = excluded.health_score,
         category_scores = excluded.category_scores,
         summary = excluded.summary,
         findings = excluded.findings`).run(report.projectId, report.generatedAt, report.healthScore, JSON.stringify(report.categoryScores), JSON.stringify(report.summary), JSON.stringify(report.findings));
    }
    /* ── A. POM architecture ─────────────────────────────────────────────── */
    analyzePomArchitecture(root, specs) {
        const findings = [];
        const pomDir = this.detectPomDir(root);
        const pieces = [];
        let standaloneTotal = 0;
        for (const spec of specs) {
            const className = specStemToClass(spec.rel);
            const varName = decapitalize(className);
            const pomRel = `${pomDir}/${className}.ts`;
            const usages = extractRawUsages(spec.content, className, new Set());
            standaloneTotal += usages.filter((u) => u.kind === 'standalone').length;
            if (usages.length === 0)
                continue;
            pieces.push({ relSpec: spec.rel, content: spec.content, usages, className, varName, pomRel });
        }
        const groups = new Map();
        for (const piece of pieces) {
            const list = groups.get(piece.pomRel) ?? [];
            list.push(piece);
            groups.set(piece.pomRel, list);
        }
        for (const [pomRel, group] of groups) {
            const className = group[0].className;
            const varName = group[0].varName;
            const totalUsages = group.reduce((n, p) => n + p.usages.length, 0);
            const actionableUsages = group.reduce((n, p) => n + p.usages.filter((u) => u.kind !== 'standalone').length, 0);
            const example = group[0].usages.find((u) => u.kind !== 'standalone')?.line.trim() ?? group[0].usages[0].line.trim();
            // Standalone-only files (locators assigned to variables before use): never
            // generate an empty page object — advise the manual refactor instead.
            if (actionableUsages === 0) {
                const owner = group[0];
                findings.push({
                    id: newId(),
                    ruleId: 'pom-raw-locator-in-spec',
                    category: 'pom',
                    severity: 'medium',
                    title: `Locators assigned in variables of ${owner.relSpec} — no mechanical move possible`,
                    detail: `${totalUsages} raw page.* locator(s) assigned to variables (e.g. \`${example.slice(0, 120)}\`). The engine does not move variable declarations — rewire by hand.`,
                    impactSummary: 'Moving locators behind the page object centralizes selector maintenance even for variable-style specs.',
                    file: owner.relSpec,
                    isAutoFixable: false,
                    status: 'open',
                    fileChanges: [],
                    currentState: `Standalone locator assignments inline in the spec (e.g. \`${example.slice(0, 120)}\`)`,
                    recommendedPractice: `Expose the locator${totalUsages > 1 ? 's' : ''} as readonly properties on ${className} (or a Component Object) and reference them from the spec.`,
                    actionChecklist: [
                        `In ${pomRel}: add readonly members with the same locator tails (this.<name> = this.page.<tail> in the constructor)`,
                        'In the spec, replace each locator(...) assignment with the page-object member',
                        'Keep assertions in the spec; re-run the audit to clear this finding',
                    ],
                    impactBadge: { stability: '+25%', maintenance: '-40%', speed: '+0s' },
                });
                continue;
            }
            // Union members/methods across every spec targeting this POM file.
            const members = [];
            const memberSet = new Set();
            const methods = [];
            const methodSet = new Set();
            let upgraded = 0;
            for (const piece of group) {
                for (const usage of piece.usages) {
                    if (usage.kind === 'standalone')
                        continue;
                    if (!memberSet.has(usage.memberName)) {
                        memberSet.add(usage.memberName);
                        const up = upgradeLocatorTail(usage.locatorTail);
                        if (up.upgraded)
                            upgraded += 1;
                        members.push({ member: usage.memberName, tail: up.tail });
                    }
                    if (usage.kind === 'action') {
                        const method = methodNameFor(usage.action, usage.memberName);
                        if (!methodSet.has(method)) {
                            methodSet.add(method);
                            methods.push(buildMethod(usage.action, usage.memberName, usage.locatorTail));
                        }
                    }
                }
            }
            const pomPath = path_1.default.join(root, pomRel);
            const specChanges = [];
            let refactorOk = true;
            let failReason = '';
            // Spec rewrites first — an unrewritable spec fails the whole fix (all-or-nothing).
            for (const piece of group) {
                const rewritten = rewriteSpecContent(piece.content, piece.relSpec, pomRel, className, varName, piece.usages);
                if (!rewritten) {
                    refactorOk = false;
                    failReason = `Could not rewrite ${piece.relSpec} deterministically (complex statement layout)`;
                    break;
                }
                specChanges.push({
                    targetRelativePath: piece.relSpec,
                    action: 'modify',
                    originalCode: piece.content,
                    proposedCode: rewritten.proposed,
                    diffExplanation: `Spec now drives ${className}: ${group.length === 1 ? 'locators and atomic actions moved into' : 'locators and atomic actions shared via'} ${pomRel}; assertions stay here.`,
                    edits: rewritten.edits.length > 0 ? rewritten.edits : undefined,
                });
            }
            // POM change
            let pomChange = null;
            if (refactorOk) {
                if (!fs_1.default.existsSync(pomPath)) {
                    pomChange = {
                        targetRelativePath: pomRel,
                        action: 'create',
                        originalCode: '',
                        proposedCode: buildPomSource(className, members, methods),
                        diffExplanation: `New page object ${pomRel}: ${members.length} locator(s), ${methods.length} atomic action(s). NO assertions inside the page object.`,
                    };
                }
                else {
                    const current = fs_1.default.readFileSync(pomPath, 'utf-8');
                    const built = this.buildPomModify(current, className, pomRel, members, methods);
                    if (!built) {
                        refactorOk = false;
                        failReason = `${pomRel} exists but its shape is not safely editable (missing readonly page handle or anchors)`;
                    }
                    else {
                        pomChange = built;
                    }
                }
            }
            const standaloneNote = standaloneTotal > 0
                ? ` ${standaloneTotal} standalone locator(s) elsewhere remain as-is (assigned to variables) — refactor manually into the page object if they are shared.`
                : '';
            const upgradeNote = upgraded > 0
                ? ` ${upgraded} brittle selector(s) inside the relocated locators were upgraded to user-facing placeholders — fill in the accessible name/role.`
                : '';
            if (refactorOk && pomChange) {
                findings.push({
                    id: newId(),
                    ruleId: 'pom-raw-locator-in-spec',
                    category: 'pom',
                    severity: 'high',
                    title: `Raw page.* locators in ${group.length > 1 ? `${group.length} specs` : group[0].relSpec} — POM not followed`,
                    detail: `${totalUsages} raw locator interaction(s) written directly in spec code (e.g. \`${example.slice(0, 140)}\`).${standaloneNote}${upgradeNote}`,
                    impactSummary: `Centralizes selectors in ${pomRel} — one locator change touches a single file instead of every spec; page objects become reusable across tests; backup + rollback recorded per apply.`,
                    file: group[0].relSpec,
                    isAutoFixable: true,
                    status: 'open',
                    fileChanges: [pomChange, ...specChanges],
                    recommendation: 'Keep specs as business steps: navigation and locators live in the page object; assertions stay in the spec (web-first).',
                });
            }
            else {
                findings.push({
                    id: newId(),
                    ruleId: 'pom-raw-locator-in-spec',
                    category: 'pom',
                    severity: 'high',
                    title: `Raw page.* locators in ${group[0].relSpec} — POM not followed`,
                    detail: `${totalUsages} raw locator interaction(s) in spec code; automatic refactor declined: ${failReason}.`,
                    impactSummary: 'Moving these into a page object centralizes selectors and removes duplication across specs.',
                    file: group[0].relSpec,
                    isAutoFixable: false,
                    status: 'open',
                    fileChanges: [],
                    currentState: `Raw page.* calls inline in spec code (e.g. \`${example.slice(0, 140)}\`)`,
                    recommendedPractice: `A ${className}.ts page object owning locators + atomic actions; spec imports it and keeps assertions.`,
                    actionChecklist: [
                        `Create ${pomRel} with readonly locators initialized in constructor(page: Page) — no expect() inside`,
                        'Move each locator interaction into an atomic method (clickSubmit(), fillEmail(value))',
                        `Replace the inline calls in ${group[0].relSpec} with ${varName}.<method>()`,
                        'Keep expect(...) assertions in the spec; re-run the audit to clear this finding',
                    ],
                    impactBadge: { stability: '+40%', maintenance: '-50%', speed: '+0s' },
                    recommendation: 'Follow the checklist; the deterministic engine could not prove a safe rewrite for this file.',
                });
            }
        }
        findings.push(...this.analyzeExpectInPom(root));
        findings.push(...this.analyzeOversizedPoms(root));
        findings.push(...this.analyzeBeforeEachPattern(specs));
        findings.push(...this.analyzeMissingBasePage(root));
        return findings;
    }
    detectPomDir(root) {
        for (const candidate of POM_DIR_CANDIDATES) {
            const dir = path_1.default.join(root, candidate);
            try {
                if (fs_1.default.existsSync(dir) && fs_1.default.readdirSync(dir).some((f) => SOURCE_FILE_RE.test(f)))
                    return candidate;
            }
            catch {
                /* keep scanning */
            }
        }
        return 'pages';
    }
    /** Merge new members/methods into an existing page object, verified by simulation. */
    buildPomModify(current, className, pomRel, members, methods) {
        if (!/readonly\s+page\s*:\s*Page/.test(current))
            return null;
        const existingMembers = [...current.matchAll(/readonly\s+(\w+)\s*:\s*Locator/g)].map((m) => m[1]);
        const existingMethods = [...current.matchAll(/async\s+(\w+)\s*\(/g)].map((m) => m[1]);
        const newMembers = members.filter((m) => !existingMembers.includes(m.member));
        const methodNameOf = (block) => /async\s+(\w+)\s*\(/.exec(block)?.[1] ?? '';
        const newMethods = methods.filter((m) => !existingMethods.includes(methodNameOf(m)));
        if (newMembers.length === 0 && newMethods.length === 0) {
            // Everything already present — POM is fine; nothing to change.
            return {
                targetRelativePath: pomRel,
                action: 'modify',
                originalCode: current,
                proposedCode: current,
                diffExplanation: `${pomRel} already exposes every required locator and method — untouched.`,
                edits: [],
            };
        }
        const lines = current.split('\n');
        const lastMatchLine = (re) => {
            for (let i = lines.length - 1; i >= 0; i -= 1)
                if (re.test(lines[i]))
                    return lines[i];
            return null;
        };
        const unique = (line) => current.split(line).length - 1 === 1;
        // Anchor 1 — member declarations: last readonly Locator line, else the readonly page line.
        const memberAnchor = lastMatchLine(/^\s*readonly\s+\w+\s*:\s*Locator;\s*$/) ?? lastMatchLine(/^\s*readonly\s+page\s*:\s*Page;?\s*$/);
        if (!memberAnchor || !unique(memberAnchor))
            return null;
        // Anchor 2 — constructor: last assignment or `this.page = page;`, else the constructor line.
        const ctorAnchor = lastMatchLine(/^\s*this\.\w+\s*=\s*this\.page\./) ??
            lastMatchLine(/^\s*this\.page\s*=\s*page;?\s*$/) ??
            lastMatchLine(/^\s*constructor\s*\(/);
        if (!ctorAnchor || !unique(ctorAnchor))
            return null;
        // Anchor 3 — class closing brace at column 0.
        const closingMatches = current.match(/^}[ \t]*$/gm) ?? [];
        if (closingMatches.length !== 1)
            return null;
        const closingBrace = closingMatches[0];
        const decls = newMembers.map((m) => `  readonly ${m.member}: Locator;`).join('\n');
        const assigns = newMembers.map((m) => `    this.${m.member} = this.page.${m.tail};`).join('\n');
        const methodBlock = newMethods.join('\n\n');
        const edits = [];
        if (decls)
            edits.push({ before: memberAnchor, after: `${memberAnchor}\n${decls}` });
        if (assigns)
            edits.push({ before: ctorAnchor, after: `${ctorAnchor}\n${assigns}` });
        if (methodBlock)
            edits.push({ before: closingBrace, after: `${methodBlock}\n\n${closingBrace}` });
        // Build proposed full content deterministically...
        const proposed = simulateEdits(current, edits);
        if (proposed == null)
            return null;
        return {
            targetRelativePath: pomRel,
            action: 'modify',
            originalCode: current,
            proposedCode: proposed,
            diffExplanation: `Extends existing ${className}: +${newMembers.length} locator(s), +${newMethods.length} atomic method(s); existing members reused.`,
            edits,
        };
    }
    /** expect(...) inside page object classes — belongs in specs. */
    analyzeExpectInPom(root) {
        const findings = [];
        for (const pomPath of walkPageObjectFiles(root)) {
            let content = '';
            try {
                content = fs_1.default.readFileSync(pomPath, 'utf-8');
            }
            catch {
                continue;
            }
            const rel = path_1.default.relative(root, pomPath).replace(/\\/g, '/');
            const hits = (content.match(/\bexpect\s*\(/g) || []).length;
            if (hits === 0)
                continue;
            const line = content.split('\n').findIndex((l) => /\bexpect\s*\(/.test(l)) + 1;
            findings.push({
                id: newId(),
                ruleId: 'pom-expect-in-page',
                category: 'pom',
                severity: 'medium',
                title: `${hits} expect() assertion${hits > 1 ? 's' : ''} inside ${path_1.default.basename(pomPath)}`,
                detail: 'Page objects must expose locators and atomic actions — assertions inside POMs couple the flow to one test and break reuse.',
                impactSummary: `Moving assertions into specs lets ${path_1.default.basename(pomPath)} serve every spec that shares it — one assertion per call site, failures localize to the spec.`,
                file: rel,
                line,
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                recommendation: 'Move each expect(...) to the calling spec (web-first assertions); keep POMs assertion-free.',
                currentState: `expect() called inside a page object (${rel})`,
                recommendedPractice: 'POMs expose readonly locators + atomic methods; specs own expect() assertions.',
                actionChecklist: [
                    'Find each expect() in the page object and cut it',
                    'In the spec, await expect(pageObject.member).toX(...) after the action',
                    'Re-run the audit — this finding should clear',
                ],
                impactBadge: { stability: '+20%', maintenance: '-30%', speed: '+0s' },
            });
        }
        return findings;
    }
    /** Page objects past the reviewable size — split into component objects. */
    analyzeOversizedPoms(root) {
        const findings = [];
        for (const pomPath of walkPageObjectFiles(root)) {
            let content = '';
            try {
                content = fs_1.default.readFileSync(pomPath, 'utf-8');
            }
            catch {
                continue;
            }
            const rel = path_1.default.relative(root, pomPath).replace(/\\/g, '/');
            const lines = content.split('\n').length;
            const methods = (content.match(/async\s+\w+\s*\(/g) || []).length;
            if (lines <= 300 && methods <= 20)
                continue;
            findings.push({
                id: newId(),
                ruleId: 'pom-oversized',
                category: 'pom',
                severity: 'medium',
                title: `${path_1.default.basename(pomPath)} is oversized (${lines} lines, ${methods} methods)`,
                detail: 'Oversized page objects are hard to review and duplicate across tests — split by UI region into component objects.',
                impactSummary: 'Component objects (pages/checkout/CartStep.ts, PaymentStep.ts) localize change and cut review time per PR roughly in half for this screen.',
                file: rel,
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: `${rel}: ${lines} lines, ${methods} methods`,
                recommendedPractice: 'One page object per screen; component objects per region (header, cart, payment steps).',
                actionChecklist: [
                    'Group methods by UI region (header / body / footer or journey step)',
                    'Extract each group into pages/<screen>/<Component>.ts with the same interface (locators + atomic actions)',
                    'Compose them in the screen page object or inject via fixtures',
                    'Re-run the audit to clear this finding',
                ],
                impactBadge: { stability: '+10%', maintenance: '-40%', speed: '+0s' },
            });
        }
        return findings;
    }
    /** Repeated `new SomePage(page)` in beforeEach across specs → custom fixtures. */
    analyzeBeforeEachPattern(specs) {
        const offenders = [];
        for (const spec of specs) {
            if (/new\s+\w+(Page|Screen)\s*\(\s*page\s*\)/.test(spec.content) && /beforeEach/.test(spec.content)) {
                offenders.push(spec.rel);
            }
        }
        if (offenders.length < 3)
            return [];
        return [
            {
                id: newId(),
                ruleId: 'pom-beforeeach-new-pattern',
                category: 'pom',
                severity: 'low',
                title: `${offenders.length} specs instantiate page objects in beforeEach`,
                detail: `Repeated \`new XxxPage(page)\` wiring (${offenders.slice(0, 4).join(', ')}${offenders.length > 4 ? ', …' : ''}) — the same boilerplate copied per file.`,
                impactSummary: 'Custom fixtures (test.extend) build each page object once per worker and inject it — deleting N lines of boilerplate per spec and making page objects swappable for mocks in one place.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: `beforeEach(async ({ page }) => { xPage = new XxxPage(page); … }) repeated in ${offenders.length} specs`,
                recommendedPractice: 'fixtures/test.ts: export const test = base.extend<{ checkoutPage: CheckoutPage }>({ checkoutPage: async ({ page }, use) => use(new CheckoutPage(page)) })',
                actionChecklist: [
                    'Create fixtures/test.ts exporting an extended test with typed page-object fixtures',
                    "Replace `import { test } from '@playwright/test'` with the fixture module in affected specs",
                    'Delete the per-spec let/beforeEach boilerplate; destructure fixtures in the test signature',
                    'Keep storageState-based auth reuse working by depending fixtures on page',
                ],
                impactBadge: { stability: '+15%', maintenance: '-45%', speed: '+0s' },
            },
        ];
    }
    /** POM detected but no shared BasePage — duplicated nav/wait/teardown logic. */
    analyzeMissingBasePage(root) {
        const pomFiles = walkPageObjectFiles(root);
        const concrete = pomFiles.filter((p) => !/Base(Page|Screen)\.(tsx?|jsx?|mts|cts|mjs|cjs)$/i.test(p));
        if (concrete.length < 2)
            return [];
        const hasBase = pomFiles.some((p) => /Base(Page|Screen)\.(tsx?|jsx?|mts|cts|mjs|cjs)$/i.test(p));
        if (hasBase)
            return [];
        let sharesNav = false;
        for (const pomPath of concrete) {
            try {
                const head = fs_1.default.readFileSync(pomPath, 'utf-8').slice(0, 8192);
                if (/page\.goto\s*\(/.test(head)) {
                    sharesNav = true;
                    break;
                }
            }
            catch {
                /* skip */
            }
        }
        if (!sharesNav)
            return [];
        return [
            {
                id: newId(),
                ruleId: 'pom-missing-base-page',
                category: 'pom',
                severity: 'low',
                title: 'No shared BasePage abstraction',
                detail: `${concrete.length} page objects, each wiring page.goto/wait boilerplate itself — a BasePage would hold navigation, default waits and common teardown once.`,
                impactSummary: 'A BasePage removes duplicated boilerplate (est. 5–15 lines per page object) and gives one place to enforce navigation contracts.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: 'Each page object constructor/methods touch page.goto and common waits directly',
                recommendedPractice: 'abstract class BasePage { constructor(protected page: Page) {} async goto(path: string) { await this.page.goto(path); … } } extended by every page object',
                actionChecklist: [
                    'Create pages/BasePage.ts (or your POM root) with page handle, goto(path) and shared web-first wait helpers',
                    'Extend every page object; move goto/wait boilerplate down',
                    'Keep assertions out of BasePage',
                ],
                impactBadge: { stability: '+10%', maintenance: '-25%', speed: '+0s' },
            },
        ];
    }
    /* ── B. Locator strategy & stability ─────────────────────────────────── */
    analyzeLocatorQuality(root, specs) {
        const findings = [];
        const add = (finding) => findings.push(finding);
        for (const spec of specs) {
            const content = spec.content;
            const lines = content.split('\n');
            // Lines the POM refactor relocates (it upgrades brittle tails itself).
            const claimedLines = new Set(extractRawUsages(content, specStemToClass(spec.rel), new Set())
                .filter((u) => u.kind !== 'standalone')
                .map((u) => u.lineIndex));
            const xpathExprs = [];
            const cssExprs = [];
            for (let i = 0; i < lines.length; i += 1) {
                if (claimedLines.has(i))
                    continue;
                const line = lines[i];
                GETTER_RE.lastIndex = 0;
                let m;
                while ((m = GETTER_RE.exec(line)) !== null) {
                    const open = m.index + m[0].length - 1;
                    const close = matchParen(line, open);
                    if (close === -1)
                        continue;
                    const expr = line.slice(m.index, close + 1);
                    const inner = expr.slice(expr.indexOf('(') + 1, -1).trim().replace(/^['"`]|['"`]$/g, '');
                    if (xpathRe.test(inner))
                        xpathExprs.push(expr);
                    else if (cssChainRe.test(inner) || classOnlyRe.test(inner))
                        cssExprs.push(expr);
                }
            }
            if (xpathExprs.length > 0) {
                const unique = Array.from(new Set(xpathExprs));
                add({
                    id: newId(),
                    ruleId: 'locator-xpath',
                    category: 'locators',
                    severity: 'high',
                    title: `${xpathExprs.length} XPath locator${xpathExprs.length > 1 ? 's' : ''} in ${path_1.default.basename(spec.rel)}`,
                    detail: 'Path-based selectors break on any DOM reshuffle and defeat Playwright auto-waiting semantics in review.',
                    impactSummary: `Each XPath swapped for a user-facing placeholder (getByRole/getByLabel/getByTestId) — locators survive markup churn; fill in the accessible name and the suite hardens immediately.`,
                    file: spec.rel,
                    isAutoFixable: true,
                    status: 'open',
                    fileChanges: [
                        {
                            targetRelativePath: spec.rel,
                            action: 'modify',
                            originalCode: content,
                            proposedCode: applyEdits(content, unique.map((expr) => ({
                                before: expr,
                                after: `page.getByRole('…') /* was xpath: ${expr.slice(0, 80)} */`,
                            }))) ?? content,
                            diffExplanation: 'XPath replaced with an explicit getByRole placeholder — set the role + accessible name.',
                            edits: unique.map((expr) => ({ before: expr, after: `page.getByRole('…') /* was xpath: ${expr.slice(0, 80)} */` })),
                        },
                    ],
                    recommendation: 'Prefer getByRole/getByLabel/getByPlaceholder/getByTestId — user-facing contracts that survive refactors.',
                });
            }
            if (cssExprs.length > 0) {
                const unique = Array.from(new Set(cssExprs));
                add({
                    id: newId(),
                    ruleId: 'locator-brittle-css',
                    category: 'locators',
                    severity: 'medium',
                    title: `${cssExprs.length} brittle CSS chain${cssExprs.length > 1 ? 's' : ''} in ${path_1.default.basename(spec.rel)}`,
                    detail: 'Class/descendant chains encode styling and DOM shape, not user intent.',
                    impactSummary: 'User-facing locators reduce locator-fix commits per UI refactor to zero; auto-waiting keeps working unchanged.',
                    file: spec.rel,
                    isAutoFixable: true,
                    status: 'open',
                    fileChanges: [
                        {
                            targetRelativePath: spec.rel,
                            action: 'modify',
                            originalCode: content,
                            proposedCode: applyEdits(content, unique.map((expr) => ({
                                before: expr,
                                after: `page.getByRole('…') /* was css: ${expr.slice(0, 80)} */`,
                            }))) ?? content,
                            diffExplanation: 'Brittle CSS replaced with an explicit getByRole placeholder — set the role + accessible name.',
                            edits: unique.map((expr) => ({ before: expr, after: `page.getByRole('…') /* was css: ${expr.slice(0, 80)} */` })),
                        },
                    ],
                    recommendation: 'Anchor on role/label/testid of the element you mean — never on styling classes or DOM depth.',
                });
            }
            const nthCount = (content.match(/\.(first|last|nth)\(\s*\d*\s*\)/g) || []).length;
            if (nthCount >= 3) {
                add({
                    id: newId(),
                    ruleId: 'locator-nth-overuse',
                    category: 'locators',
                    severity: 'low',
                    title: `${nthCount} ordinal .first()/.nth() usages in ${path_1.default.basename(spec.rel)}`,
                    detail: 'Positional selection silently shifts when lists reorder or grow a row.',
                    impactSummary: 'Filtering by accessible name/row text removes off-by-one list races — failures stop depending on data order.',
                    file: spec.rel,
                    isAutoFixable: false,
                    status: 'open',
                    fileChanges: [],
                    recommendation: 'Filter by text/role/name — e.g. page.getByRole(\'row\', { name: /Acme/ }) — instead of positions.',
                    actionChecklist: [
                        'For each .nth/.first hit, identify the row/item by content it has',
                        "Replace with .filter({ hasText: '…' }) or getByRole with a name",
                        'Re-run the audit to clear this finding',
                    ],
                    impactBadge: { stability: '+15%', maintenance: '-20%', speed: '+0s' },
                });
            }
        }
        return findings;
    }
    /* ── C. Synchronization & anti-patterns ─────────────────────────────── */
    analyzeSync(root, specs) {
        const findings = [];
        const withEdits = (ruleId, category, severity, title, detail, impactSummary, content, edits, diffExplanation) => ({
            id: newId(),
            ruleId,
            category,
            severity,
            title,
            detail,
            impactSummary,
            isAutoFixable: edits.length > 0,
            status: 'open',
            fileChanges: [
                {
                    targetRelativePath: '',
                    action: 'modify',
                    originalCode: content,
                    proposedCode: applyEdits(content, edits) ?? content,
                    diffExplanation,
                    edits: edits.length > 0 ? edits : undefined,
                },
            ],
            recommendation: impactSummary,
        });
        for (const spec of specs) {
            const content = spec.content;
            // Hard waits
            const waitMatches = [...content.matchAll(/await\s+page\.waitForTimeout\(\s*(\d+)\s*\)\s*;?/g)];
            if (waitMatches.length > 0) {
                const totalMs = waitMatches.reduce((s, m) => s + Number(m[1]), 0);
                const distinct = Array.from(new Set(waitMatches.map((m) => m[0])));
                const edits = distinct.map((stmt) => ({
                    before: stmt,
                    after: "await expect(page.getByRole('…')).toBeVisible();",
                }));
                const f = withEdits('sync-hard-wait', 'sync', 'high', `${waitMatches.length} hard-coded waitForTimeout (${(totalMs / 1000).toFixed(1)}s)`, 'Fixed sleeps are the top flake source and slow every run without proving anything.', `Removes ~${(totalMs / 1000).toFixed(1)}s per run and the CI-only flake class that comes with it; web-first assertions retry until the app is ready instead of guessing.`, content, edits, "waitForTimeout replaced with expect(...).toBeVisible() — set the role/name of the element the sleep covered; retries until playwright.config.ts expect.timeout (default 5s).");
                f.fileChanges[0].targetRelativePath = spec.rel;
                f.file = spec.rel;
                findings.push(f);
            }
            // networkidle
            const networkIdle = /waitForLoadState\(\s*['"`]networkidle['"`]/.test(content);
            if (networkIdle) {
                const edits = [{ before: "waitForLoadState('networkidle')", after: "waitForLoadState('load')" },
                    { before: 'waitForLoadState("networkidle")', after: "waitForLoadState('load')" }];
                const f = withEdits('sync-networkidle', 'sync', 'medium', "waits for 'networkidle'", "Modern SPAs keep long-lived connections (polling, analytics, websockets) — 'networkidle' often never arrives and 30s timeouts follow.", 'Removes a classic 30s-timeout flake class; pair with a web-first assertion on the element you actually need.', content, edits.filter((e) => content.includes(e.before)), "'networkidle' swapped for 'load' — add expect(locator).toBeVisible() for the element you need right after.");
                f.fileChanges[0].targetRelativePath = spec.rel;
                f.file = spec.rel;
                findings.push(f);
            }
            // focused tests
            const focused = [...content.matchAll(/\b(test|describe|it)\.only\s*\(/g)];
            if (focused.length > 0) {
                const edits = [
                    { before: 'test.describe.only(', after: 'test.describe(' },
                    { before: 'describe.only(', after: 'describe(' },
                    { before: 'test.only(', after: 'test(' },
                    { before: 'it.only(', after: 'it(' },
                    { before: 'it.describe.only(', after: 'it.describe(' },
                ].filter((e) => content.includes(e.before));
                const f = withEdits('sync-focused-test', 'sync', 'critical', `${focused.length} focused test${focused.length > 1 ? 's' : ''} (.only) committed`, 'Playwright runs ONLY focused tests on this branch — everything else is silently skipped in CI.', 'Restores the full regression net on this branch; enforce with --forbid-only in CI.', content, edits, 'Focused-test modifiers removed (test.only → test); CI --forbid-only keeps it from returning.');
                f.fileChanges[0].targetRelativePath = spec.rel;
                f.file = spec.rel;
                findings.push(f);
            }
            // page.pause
            if (/\bpage\.pause\s*\(/.test(content)) {
                const f = withEdits('sync-page-pause', 'sync', 'critical', 'page.pause() debugger left in the test', 'pause() opens the Inspector and blocks forever on CI.', 'Eliminates guaranteed CI hangs and the retry/timeout burn that follows.', content, [{ before: 'page.pause();', after: "Promise.resolve(); /* page.pause() removed — PWDEBUG=console locally */" }], 'page.pause() replaced with Promise.resolve(); PWDEBUG=console covers local debugging.');
                f.fileChanges[0].targetRelativePath = spec.rel;
                f.file = spec.rel;
                findings.push(f);
            }
            // helpers for the file findings
            void root;
        }
        return findings;
    }
    /* ── D. Folder structure & naming ───────────────────────────────────── */
    analyzeStructure(root, specs) {
        const findings = [];
        const dirs = new Set();
        const visit = (dir, depth) => {
            if (depth > MAX_DEPTH)
                return;
            let entries;
            try {
                entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.'))
                        continue;
                    dirs.add(path_1.default.relative(root, path_1.default.join(dir, entry.name)).toLowerCase());
                    visit(path_1.default.join(dir, entry.name), depth + 1);
                }
            }
        };
        visit(root, 0);
        const hasDir = (...names) => names.some((n) => dirs.has(n));
        // Standardized separation
        const missing = [];
        if (!hasDir('tests', 'e2e', 'specs', 'test'))
            missing.push('a dedicated spec root (tests/ or e2e/)');
        if (!hasDir('pages', 'page-objects', 'pom', 'pageobjects', 'screens'))
            missing.push('page objects root (pages/)');
        if (!hasDir('components', 'component-objects'))
            missing.push('component objects (components/) for shared widgets');
        if (!hasDir('fixtures'))
            missing.push('fixtures/ for custom fixtures & auth state');
        if (!hasDir('utils', 'helpers', 'lib'))
            missing.push('utils/ (or helpers/) for shared utilities');
        if (!hasDir('data', 'test-data', 'fixtures/data'))
            missing.push('data/ for test data');
        if (missing.length > 0) {
            findings.push({
                id: newId(),
                ruleId: 'structure-missing-dirs',
                category: 'structure',
                severity: 'medium',
                title: `Missing ${missing.length} standardized folder${missing.length > 1 ? 's' : ''}`,
                detail: `Expected separation for a maintainable framework: ${missing.join('; ')}.`,
                impactSummary: 'Standard layout lets any engineer (or agent) navigate the suite cold in minutes — review effort drops and onboarding accelerates; RPA-style reuse of page objects stops drifting.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: `Root contains specs but no ${missing.map((m) => m.split(' (')[0]).join(', ')}`,
                recommendedPractice: 'tests/ (specs) · pages/ (screen POMs) · components/ (shared widgets) · fixtures/ (auth/data) · utils/ (helpers) · data/ (fixtures data)',
                actionChecklist: [
                    'Create the missing directories (keep existing imports stable — move one area at a time)',
                    'Move specs under tests/ or e2e/ if they are scattered at the root',
                    'Extract shared widgets (date picker, table) into components/',
                    'Update tsconfig include paths; keep one owner per move in small PRs',
                ],
                impactBadge: { stability: '+10%', maintenance: '-35%', speed: '+0s' },
            });
        }
        // Naming — specs kebab-case
        const specNamingOffenders = specs
            .map((s) => path_1.default.basename(s.rel))
            .filter((n) => /[A-Z ]|_[a-zA-Z]/.test(n))
            .slice(0, 6);
        if (specNamingOffenders.length > 0) {
            findings.push({
                id: newId(),
                ruleId: 'structure-spec-naming',
                category: 'structure',
                severity: 'low',
                title: `${specNamingOffenders.length} spec file${specNamingOffenders.length > 1 ? 's' : ''} not kebab-case`,
                detail: `Specs should be lowercase kebab-case (login.spec.ts) for portable, grep-able names: ${specNamingOffenders.join(', ')}.`,
                impactSummary: 'Uniform kebab-case spec names make grep/CI filters predictable and avoid case-sensitivity bugs between macOS and Linux CI.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: `Non-conforming spec names: ${specNamingOffenders.slice(0, 3).join(', ')}${specNamingOffenders.length > 3 ? ', …' : ''}`,
                recommendedPractice: 'login.spec.ts, checkout-flow.spec.ts — lowercase words separated by dashes',
                actionChecklist: [
                    'git mv each offending spec to its kebab-case name',
                    'Update any direct references (tags, docs, CI filters)',
                ],
                impactBadge: { stability: '+5%', maintenance: '-15%', speed: '+0s' },
            });
        }
        // Naming — page objects PascalCase
        const pageNamingOffenders = [];
        for (const pomPath of walkPageObjectFiles(root)) {
            const base = path_1.default.basename(pomPath);
            if (!/^[A-Z][A-Za-z0-9]*(Page|Screen|Component)\.(tsx?|jsx?|mts|cts|mjs|cjs)$/.test(base)) {
                pageNamingOffenders.push(path_1.default.relative(root, pomPath).replace(/\\/g, '/'));
                if (pageNamingOffenders.length >= 6)
                    break;
            }
        }
        if (pageNamingOffenders.length > 0) {
            findings.push({
                id: newId(),
                ruleId: 'structure-page-naming',
                category: 'structure',
                severity: 'low',
                title: `${pageNamingOffenders.length} page object${pageNamingOffenders.length > 1 ? 's' : ''} not PascalCase*Page.ts`,
                detail: `Page classes should be PascalCase ending in Page/Screen/Component (LoginPage.ts): ${pageNamingOffenders.slice(0, 4).join(', ')}.`,
                impactSummary: 'PascalCase POM files map 1:1 to class names — imports read identically to usages and reviewers navigate instantly.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: `Non-conforming: ${pageNamingOffenders.slice(0, 3).join(', ')}${pageNamingOffenders.length > 3 ? ', …' : ''}`,
                recommendedPractice: 'LoginPage.ts exporting class LoginPage; CheckoutScreen.ts exporting class CheckoutScreen',
                actionChecklist: [
                    'git mv each page object to PascalCase',
                    'Update the class name and all imports',
                ],
                impactBadge: { stability: '+5%', maintenance: '-15%', speed: '+0s' },
            });
        }
        // Tagging consistency
        const tagged = specs.filter((s) => /@(smoke|regression|e2e|nightly|sanity)\b/.test(s.content)).length;
        const tagFindings = (() => {
            if (tagged === 0 && specs.length > 0) {
                return [
                    {
                        id: newId(),
                        ruleId: 'structure-tagging',
                        category: 'structure',
                        severity: 'low',
                        title: 'No @smoke / @regression tags anywhere',
                        detail: `${specs.length} specs, zero tag annotations — CI cannot select a fast smoke lane.`,
                        impactSummary: 'A tagged smoke lane (npx playwright test --grep @smoke) cuts feedback time from the full suite to minutes on every PR.',
                        isAutoFixable: false,
                        status: 'open',
                        fileChanges: [],
                        recommendedPractice: "test.describe('checkout flow', { tag: '@smoke' }, …) or test('…', { tag: '@regression' }, …)",
                        actionChecklist: [
                            'Tag the 10–20 critical journey specs @smoke',
                            'Tag everything else @regression (or leave untagged as default)',
                            'Wire a CI job: --grep @smoke on PRs, full suite on main',
                        ],
                        impactBadge: { stability: '+5%', maintenance: '-10%', speed: '+minutes' },
                    },
                ];
            }
            else if (tagged > 0 && tagged < specs.length * 0.15 && specs.length >= 8) {
                return [
                    {
                        id: newId(),
                        ruleId: 'structure-tagging',
                        category: 'structure',
                        severity: 'low',
                        title: `Tagging inconsistent — ${tagged}/${specs.length} specs tagged`,
                        detail: 'A minority of specs carry tags; grep-based lanes will be incomplete and flaky by omission.',
                        impactSummary: 'Consistent tagging makes smoke/regression selection trustworthy — CI stops discovering missing coverage after incidents.',
                        isAutoFixable: false,
                        status: 'open',
                        fileChanges: [],
                        recommendedPractice: 'Every spec carries at least one lane tag (@smoke for critical paths, @regression otherwise)',
                        actionChecklist: [
                            'List untagged specs (the audit reports the count)',
                            'Tag each @smoke or @regression during the next touch of the file',
                            'Add a lint note to the PR template',
                        ],
                        impactBadge: { stability: '+5%', maintenance: '-10%', speed: '+0s' },
                    },
                ];
            }
            return [];
        })();
        findings.push(...tagFindings);
        return findings;
    }
    /* ── E. Playwright configuration & execution hygiene ─────────────────── */
    analyzeConfig(root, projectId) {
        const findings = [];
        const db = (0, db_1.getDb)();
        const row = db.prepare('SELECT config_path FROM projects WHERE id = ?').get(projectId);
        const configPath = row?.config_path && fs_1.default.existsSync(row.config_path)
            ? row.config_path
            : ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs']
                .map((c) => path_1.default.join(root, c))
                .find((p) => fs_1.default.existsSync(p));
        const card = (ruleId, severity, title, currentState, recommendedPractice, actionChecklist, impactSummary, impactBadge) => ({
            id: newId(),
            ruleId,
            category: 'config',
            severity,
            title,
            detail: currentState,
            impactSummary,
            isAutoFixable: false,
            status: 'open',
            fileChanges: [],
            currentState,
            recommendedPractice,
            actionChecklist,
            impactBadge,
            recommendation: recommendedPractice,
        });
        if (!configPath) {
            findings.push(card('config-missing', 'high', 'No playwright.config found', 'No playwright.config.ts/js/mjs at the project root — Playwright runs with CLI defaults only.', 'A versioned config pins retries, tracing, reporters, baseURL and browser projects for every environment.', [
                'npx playwright init — scaffolds a config',
                'Commit the config; review changes like any other source',
                'Set fullyParallel: true, retries, trace and baseURL before the first suite run',
            ], 'A checked-in config makes every run reproducible and CI-safe.', { stability: '+30%', maintenance: '-40%', speed: '+0s' }));
            return findings;
        }
        let config = '';
        try {
            config = fs_1.default.readFileSync(configPath, 'utf-8');
        }
        catch {
            return findings;
        }
        const has = (re) => re.test(config);
        if (!has(/fullyParallel\s*:\s*true/)) {
            findings.push(card('config-fully-parallel', 'medium', 'fullyParallel not enabled', 'Specs in the same file run serially; parallelism is limited to files.', 'fullyParallel: true runs individual tests in parallel — the fastest safe default for an isolated suite.', [
                'Add `fullyParallel: true,` at the top level of defineConfig({...})',
                'If tests share state, fix the leaks (unique test data per worker) or tag them serial',
                'Re-run the audit to clear this finding',
            ], 'Wall-clock time drops close to the slowest single test instead of the sum of the file.', { stability: '+5%', maintenance: '-5%', speed: '-50% runtime' }));
        }
        if (!has(/retries\s*:/) || has(/retries\s*:\s*0\b/)) {
            findings.push(card('config-retries', 'high', has(/retries\s*:\s*0\b/) ? 'retries disabled (0)' : 'retries not configured', 'No retry budget — a one-off flake fails the whole build and blocks merges.', "retries: process.env.CI ? 2 : 0 — retry only in CI where flakes are environmental, keep local runs honest.", [
                "Set `retries: process.env.CI ? 2 : 0,` in defineConfig",
                'Keep trace: \'on-first-retry\' so retried tests leave evidence',
                'Track retry counts per test (Flaky Intelligence) — retries hide, never fix',
            ], 'CI signal becomes trustworthy; transient network blips stop blocking the team.', { stability: '+25%', maintenance: '-15%', speed: '+0s' }));
        }
        if (!has(/trace\s*:\s*['"`]on-first-retry['"`]/)) {
            findings.push(card('config-trace', 'medium', "trace not set to 'on-first-retry'", 'No trace configured — debugging a failed CI run means guessing from the error line.', "trace: 'on-first-retry' — full trace (DOM snapshots, network, console) for exactly the tests that flaked.", [
                "Set `trace: 'on-first-retry',` inside use: { ... }",
                'Keep artifacts small: pair with screenshot only-on-failure',
                'Open traces with npx playwright show-trace',
            ], 'Failed-run triage drops from hours to minutes; retry burns stop being blind.', { stability: '+20%', maintenance: '-35%', speed: '+0s' }));
        }
        if (!has(/screenshot\s*:\s*['"`]only-on-failure['"`]/)) {
            findings.push(card('config-screenshot', 'low', "screenshot not set to 'only-on-failure'", 'Screenshots capture every test or none — evidence on failures is inconsistent.', "screenshot: 'only-on-failure' — exactly the failing tests keep a visual artifact.", [
                "Set `screenshot: 'only-on-failure',` inside use: { ... }",
            ], 'Every red run carries visual evidence at zero cost on green runs.', { stability: '+10%', maintenance: '-15%', speed: '+0s' }));
        }
        if (!has(/baseURL\s*:/)) {
            findings.push(card('config-base-url', 'low', 'baseURL not configured', 'Specs hardcode absolute URLs — environments cannot be switched without editing specs.', "baseURL: process.env.BASE_URL ?? 'https://staging.example.com' — specs use page.goto('/') and the environment becomes a env var.", [
                "Set `baseURL: process.env.BASE_URL || 'https://staging.example.com',` in use: { ... }",
                "Replace hardcoded absolute URLs with page.goto('/path')",
                'CI exports BASE_URL per environment (staging/prod)',
            ], 'One config switch re-points every test at every environment — zero spec edits per deploy.', { stability: '+10%', maintenance: '-25%', speed: '+0s' }));
        }
        if (!has(/storageState\s*:/) && !has(/projects\s*:[^]*setup/i)) {
            findings.push(card('config-storage-state', 'low', 'No storageState auth reuse', 'Every test logs in through the UI — minutes burned per test and flakiness from the login page itself.', "Authenticate once in a setup project, persist storageState, reuse it: use: { storageState: 'playwright/.auth/user.json' } with a 'setup' project dependency.", [
                'Add a tests/auth.setup.ts that logs in once and saves storageState',
                "Declare a setup project in playwright.config.ts and make browser projects depend on it",
                'Set use.storageState to the saved file for authenticated projects',
                'Keep one unauthenticated project for the login spec itself',
            ], 'Removes login time from every test (typically 3–10s each) and kills the login-page flake class.', { stability: '+15%', maintenance: '-20%', speed: '-40% runtime' }));
        }
        // package.json — the third pillar of a reviewable setup (with config + tsconfig)
        const pkgPath = path_1.default.join(root, 'package.json');
        if (!fs_1.default.existsSync(pkgPath)) {
            findings.push(card('config-package-json', 'medium', 'No package.json', 'No package.json at the root — dependency (@playwright/test) and scripts are undeclared; CI cannot reproduce the environment.', 'package.json with @playwright/test pinned, a test script, and CI-friendly install (npm ci).', [
                'npm init -y && npm i -D @playwright/test',
                '"scripts": { "test": "playwright test", "test:smoke": "playwright test --grep @smoke", "test:headed": "playwright test --headed" }',
                'Commit package-lock.json for reproducible installs',
            ], 'A committed lockfile + scripts make every CI run a byte-identical reproduce of yours.', { stability: '+15%', maintenance: '-30%', speed: '+0s' }));
        }
        else {
            try {
                const pkg = JSON.parse(fs_1.default.readFileSync(pkgPath, 'utf-8'));
                const deps = { ...pkg.dependencies, ...pkg.devDependencies };
                if (!deps['@playwright/test']) {
                    findings.push(card('config-playwright-dep', 'low', '@playwright/test is not a declared dependency', 'The runner dependency is missing or implicit — a fresh clone cannot run the suite deterministically.', 'Pin @playwright/test in devDependencies and install with npm ci in CI.', [
                        'npm i -D @playwright/test@latest',
                        'Commit package-lock.json',
                    ], 'Lockfile-pinned runner eliminates version drift between local and CI runs.', { stability: '+10%', maintenance: '-25%', speed: '+0s' }));
                }
                const scripts = Object.values(pkg.scripts ?? {}).join(' ');
                if (!/playwright/.test(scripts)) {
                    findings.push(card('config-no-test-script', 'low', 'No npm script runs Playwright', 'No script in package.json mentions playwright — contributors guess at commands; CI diverges from docs.', 'Standard scripts: "test": "playwright test", "test:smoke": "playwright test --grep @smoke".', [
                        'Add "test": "playwright test" and a smoke lane',
                        'Point CI at the npm script rather than a raw npx command',
                    ], 'One documented entry point for every runner: local, CI, agents.', { stability: '+5%', maintenance: '-15%', speed: '+0s' }));
                }
            }
            catch {
                /* unparsable package.json — the config checks above still apply */
            }
        }
        return findings;
    }
    /* ── F. TypeScript & code maintainability ───────────────────────────── */
    analyzeTypescript(root, specs) {
        const findings = [];
        // tsconfig strictness
        const tsconfigPath = path_1.default.join(root, 'tsconfig.json');
        if (!fs_1.default.existsSync(tsconfigPath)) {
            findings.push({
                id: newId(),
                ruleId: 'tsconfig-missing',
                category: 'typescript',
                severity: 'medium',
                title: 'No tsconfig.json — specs are unchecked JavaScript',
                detail: 'Without a tsconfig, type errors in specs surface at runtime (or never) instead of in CI type-check.',
                impactSummary: 'Type-checking specs catches API misuse before review — one CI step, whole class of runtime errors gone.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: 'No tsconfig.json at the project root',
                recommendedPractice: 'tsconfig.json with strict: true, or at minimum checkJs: true with JSDoc',
                actionChecklist: [
                    'npx tsc --init',
                    'Set compilerOptions.strict = true',
                    'Add `tsc --noEmit` to CI before tests',
                ],
                impactBadge: { stability: '+20%', maintenance: '-30%', speed: '+0s' },
            });
        }
        else {
            try {
                const raw = fs_1.default.readFileSync(tsconfigPath, 'utf-8')
                    .replace(/\/\*[\s\S]*?\*\//g, '')
                    .replace(/^\s*\/\/.*$/gm, '')
                    .replace(/,(\s*[}\]])/g, '$1');
                const parsed = JSON.parse(raw);
                if (parsed?.compilerOptions?.strict !== true) {
                    findings.push({
                        id: newId(),
                        ruleId: 'tsconfig-strict',
                        category: 'typescript',
                        severity: 'high',
                        title: '"strict": true is not enabled in tsconfig.json',
                        detail: 'Without strict mode, null/undefined flow and implicit any slip through — the exact bugs flaky tests hide.',
                        impactSummary: 'Strict mode eliminates whole classes of "undefined is not a function" failures at compile time; typically forces a one-time cleanup of a handful of specs.',
                        file: 'tsconfig.json',
                        isAutoFixable: false,
                        status: 'open',
                        fileChanges: [],
                        currentState: 'compilerOptions.strict is missing or false',
                        recommendedPractice: '"strict": true (plus noUncheckedIndexedAccess if your team is ready)',
                        actionChecklist: [
                            'Set compilerOptions.strict = true',
                            'Run npx tsc --noEmit and fix the fallout (usually implicit any + null flow)',
                            'Add type-check as a CI gate',
                        ],
                        impactBadge: { stability: '+25%', maintenance: '-30%', speed: '+0s' },
                    });
                }
            }
            catch {
                findings.push({
                    id: newId(),
                    ruleId: 'tsconfig-strict',
                    category: 'typescript',
                    severity: 'medium',
                    title: 'tsconfig.json could not be parsed',
                    detail: 'Comments or trailing commas broke the strict-mode check — verify "strict": true manually.',
                    impactSummary: 'A parseable, strict tsconfig is the cheapest correctness gate the suite can have.',
                    file: 'tsconfig.json',
                    isAutoFixable: false,
                    status: 'open',
                    fileChanges: [],
                    currentState: 'Unparseable tsconfig.json',
                    recommendedPractice: 'Valid JSONC with compilerOptions.strict = true',
                    actionChecklist: ['Remove trailing commas or strip comments to validate', 'Ensure strict: true'],
                    impactBadge: { stability: '+15%', maintenance: '-20%', speed: '+0s' },
                });
            }
        }
        // any-proliferation
        const anyCounts = [];
        let anyTotal = 0;
        const pomSources = [];
        for (const p of walkPageObjectFiles(root)) {
            try {
                pomSources.push({ rel: path_1.default.relative(root, p).replace(/\\/g, '/'), content: fs_1.default.readFileSync(p, 'utf-8') });
            }
            catch {
                /* unreadable — skip */
            }
        }
        const sources = [...specs, ...pomSources];
        for (const src of sources) {
            const count = (src.content.match(/:\s*any\b/g) || []).length + (src.content.match(/\bas\s+any\b/g) || []).length;
            if (count > 0) {
                anyTotal += count;
                anyCounts.push({ rel: src.rel, count });
            }
        }
        if (anyTotal > 10) {
            anyCounts.sort((a, b) => b.count - a.count);
            const top = anyCounts.slice(0, 5).map((f) => `${f.rel} (${f.count})`).join(', ');
            findings.push({
                id: newId(),
                ruleId: 'any-proliferation',
                category: 'typescript',
                severity: anyTotal > 25 ? 'high' : 'medium',
                title: `${anyTotal} any-typed usages across the suite`,
                detail: `Worst offenders: ${top}. Each any silences the compiler at exactly the spot defects breed.`,
                impactSummary: 'Replacing any with real types (Page, Locator, fixtures) makes refactors compiler-verified — the suite tells YOU what breaks before CI does.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: `${anyTotal} \`: any\` / \`as any\` usages; top files: ${top}`,
                recommendedPractice: 'Locator, Page, PlaywrightTestArgs fixtures; generics for helpers; unknown + narrowing over any',
                actionChecklist: [
                    'Start with the top 3 files — type the fixtures first',
                    'Replace any in helpers with generics or unknown+narrowing',
                    'Enable noImplicitAny via strict and keep it green',
                ],
                impactBadge: { stability: '+20%', maintenance: '-30%', speed: '+0s' },
            });
        }
        // duplicate helpers across specs
        const helperFiles = new Map();
        const fnRe = /(?:function\s+([A-Za-z_]\w*)\s*\(|(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?\()/g;
        for (const spec of specs) {
            const names = new Set();
            let m;
            fnRe.lastIndex = 0;
            while ((m = fnRe.exec(spec.content)) !== null) {
                const name = (m[1] || m[2] || '').toLowerCase();
                if (name.length > 2)
                    names.add(name);
            }
            for (const name of names) {
                const files = helperFiles.get(name) ?? new Set();
                files.add(spec.rel);
                helperFiles.set(name, files);
            }
        }
        const duplicated = [...helperFiles.entries()]
            .filter(([, files]) => files.size >= 3)
            .sort((a, b) => b[1].size - a[1].size)
            .slice(0, 5);
        if (duplicated.length > 0) {
            const list = duplicated.map(([name, files]) => `${name} (×${files.size})`).join(', ');
            findings.push({
                id: newId(),
                ruleId: 'duplicate-helpers',
                category: 'typescript',
                severity: 'medium',
                title: `Duplicate helpers across specs: ${list}`,
                detail: 'The same helper is copy-pasted into ≥3 specs — fixes must be applied N times and drift silently.',
                impactSummary: 'One shared util module removes drift and N-way edit cost; shared helpers also get unit-tested once.',
                isAutoFixable: false,
                status: 'open',
                fileChanges: [],
                currentState: `Copy-pasted helpers: ${list}`,
                recommendedPractice: 'utils/helpers.ts exporting the shared functions; specs import them',
                actionChecklist: [
                    'Extract the top duplicated helpers into utils/ (or fixtures/)',
                    'Update all importers; delete the copies',
                    'Add a unit test for the extracted helper',
                ],
                impactBadge: { stability: '+10%', maintenance: '-30%', speed: '+0s' },
            });
        }
        return findings;
    }
    /* ── Optional AI enrichment (deterministic fallback always wins on error) ── */
    async queryLlm(prompt) {
        const settings = this.settingsService.getSettings();
        const provider = settings.ai.provider;
        const apiKey = this.settingsService.getApiKey();
        const signal = AbortSignal.timeout(AI_TIMEOUT_MS);
        if (provider === 'gemini') {
            if (!apiKey)
                throw new Error('Gemini selected but no API key configured.');
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${settings.ai.model || 'gemini-2.5-flash'}:generateContent?key=${apiKey}`;
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal,
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: { responseMimeType: 'application/json' },
                }),
            });
            const data = await resp.json().catch(() => null);
            const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (!text)
                throw new Error('Gemini returned an empty response.');
            return text;
        }
        if (provider === 'openai' || provider === 'ollama') {
            const baseUrl = provider === 'ollama'
                ? settings.ai.endpoint || 'http://localhost:11434/v1'
                : settings.ai.endpoint || 'https://api.openai.com/v1';
            const resp = await fetch(`${baseUrl}/chat/completions`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
                },
                signal,
                body: JSON.stringify({
                    model: settings.ai.model || (provider === 'ollama' ? 'llama3.1' : 'gpt-4o-mini'),
                    messages: [{ role: 'user', content: prompt }],
                    response_format: { type: 'json_object' },
                }),
            });
            const data = await resp.json().catch(() => null);
            const text = data?.choices?.[0]?.message?.content;
            if (!text)
                throw new Error('LLM returned an empty response.');
            return text;
        }
        throw new Error(`Provider "${provider}" cannot enrich audits.`);
    }
    /**
     * When a real AI provider is configured, ask it to polish the POM refactor diff.
     * The LLM response is accepted ONLY if it still contains the required structural
     * markers; otherwise the deterministic diff stands. Best-effort, never blocking.
     */
    async maybeEnrichWithLlm(findings) {
        const settings = this.settingsService.getSettings();
        if (!settings.ai?.analysisEnabled || settings.ai.provider === 'heuristic_offline')
            return;
        const apiKey = this.settingsService.getApiKey();
        if (!apiKey && settings.ai.provider !== 'ollama')
            return;
        const candidates = findings.filter((f) => f.ruleId === 'pom-raw-locator-in-spec' && f.isAutoFixable).slice(0, 3);
        for (const finding of candidates) {
            try {
                const pomCreate = finding.fileChanges.find((c) => c.action === 'create');
                const specChange = finding.fileChanges.find((c) => c.action === 'modify');
                if (!pomCreate || !specChange)
                    continue;
                const prompt = [
                    'You are a Playwright POM refactoring engine. Improve the proposed page-object and spec diff.',
                    'Keep ALL of these hard invariants:',
                    '- The page object exports ONE class with readonly page: Page and readonly Locator properties initialized in constructor.',
                    '- NO expect(...) assertions inside the page object.',
                    '- The spec imports the page object and keeps its assertions.',
                    '- Do not invent locators for elements not present in the input.',
                    'Return strict JSON: {"pom": "<full page object source>", "spec": "<full spec source>"}.',
                    '',
                    'PROPOSED POM:',
                    pomCreate.proposedCode,
                    '',
                    'PROPOSED SPEC:',
                    specChange.proposedCode,
                ].join('\n');
                const raw = await this.queryLlm(prompt);
                const parsed = JSON.parse(raw);
                const pom = parsed?.pom;
                const spec = parsed?.spec;
                if (typeof pom === 'string' &&
                    pom.includes('export class') &&
                    pom.includes('readonly page') &&
                    pom.includes('this.page = page') &&
                    !/\bexpect\s*\(/.test(pom)) {
                    pomCreate.proposedCode = pom;
                    pomCreate.edits = undefined; // LLM output is authoritative; applied wholesale
                    pomCreate.diffExplanation += ' — enriched by configured AI provider (structure verified)';
                    finding.aiEnriched = true;
                }
                if (typeof spec === 'string' && spec.includes('import') && spec.length > 40) {
                    specChange.proposedCode = spec;
                    specChange.edits = undefined;
                    specChange.diffExplanation += ' — enriched by configured AI provider';
                    finding.aiEnriched = true;
                }
            }
            catch {
                // Deterministic diff stands — enrichment is strictly optional.
            }
        }
    }
    /* ── Apply / rollback ───────────────────────────────────────────────── */
    recalcSummary(report) {
        const severities = { critical: 0, high: 0, medium: 0, low: 0 };
        for (const f of report.findings)
            severities[f.severity] += 1;
        report.summary = {
            total: report.findings.length,
            critical: severities.critical,
            high: severities.high,
            medium: severities.medium,
            low: severities.low,
            autoFixable: report.findings.filter((f) => f.isAutoFixable).length,
            applied: report.findings.filter((f) => f.status === 'applied').length,
            open: report.findings.filter((f) => f.status === 'open').length,
        };
    }
    applyFix(req) {
        const report = this.getAudit(req.projectId);
        if (!report)
            return { ok: false, message: 'No audit on record for this project — run the audit first.' };
        const finding = report.findings.find((f) => f.id === req.findingId);
        if (!finding)
            return { ok: false, message: 'Finding not found — the audit may be stale. Re-analyze and try again.' };
        if (!finding.isAutoFixable || finding.fileChanges.length === 0) {
            return { ok: false, message: 'This finding is advisory — there is no safe mechanical fix to apply.' };
        }
        if (finding.status === 'applied')
            return { ok: false, message: 'Already applied. Roll it back first to re-apply.' };
        const db = (0, db_1.getDb)();
        const project = db.prepare('SELECT root_path FROM projects WHERE id = ?').get(req.projectId);
        if (!project?.root_path)
            return { ok: false, message: 'Project not found — re-import it first.' };
        const root = path_1.default.resolve(project.root_path);
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const backupDirRel = path_1.default.join('.pw-control-center-backups', `${ts}-${finding.id.slice(0, 8)}`);
        const backupDirAbs = path_1.default.join(root, backupDirRel);
        const backups = [];
        const appliedFiles = [];
        try {
            // Phase 1 — validate paths and prepare every write BEFORE touching anything.
            const planned = [];
            for (let i = 0; i < finding.fileChanges.length; i += 1) {
                const change = finding.fileChanges[i];
                const full = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.resolve(root, change.targetRelativePath));
                const relNorm = path_1.default.relative(root, full).replace(/\\/g, '/');
                if (relNorm.startsWith('.pw-control-center-backups')) {
                    throw new Error('Refusing to write inside the backup directory.');
                }
                const exists = fs_1.default.existsSync(full);
                const current = exists ? fs_1.default.readFileSync(full, 'utf-8') : null;
                const override = req.editedChanges?.find((e) => e.index === i)?.proposedCode;
                let content;
                if (override !== undefined && override !== change.proposedCode) {
                    content = override; // user-edited diff view wins, written wholesale
                }
                else if (change.action === 'create') {
                    content = change.proposedCode;
                }
                else if (change.edits && change.edits.length > 0) {
                    if (current == null)
                        throw new Error(`File not found: ${change.targetRelativePath} — re-analyze and try again.`);
                    const edited = applyEdits(current, change.edits);
                    if (edited == null) {
                        throw new Error(`Could not match the recorded edits inside ${change.targetRelativePath} — the file drifted since the audit. Re-analyze and try again.`);
                    }
                    content = edited;
                }
                else {
                    content = change.proposedCode;
                }
                planned.push({ change, abs: full, current, content });
            }
            // Phase 2 — timestamped backups + manifest (created files are recorded too).
            fs_1.default.mkdirSync(backupDirAbs, { recursive: true });
            const plannedContents = new Map(planned.map((p) => [p.abs, p.content]));
            for (const p of planned) {
                const flatName = p.change.targetRelativePath.replace(/[\\/]/g, '__') + '.bak';
                if (p.current != null) {
                    const bakAbs = path_1.default.join(backupDirAbs, flatName);
                    fs_1.default.writeFileSync(bakAbs, p.current, 'utf-8');
                    backups.push({ rel: p.change.targetRelativePath, abs: p.abs, bakAbs, created: false });
                }
                else {
                    backups.push({ rel: p.change.targetRelativePath, abs: p.abs, bakAbs: null, created: true });
                }
            }
            const manifest = {
                findingId: finding.id,
                appliedAt: nowIso(),
                files: backups.map((b) => ({
                    rel: b.rel,
                    created: b.created,
                    bak: b.bakAbs ? path_1.default.relative(root, b.bakAbs).replace(/\\/g, '/') : null,
                    appliedSha256: sha256(plannedContents.get(b.abs) ?? ''),
                })),
            };
            fs_1.default.writeFileSync(path_1.default.join(backupDirAbs, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');
            // Phase 3 — writes.
            for (const p of planned) {
                fs_1.default.mkdirSync(path_1.default.dirname(p.abs), { recursive: true });
                fs_1.default.writeFileSync(p.abs, p.content, 'utf-8');
                appliedFiles.push(p.change.targetRelativePath);
            }
            // Phase 4 — flip the finding to applied + persist.
            finding.status = 'applied';
            finding.appliedAt = nowIso();
            finding.backupDir = backupDirRel.replace(/\\/g, '/');
            report.findings = report.findings.map((f) => (f.id === finding.id ? finding : f));
            this.recalcSummary(report);
            this.persistReport(report);
            return {
                ok: true,
                message: `Applied to ${appliedFiles.length} file${appliedFiles.length === 1 ? '' : 's'} — backups in ${backupDirRel.replace(/\\/g, '/')}`,
                appliedFiles,
            };
        }
        catch (err) {
            // All-or-nothing: undo everything this call wrote.
            for (const b of backups.reverse()) {
                try {
                    if (b.created) {
                        if (fs_1.default.existsSync(b.abs))
                            fs_1.default.rmSync(b.abs, { force: true });
                    }
                    else if (b.bakAbs && fs_1.default.existsSync(b.bakAbs)) {
                        fs_1.default.copyFileSync(b.bakAbs, b.abs);
                    }
                }
                catch {
                    /* best effort — the manifest still allows manual recovery */
                }
            }
            return { ok: false, message: err?.message || String(err) };
        }
    }
    rollback(projectId, findingId) {
        const report = this.getAudit(projectId);
        if (!report)
            return { ok: false, message: 'No audit on record for this project.' };
        const finding = report.findings.find((f) => f.id === findingId);
        if (!finding)
            return { ok: false, message: 'Finding not found.' };
        if (finding.status !== 'applied')
            return { ok: false, message: 'This finding is not in an applied state — nothing to roll back.' };
        if (!finding.backupDir)
            return { ok: false, message: 'No backup recorded for this apply — nothing to roll back.' };
        const db = (0, db_1.getDb)();
        const project = db.prepare('SELECT root_path FROM projects WHERE id = ?').get(projectId);
        if (!project?.root_path)
            return { ok: false, message: 'Project not found.' };
        const root = path_1.default.resolve(project.root_path);
        const backupDirAbs = path_1.default.join(root, finding.backupDir);
        const manifestPath = path_1.default.join(backupDirAbs, 'manifest.json');
        if (!fs_1.default.existsSync(manifestPath)) {
            return { ok: false, message: `Backup manifest missing — restore files manually from ${finding.backupDir}` };
        }
        let manifest;
        try {
            manifest = JSON.parse(fs_1.default.readFileSync(manifestPath, 'utf-8'));
        }
        catch {
            return { ok: false, message: 'Backup manifest is unreadable — restore files manually from ' + finding.backupDir };
        }
        try {
            // Pre-rollback snapshot of every touched file (nothing is ever destroyed).
            for (const f of manifest.files) {
                const abs = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, f.rel));
                if (fs_1.default.existsSync(abs)) {
                    const flatName = f.rel.replace(/[\\/]/g, '__') + '.pre-rollback.bak';
                    fs_1.default.copyFileSync(abs, path_1.default.join(backupDirAbs, flatName));
                }
            }
            for (const f of manifest.files) {
                const abs = (0, pathSecurity_1.assertPathWithinRoot)(root, path_1.default.join(root, f.rel));
                if (f.created) {
                    if (!fs_1.default.existsSync(abs))
                        continue;
                    const same = sha256(fs_1.default.readFileSync(abs, 'utf-8')) === f.appliedSha256;
                    const flatName = f.rel.replace(/[\\/]/g, '__');
                    if (same) {
                        fs_1.default.rmSync(abs, { force: true }); // we created it, it's untouched — remove cleanly
                    }
                    else {
                        fs_1.default.renameSync(abs, path_1.default.join(backupDirAbs, `${flatName}.user-edits.keep`)); // keep user edits
                    }
                }
                else {
                    const bakAbs = f.bak ? path_1.default.join(root, f.bak) : null;
                    if (!bakAbs || !fs_1.default.existsSync(bakAbs)) {
                        throw new Error(`Backup missing for ${f.rel} — restore manually from ${finding.backupDir}`);
                    }
                    fs_1.default.copyFileSync(bakAbs, abs);
                }
            }
            finding.status = 'rolledback';
            report.findings = report.findings.map((x) => (x.id === finding.id ? finding : x));
            this.recalcSummary(report);
            this.persistReport(report);
            return { ok: true, message: `Rolled back ${manifest.files.length} file${manifest.files.length === 1 ? '' : 's'} — current state snapshot kept in ${finding.backupDir}` };
        }
        catch (err) {
            return { ok: false, message: err?.message || String(err) };
        }
    }
    applyAllSafe(projectId) {
        const report = this.getAudit(projectId);
        if (!report) {
            return { ok: false, applied: 0, failed: [], message: 'No audit on record — run the audit first.' };
        }
        const targets = report.findings.filter((f) => f.status === 'open' && f.isAutoFixable);
        // Apply spec/sync fixes before POM refactors so selector edits land on original text.
        const ordered = [...targets].sort((a, b) => {
            const rank = (f) => (f.ruleId === 'pom-raw-locator-in-spec' ? 1 : 0);
            return rank(a) - rank(b);
        });
        let applied = 0;
        const failed = [];
        for (const target of ordered) {
            const result = this.applyFix({ projectId, findingId: target.id });
            if (result.ok) {
                applied += 1;
            }
            else {
                failed.push({ findingId: target.id, title: target.title, message: result.message });
            }
        }
        return {
            ok: failed.length === 0,
            applied,
            failed,
            message: failed.length === 0
                ? `Applied ${applied} safe fix${applied === 1 ? '' : 'es'} — every touched file was backed up first.`
                : `Applied ${applied}, ${failed.length} refused — the refused findings were left untouched.`,
        };
    }
    /* ── Export ─────────────────────────────────────────────────────────── */
    buildAuditExport(projectId, format) {
        const report = this.getAudit(projectId);
        if (!report)
            throw new Error('No audit on record for this project — run the audit first.');
        if (format === 'json') {
            return {
                content: JSON.stringify(report, null, 2),
                suggestedName: `framework-audit-${projectId}-${new Date().toISOString().slice(0, 10)}.json`,
            };
        }
        const db = (0, db_1.getDb)();
        const proj = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId);
        const name = proj?.name ?? 'project';
        const L = [];
        L.push(`# Framework & Code Quality Audit — ${name}`);
        L.push(`Generated: ${new Date(report.generatedAt).toLocaleString()} · **Overall health: ${report.healthScore}/100**`);
        L.push('');
        L.push('## Category scores');
        L.push('| Category | Score |');
        L.push('|---|---|');
        const categoryLabel = {
            pom: 'POM architecture',
            locators: 'Locator strategy',
            sync: 'Waits & sync',
            structure: 'Structure & naming',
            config: 'Configuration',
            typescript: 'TypeScript & maintainability',
        };
        for (const [key, score] of Object.entries(report.categoryScores)) {
            L.push(`| ${categoryLabel[key] ?? key} | ${score}/100 |`);
        }
        L.push('');
        L.push('## Summary');
        L.push(`Total findings: **${report.summary.total}** — 🔴 ${report.summary.critical} critical · 🟠 ${report.summary.high} high · 🟡 ${report.summary.medium} medium · 🔵 ${report.summary.low} low · 🔧 ${report.summary.autoFixable} auto-fixable · ✅ ${report.summary.applied} applied`);
        L.push('');
        L.push('## Impact table');
        L.push('| Sev | Rule | Where | Impact if implemented |');
        L.push('|---|---|---|---|');
        for (const f of report.findings) {
            L.push(`| ${f.severity.toUpperCase()} | \`${f.ruleId}\` | ${f.file ? `\`${f.file}\`` : 'project-wide'} | ${f.impactSummary.replace(/\|/g, '\\|')} |`);
        }
        L.push('');
        L.push('## Findings');
        for (const f of report.findings) {
            L.push(`### [${f.severity.toUpperCase()}] ${f.title}`);
            L.push(`**Rule:** \`${f.ruleId}\` · **Category:** ${categoryLabel[f.category] ?? f.category}${f.file ? ` · **File:** \`${f.file}${f.line ? `:${f.line}` : ''}\`` : ''}${f.aiEnriched ? ' · ✨ AI-enriched' : ''}`);
            L.push('');
            L.push(`**Impact if implemented:** ${f.impactSummary}`);
            L.push('');
            L.push(`**What & why:** ${f.detail}`);
            L.push('');
            if (f.fileChanges.length > 0) {
                for (const change of f.fileChanges) {
                    L.push(`#### ${change.action === 'create' ? 'Create' : 'Update'} \`${change.targetRelativePath}\``);
                    L.push(change.diffExplanation);
                    L.push('');
                    L.push('**Before**');
                    L.push('```ts');
                    L.push(change.originalCode || '(new file)');
                    L.push('```');
                    L.push('**After**');
                    L.push('```ts');
                    L.push(change.proposedCode);
                    L.push('```');
                    L.push('');
                }
                if (f.isAutoFixable) {
                    L.push(`_Auto-fixable — apply via the Framework Auditor (diff is editable before applying; backup + rollback included). Status: ${f.status}._`);
                }
            }
            else {
                if (f.currentState)
                    L.push(`**Current state:** ${f.currentState}`);
                if (f.recommendedPractice)
                    L.push(`**Recommended:** ${f.recommendedPractice}`);
                if (f.actionChecklist?.length) {
                    L.push('');
                    L.push('**Checklist**');
                    for (const step of f.actionChecklist)
                        L.push(`- [ ] ${step}`);
                }
                if (f.impactBadge) {
                    L.push('');
                    L.push(`**Expected impact:** Stability ${f.impactBadge.stability} · Maintenance ${f.impactBadge.maintenance} · Speed ${f.impactBadge.speed}`);
                }
            }
            L.push('');
            L.push('---');
            L.push('');
        }
        return {
            content: L.join('\n'),
            suggestedName: `framework-audit-${new Date().toISOString().slice(0, 10)}.md`,
        };
    }
}
exports.FrameworkAuditService = FrameworkAuditService;
/** Shared singleton — the engine holds no per-call state. */
exports.frameworkAuditService = new FrameworkAuditService();
