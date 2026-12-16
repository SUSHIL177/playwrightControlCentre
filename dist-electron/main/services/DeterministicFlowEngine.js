"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DeterministicFlowEngine = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const db_1 = require("../database/db");
const changeApplier_1 = require("./changeApplier");
const ArtifactRetentionService_1 = require("./ArtifactRetentionService");
/**
 * Deterministic Flow Impact Analyzer & POM Script Builder.
 *
 * NO AI. NO LLM. NO network. Every decision below is a pure function of the project's
 * source files: TypeScript-shaped regex parsing (class/method/locator/import/test blocks)
 * plus fixed code templates. Same inputs ⇒ byte-identical outputs, so results are
 * reviewable, diffable and reproducible in CI.
 */
const IGNORED_DIRS = new Set([
    'node_modules',
    '.git',
    'dist',
    'dist-electron',
    'build',
    'out',
    'release',
    'coverage',
    'test-results',
    'playwright-report',
    'blob-report',
    '.pw-control-center-backups',
    '.pacc',
    '.cache',
    '.next',
    '.output',
    '.idea',
    '.vscode',
]);
const CODE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;
const SPEC_FILE = /\.(spec|test)\.(ts|tsx|js|mjs|cjs)$/;
const MAX_FILE_BYTES = 512 * 1024;
/* ── filesystem + parsing helpers ─────────────────────────────────────────── */
function walk(root, dir, out, depth = 0) {
    if (depth > 12)
        return;
    let entries;
    try {
        entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return;
    }
    for (const entry of entries) {
        if (entry.name.startsWith('.') && entry.name !== '.') {
            // Hidden dirs are skipped, but files such as .eslintrc are irrelevant anyway.
            if (entry.isDirectory())
                continue;
        }
        const abs = path_1.default.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (IGNORED_DIRS.has(entry.name))
                continue;
            walk(root, abs, out, depth + 1);
        }
        else if (entry.isFile() && CODE_FILE.test(entry.name)) {
            try {
                if (fs_1.default.statSync(abs).size > MAX_FILE_BYTES)
                    continue;
            }
            catch {
                continue;
            }
            out.push(abs);
        }
    }
}
function relOf(root, abs) {
    return path_1.default.relative(root, abs).replace(/\\/g, '/');
}
function lineAt(source, index) {
    let line = 1;
    for (let i = 0; i < index && i < source.length; i += 1) {
        if (source.charCodeAt(i) === 10)
            line += 1;
    }
    return line;
}
const RESERVED = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor', 'super',
    'else', 'try', 'finally', 'do', 'with', 'await', 'new', 'typeof',
]);
function parsePageObject(relativePath, absolutePath, source) {
    const classMatch = /export\s+class\s+(\w+)/.exec(source);
    if (!classMatch)
        return null;
    const locators = [];
    const locatorRe = /(?:^|\n)[^\S\n]*(?:readonly\s+|private\s+|public\s+|protected\s+)?(\w+)\s*(?::\s*(?:Locator|Page)[^=\n]*)?=\s*this\.page\.(getBy[A-Za-z]+|locator|frameLocator)\s*\(([^\n]*)/g;
    let m;
    while ((m = locatorRe.exec(source))) {
        locators.push({
            name: m[1],
            factory: m[2],
            args: (m[3] || '').trim().replace(/\)\s*;?\s*$/, ''),
            line: lineAt(source, m.index),
        });
    }
    const methods = [];
    const methodRe = /(?:^|\n)[^\S\n]{2,}(?:async\s+)?(\w+)\s*\(([^)]*)\)\s*(?::\s*[^{;=]+)?\{/g;
    while ((m = methodRe.exec(source))) {
        const name = m[1];
        if (RESERVED.has(name))
            continue;
        methods.push({ name, line: lineAt(source, m.index) });
    }
    const routes = [];
    const routeRe = /\.goto\(\s*([`'"])([^`'"]+)\1/g;
    while ((m = routeRe.exec(source)))
        routes.push(m[2]);
    return {
        relativePath,
        absolutePath,
        className: classMatch[1],
        line: lineAt(source, classMatch.index),
        locators,
        methods,
        routes: Array.from(new Set(routes)),
        source,
    };
}
function parseTags(raw) {
    const tags = [];
    const tagBlock = /tag\s*:\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/.exec(raw);
    const haystack = tagBlock ? tagBlock[1] : raw;
    const tagRe = /['"`](@[\w.-]+)['"`]/g;
    let m;
    while ((m = tagRe.exec(haystack)))
        tags.push(m[1]);
    const inlineTagRe = /(?:^|\s)(@[\w.-]+)/g;
    if (tags.length === 0) {
        while ((m = inlineTagRe.exec(raw)))
            tags.push(m[1]);
    }
    return Array.from(new Set(tags));
}
function parseSpec(relativePath, absolutePath, source) {
    const imports = [];
    const importRe = /import\s+(?:\{([^}]*)\}|(\w+))\s*from\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = importRe.exec(source))) {
        const named = (m[1] || m[2] || '')
            .split(',')
            .map((s) => s.trim().split(/\s+as\s+/).pop() || '')
            .filter(Boolean);
        imports.push({ names: named, source: m[3], line: lineAt(source, m.index) });
    }
    const tests = [];
    const testRe = /test(?:\.(?:only|skip|fixme|fail))?\(\s*(['"`])([^'"`]+)\1/g;
    while ((m = testRe.exec(source))) {
        const start = m.index;
        const tail = source.slice(start, Math.min(source.length, start + 4000));
        const bodyEnd = tail.indexOf('\n  });') >= 0 ? tail.indexOf('\n  });') : Math.min(tail.length, 3000);
        const decl = tail.slice(0, Math.max(200, Math.min(bodyEnd + 8, 4000)));
        tests.push({
            title: m[2],
            line: lineAt(source, start),
            tags: parseTags(m[2] + ' ' + decl.slice(0, 400)),
            body: decl,
        });
    }
    const routes = [];
    const routeRe = /\.goto\(\s*([`'"])([^`'"]+)\1/g;
    while ((m = routeRe.exec(source)))
        routes.push(m[2]);
    return { relativePath, absolutePath, imports, tests, routes: Array.from(new Set(routes)), source };
}
function parseFixture(relativePath, absolutePath, source) {
    const exports = [];
    const exportRe = /export\s+(?:const|function|class)\s+(\w+)/g;
    let m;
    while ((m = exportRe.exec(source)))
        exports.push(m[1]);
    return { relativePath, absolutePath, exports };
}
function readProjectRoot(projectId) {
    const db = (0, db_1.getDb)();
    const row = db.prepare('SELECT root_path, name FROM projects WHERE id = ?').get(projectId);
    if (!row?.root_path)
        throw new Error('Project not found — re-import it first.');
    return { root: path_1.default.resolve(row.root_path), name: row.name };
}
function scanProject(projectId) {
    const { root } = readProjectRoot(projectId);
    const files = [];
    walk(root, root, files);
    const pageObjects = [];
    const specs = [];
    const fixtures = [];
    for (const abs of files) {
        const rel = relOf(root, abs);
        let source;
        try {
            source = fs_1.default.readFileSync(abs, 'utf-8');
        }
        catch {
            continue;
        }
        if (SPEC_FILE.test(rel)) {
            specs.push(parseSpec(rel, abs, source));
        }
        else if (/(^|\/)fixtures\//.test(rel)) {
            fixtures.push(parseFixture(rel, abs, source));
        }
        else if (/(^|\/)pages?\//.test(rel) || /Page\.(ts|tsx)$/.test(rel)) {
            const po = parsePageObject(rel, abs, source);
            if (po)
                pageObjects.push(po);
        }
    }
    const routes = new Set();
    for (const po of pageObjects)
        po.routes.forEach((r) => routes.add(r));
    for (const spec of specs)
        spec.routes.forEach((r) => routes.add(r));
    const summary = {
        pageObjects: pageObjects.length,
        fixtures: fixtures.length,
        specFiles: specs.length,
        tests: specs.reduce((n, s) => n + s.tests.length, 0),
        routes: routes.size,
        symbols: pageObjects.reduce((n, p) => n + p.methods.length + p.locators.length, 0) +
            specs.reduce((n, s) => n + s.tests.length, 0),
    };
    return { root, pageObjects, specs, fixtures, summary };
}
const GENERIC_SELECTOR_WORDS = new Set([
    'button', 'link', 'input', 'name', 'text', 'field', 'the', 'and', 'with', 'role',
    'testid', 'data', 'page', 'form', 'class', 'type', 'value', 'click',
]);
/**
 * Selector matching without a parser: split the affected selector into words and require a
 * real overlap with the locator expression's words (≥2 hits, at least one specific word).
 * `button[name="Pay Now"]` → words {button,name,pay,now} → matches `getByRole('button', { name: 'Pay Now' })`.
 */
function selectorWords(value) {
    return value
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3);
}
function selectorMatches(haystack, affectedWords) {
    if (affectedWords.length === 0)
        return false;
    const hits = affectedWords.filter((w) => haystack.includes(w));
    const specific = hits.some((w) => !GENERIC_SELECTOR_WORDS.has(w));
    return hits.length >= 2 && specific;
}
/** True when the spec imports the page object (by exported name or by module path). */
function specMatchesPageObject(spec, po) {
    return spec.imports.some((imp) => {
        if (imp.names.includes(po.className))
            return true;
        const base = path_1.default.basename(po.relativePath).replace(/\.(ts|tsx)$/, '');
        return imp.source.includes(base);
    });
}
/* ── naming helpers (deterministic) ───────────────────────────────────────── */
function words(input) {
    return input
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean);
}
function pascal(input) {
    return words(input)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join('');
}
function camel(input) {
    const p = pascal(input);
    return p ? p.charAt(0).toLowerCase() + p.slice(1) : 'item';
}
function kebab(input) {
    return words(input)
        .map((w) => w.toLowerCase())
        .join('-');
}
const ROLE_SUFFIX = {
    button: 'Button',
    link: 'Link',
    heading: 'Heading',
    textbox: 'Input',
    combobox: 'Select',
    checkbox: 'Checkbox',
    radio: 'Radio',
    switch: 'Switch',
    tab: 'Tab',
    menuitem: 'MenuItem',
    listitem: 'ListItem',
    img: 'Image',
    dialog: 'Dialog',
};
const KIND_SUFFIX = {
    role: '',
    label: 'Input',
    testId: '',
    placeholder: 'Input',
    text: 'Text',
};
function resolveLocatorKind(step) {
    return step.locatorKind || 'testId';
}
function locatorExpression(step) {
    const kind = resolveLocatorKind(step);
    const target = (step.target || '').trim();
    const literal = target.replace(/'/g, "\\'");
    switch (kind) {
        case 'role': {
            const role = (step.role || 'button').trim().replace(/'/g, "\\'");
            return `this.page.getByRole('${role}', { name: '${literal}' })`;
        }
        case 'label':
            return `this.page.getByLabel('${literal}')`;
        case 'testId':
            return `this.page.getByTestId('${literal}')`;
        case 'placeholder':
            return `this.page.getByPlaceholder('${literal}')`;
        case 'text':
            return `this.page.getByText('${literal}')`;
        default:
            return `this.page.getByTestId('${literal}')`;
    }
}
function locatorBaseName(step) {
    const kind = resolveLocatorKind(step);
    const base = camel(step.target || 'element');
    const suffix = kind === 'role' ? ROLE_SUFFIX[(step.role || 'button').toLowerCase()] ?? pascal(step.role || 'Element') : KIND_SUFFIX[kind];
    return `${base}${suffix}`;
}
function planLocators(steps) {
    const byKey = new Map();
    const used = new Set();
    for (const step of steps) {
        if (step.type === 'navigate' || step.type === 'assert_url')
            continue;
        if (!step.target?.trim())
            continue;
        const key = `${resolveLocatorKind(step)}|${(step.role || '').toLowerCase()}|${step.target.trim().toLowerCase()}`;
        if (byKey.has(key))
            continue;
        let name = locatorBaseName(step);
        let n = 2;
        while (used.has(name)) {
            name = `${locatorBaseName(step)}${n}`;
            n += 1;
        }
        used.add(name);
        byKey.set(key, { name, expression: locatorExpression(step), step });
    }
    return Array.from(byKey.values());
}
function locatorNameFor(step, plans) {
    const key = `${resolveLocatorKind(step)}|${(step.role || '').toLowerCase()}|${(step.target || '').trim().toLowerCase()}`;
    const direct = plans.find((p) => `${resolveLocatorKind(p.step)}|${(p.step.role || '').toLowerCase()}|${(p.step.target || '').trim().toLowerCase()}` === key);
    return direct ? direct.name : camel(step.target || 'element');
}
function escapeLiteral(value) {
    return (value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}
/* ── code templates ───────────────────────────────────────────────────────── */
function generatePageObject(className, featureLabel, steps) {
    const plans = planLocators(steps);
    const navigations = steps.filter((s) => s.type === 'navigate' && s.target?.trim());
    const defaultRoute = navigations[0]?.target?.trim() || '/';
    const locatorLines = plans.map((p) => `  readonly ${p.name}: Locator;`).join('\n');
    const ctorLines = plans.map((p) => `    this.${p.name} = ${p.expression};`).join('\n');
    const actions = [];
    actions.push([
        `  /** Entry point for the ${featureLabel} flow — route is overridable for deep links. */`,
        `  async goto(route: string = '${escapeLiteral(defaultRoute)}'): Promise<void> {`,
        `    await this.page.goto(route);`,
        `  }`,
    ].join('\n'));
    for (const step of steps) {
        if (step.type === 'navigate' || step.type === 'assert_url' || step.type === 'assert_visible' || step.type === 'assert_text') {
            continue; // assertions never live in a page object
        }
        const loc = locatorNameFor(step, plans);
        if (step.type === 'fill') {
            actions.push([
                `  async fill${pascal(step.target)}(value: string): Promise<void> {`,
                `    await this.${loc}.fill(value);`,
                `  }`,
            ].join('\n'));
        }
        else if (step.type === 'click') {
            actions.push([
                `  async click${pascal(step.target)}(): Promise<void> {`,
                `    await this.${loc}.click();`,
                `  }`,
            ].join('\n'));
        }
        else if (step.type === 'select') {
            actions.push([
                `  async select${pascal(step.target)}(value: string): Promise<void> {`,
                `    await this.${loc}.selectOption(value);`,
                `  }`,
            ].join('\n'));
        }
    }
    return [
        `import { Locator, Page } from '@playwright/test';`,
        ``,
        `/**`,
        ` * ${className} — ${featureLabel} flow.`,
        ` *`,
        ` * Generated deterministically by the PACC Flow & Impact Studio (no AI involved).`,
        ` * Contract: locators + atomic actions only. Every assertion lives in the spec file.`,
        ` */`,
        `export class ${className} {`,
        `  readonly page: Page;`,
        locatorLines ? `${locatorLines}` : `  // (no locators yet — add steps in the Flow Studio)`,
        ``,
        `  constructor(page: Page) {`,
        `    this.page = page;`,
        ctorLines ? `${ctorLines}` : `    // no locator wiring yet`,
        `  }`,
        ``,
        actions.join('\n\n'),
        `}`,
        ``,
    ].join('\n');
}
function generateSpec(className, pageObjectRelativePath, featureLabel, testTitle, tags, steps, navMethod = 'goto') {
    const plans = planLocators(steps);
    const varName = camel(className.replace(/Page$/, '')) || 'page1';
    const importPath = pageObjectRelativePath.replace(/\.(ts|tsx)$/, '').replace(/^\/+/, '');
    const importSpecifier = importPath.startsWith('.') ? importPath : `../${importPath}`;
    const navigations = steps.filter((s) => s.type === 'navigate' && s.target?.trim());
    const defaultRoute = navigations[0]?.target?.trim() || '/';
    const body = [];
    body.push(`    const ${varName} = new ${className}(page);`);
    let navigationSeen = false;
    for (const step of steps) {
        if (step.type === 'navigate') {
            const route = step.target?.trim() || '/';
            if (!navigationSeen && route === defaultRoute) {
                body.push(`    await ${varName}.${navMethod}();`);
            }
            else {
                body.push(`    await ${varName}.${navMethod}('${escapeLiteral(route)}');`);
            }
            navigationSeen = true;
        }
        else if (step.type === 'fill') {
            body.push(`    await ${varName}.fill${pascal(step.target)}('${escapeLiteral(step.value || '')}');`);
        }
        else if (step.type === 'click') {
            body.push(`    await ${varName}.click${pascal(step.target)}();`);
        }
        else if (step.type === 'select') {
            body.push(`    await ${varName}.select${pascal(step.target)}('${escapeLiteral(step.value || '')}');`);
        }
        else if (step.type === 'assert_visible') {
            body.push(`    await expect(${varName}.${locatorNameFor(step, plans)}).toBeVisible();`);
        }
        else if (step.type === 'assert_text') {
            body.push(`    await expect(${varName}.${locatorNameFor(step, plans)}).toContainText('${escapeLiteral(step.value || step.target)}');`);
        }
        else if (step.type === 'assert_url') {
            body.push(`    await expect(page).toHaveURL(/${escapeLiteral(step.value || step.target || '').replace(/\//g, '\\/')}/);`);
        }
    }
    if (body.length === 1)
        body.push('    // no steps defined yet');
    const tagOption = tags.length > 0 ? `, { tag: [${tags.map((t) => `'${t}'`).join(', ')}] }` : '';
    return [
        `import { test, expect } from '@playwright/test';`,
        `import { ${className} } from '${importSpecifier}';`,
        ``,
        `test.describe('${escapeLiteral(featureLabel)} flow', () => {`,
        `  test('${escapeLiteral(testTitle)}'${tagOption}, async ({ page }) => {`,
        body.join('\n'),
        `  });`,
        `});`,
        ``,
    ].join('\n');
}
/* ── engine ───────────────────────────────────────────────────────────────── */
const CHANGE_LABEL = {
    flow_modified: 'Flow modified',
    new_feature: 'New feature',
    defect_fix: 'Defect regression',
};
class DeterministicFlowEngine {
    /** Page objects available for auto-suggestion in the step table. */
    listPageObjects(projectId) {
        const scan = scanProject(projectId);
        return scan.pageObjects.map((p) => ({ relativePath: p.relativePath, className: p.className }));
    }
    listSpecFiles(projectId) {
        const scan = scanProject(projectId);
        return scan.specs.map((s) => ({ relativePath: s.relativePath, testCount: s.tests.length }));
    }
    /**
     * Dependency & symbol map → impacted page objects, specs, individual tests and the exact
     * `npx playwright test …` command. Pure string matching, zero model calls.
     */
    analyzeFlowImpact(request) {
        const scan = scanProject(request.projectId);
        const target = (request.targetRouteOrModule || '').trim();
        const affected = (request.affectedActionOrSelector || '').trim();
        const routeTarget = target.startsWith('/') ? target : null;
        const moduleKey = target.replace(/Page$/, '').toLowerCase();
        const notes = [];
        const affectedLower = affected.toLowerCase();
        const affectedWords = selectorWords(affected);
        const selectorKey = affected.replace(/[^a-z0-9]/gi, '').toLowerCase();
        const matchesPageObject = (po) => {
            const symbols = [];
            const reasons = [];
            const classKey = po.className.toLowerCase();
            const fileKey = path_1.default.basename(po.relativePath).replace(/\.(ts|tsx)$/, '').toLowerCase();
            if (classKey === target.toLowerCase() || classKey === moduleKey || fileKey === target.toLowerCase() || fileKey === moduleKey) {
                symbols.push(po.className);
                reasons.push(`class/file name matches "${target}"`);
            }
            for (const route of po.routes) {
                if (routeTarget && (route === routeTarget || route.startsWith(routeTarget))) {
                    symbols.push(route);
                    reasons.push(`navigates to ${route}`);
                }
                else if (!routeTarget && route.toLowerCase().includes(moduleKey)) {
                    symbols.push(route);
                    reasons.push(`navigates to ${route}`);
                }
            }
            for (const method of po.methods) {
                if (affectedLower && method.name.toLowerCase() === affectedLower) {
                    symbols.push(method.name);
                    reasons.push(`declares method ${method.name}()`);
                }
            }
            for (const loc of po.locators) {
                const haystack = `${loc.name} ${loc.args}`.replace(/[^a-z0-9]/gi, '').toLowerCase();
                const nameHit = affectedLower && loc.name.toLowerCase() === affectedLower;
                const exactHit = selectorKey.length >= 4 && haystack.includes(selectorKey);
                const selectorHit = selectorMatches(haystack, affectedWords);
                if (nameHit || exactHit || selectorHit) {
                    symbols.push(loc.name);
                    reasons.push(`declares locator ${loc.name} (${loc.factory}…) at line ${loc.line}`);
                }
            }
            return { matched: symbols.length > 0, symbols: Array.from(new Set(symbols)), reasons };
        };
        const impactedPageObjects = [];
        const matchedMethods = new Set();
        const matchedLocators = new Set();
        for (const po of scan.pageObjects) {
            const { matched, symbols, reasons } = matchesPageObject(po);
            if (!matched)
                continue;
            impactedPageObjects.push({
                relativePath: po.relativePath,
                className: po.className,
                line: po.line,
                matchedSymbols: symbols,
                routes: po.routes,
                reason: Array.from(new Set(reasons)).join('; '),
            });
            for (const method of po.methods) {
                if (affectedLower && method.name.toLowerCase() === affectedLower)
                    matchedMethods.add(method.name);
            }
            for (const loc of po.locators) {
                const haystack = `${loc.name} ${loc.args}`.replace(/[^a-z0-9]/gi, '').toLowerCase();
                if ((affectedLower && loc.name.toLowerCase() === affectedLower) ||
                    (selectorKey.length >= 4 && haystack.includes(selectorKey)) ||
                    selectorMatches(haystack, affectedWords)) {
                    matchedLocators.add(loc.name);
                }
            }
        }
        const impactedClassNames = new Set(impactedPageObjects.map((p) => p.className));
        const impactedSpecPaths = new Set();
        const impactedTests = [];
        for (const spec of scan.specs) {
            const importedPos = scan.pageObjects.filter((po) => specMatchesPageObject(spec, po));
            const importHit = importedPos.some((po) => impactedClassNames.has(po.className));
            const routeHit = routeTarget ? spec.routes.some((r) => r === routeTarget || r.startsWith(routeTarget)) : false;
            const methodHits = Array.from(matchedMethods).filter((name) => new RegExp(`\\.${name}\\s*\\(`).test(spec.source));
            if (!importHit && !routeHit && methodHits.length === 0)
                continue;
            impactedSpecPaths.add(spec.relativePath);
            for (const test of spec.tests) {
                const testHit = methodHits.some((name) => new RegExp(`\\.${name}\\s*\\(`).test(test.body));
                const reasonParts = [];
                if (importHit) {
                    reasonParts.push(`spec imports ${importedPos
                        .filter((po) => impactedClassNames.has(po.className))
                        .map((po) => po.className)
                        .filter((v, i, arr) => arr.indexOf(v) === i)
                        .join(', ')}`);
                }
                if (routeHit)
                    reasonParts.push(`navigates to ${routeTarget}`);
                if (testHit)
                    reasonParts.push(`calls ${methodHits.join(', ')}`);
                if (!importHit && !routeHit && !testHit)
                    continue;
                impactedTests.push({
                    relativePath: spec.relativePath,
                    testTitle: test.title,
                    line: test.line,
                    tags: test.tags,
                    reason: reasonParts.join('; '),
                });
            }
        }
        const recommendedSpecPaths = Array.from(impactedSpecPaths).sort();
        const recommendedTags = Array.from(new Set(impactedTests.flatMap((t) => t.tags))).sort();
        const recommendedCommand = recommendedSpecPaths.length
            ? `npx playwright test ${recommendedSpecPaths.join(' ')}`
            : recommendedTags.length
                ? `npx playwright test --grep "${recommendedTags.join('|')}"`
                : '';
        notes.push(`Scanned ${scan.summary.pageObjects} page object(s), ${scan.summary.specFiles} spec file(s), ${scan.summary.tests} test(s), ${scan.summary.routes} route(s).`);
        notes.push(`${CHANGE_LABEL[request.changeType]} on "${target}"${affected ? ` (symbol "${affected}")` : ''}.`);
        if (impactedPageObjects.length === 0)
            notes.push('No page object references this route/module/symbol — nothing to refactor on the POM side.');
        if (impactedTests.length === 0)
            notes.push('No spec reaches this route/module/symbol — consider adding coverage for the change.');
        if (matchedMethods.size)
            notes.push(`Method symbols matched: ${Array.from(matchedMethods).join(', ')}.`);
        if (matchedLocators.size)
            notes.push(`Locator symbols matched: ${Array.from(matchedLocators).join(', ')}.`);
        if (request.description?.trim())
            notes.push(`Notes: ${request.description.trim()}`);
        return {
            projectId: request.projectId,
            changeType: request.changeType,
            target,
            analyzedAt: new Date().toISOString(),
            impactedPageObjects,
            impactedTests,
            recommendedCommand,
            recommendedSpecPaths,
            recommendedTags,
            scanSummary: scan.summary,
            notes,
            deterministic: true,
        };
    }
    /** Structured step table → page object + spec (new files, or exact insert diffs). */
    generateScript(request) {
        const scan = scanProject(request.projectId);
        const featureName = (request.featureName || '').trim();
        if (!featureName)
            throw new Error('Feature name is required — e.g. "Checkout".');
        const featureLabel = pascal(featureName).replace(/Page$/, '');
        const className = /Page$/.test(pascal(featureName)) ? pascal(featureName) : `${pascal(featureName)}Page`;
        const testTitle = (request.testTitle || `${pascal(featureName)} flow works`).trim();
        const tags = (request.tags || []).map((t) => (t.startsWith('@') ? t : `@${t}`));
        const steps = request.steps.filter((s) => s.type === 'navigate' || s.type === 'assert_url' || (s.target || '').trim().length > 0);
        const warnings = [];
        if (!steps.some((s) => s.type === 'navigate')) {
            warnings.push('No Navigate step — the generated spec will not open a route. Add one for a runnable script.');
        }
        if (!steps.some((s) => s.type.startsWith('assert'))) {
            warnings.push('No assertion step — the generated spec would prove nothing. Add at least one Assert step.');
        }
        if (request.mode === 'new_script') {
            const pageObjectRel = `pages/${className}.ts`;
            const specRel = `tests/${kebab(featureName.replace(/Page$/, ''))}.spec.ts`;
            const existingPo = scan.pageObjects.find((p) => p.relativePath === pageObjectRel || p.className === className);
            if (existingPo)
                throw new Error(`${existingPo.relativePath} already exists — switch to "update existing" mode.`);
            const poCode = generatePageObject(className, featureLabel, steps);
            const specCode = generateSpec(className, pageObjectRel, featureLabel, testTitle, tags, steps);
            const files = [
                {
                    relativePath: pageObjectRel,
                    action: 'create',
                    originalCode: '',
                    proposedCode: poCode,
                    explanation: `New page object ${className}: locators + atomic actions, zero assertions.`,
                    unifiedDiff: (0, changeApplier_1.unifiedDiff)(pageObjectRel, '', poCode),
                },
                {
                    relativePath: specRel,
                    action: 'create',
                    originalCode: '',
                    proposedCode: specCode,
                    explanation: `New spec ${specRel}: calls ${className} methods and holds every expect() in the test body.`,
                    unifiedDiff: (0, changeApplier_1.unifiedDiff)(specRel, '', specCode),
                },
            ];
            return { mode: 'new_script', pageObjectClass: className, files, warnings, deterministic: true };
        }
        /* ── update_existing ───────────────────────────────────────────────── */
        const wantedPoPath = (request.pageObjectRelativePath || '').trim();
        const targetPo = (wantedPoPath ? scan.pageObjects.find((p) => p.relativePath === wantedPoPath) : undefined) ||
            scan.pageObjects.find((p) => p.className === className) ||
            (wantedPoPath ? scan.pageObjects.find((p) => p.relativePath.endsWith(wantedPoPath)) : undefined);
        if (!targetPo) {
            throw new Error(`Could not locate the target page object${request.pageObjectRelativePath ? ` (${request.pageObjectRelativePath})` : ` for ${className}`}. Pick one from the list or use "new script" mode.`);
        }
        const targetSpec = scan.specs.find((s) => request.specRelativePath && s.relativePath === request.specRelativePath) ||
            scan.specs.find((s) => specMatchesPageObject(s, targetPo));
        const source = targetPo.source;
        /** Locators already declared on the class — matched by property name AND by locator call. */
        const normalizeCall = (value) => value.replace(/[^a-z0-9]/gi, '').toLowerCase();
        const existingLocatorCalls = new Set(targetPo.locators.map((l) => normalizeCall(`${l.factory}(${l.args}`)));
        const newLocators = planLocators(steps).filter((p) => {
            if (targetPo.locators.some((l) => l.name === p.name))
                return false;
            // Same locator call already declared (regardless of the property name) → skip it.
            return !existingLocatorCalls.has(normalizeCall(p.expression.replace(/^this\.page\./, '')));
        });
        const newMethods = steps.filter((step) => step.type === 'fill' || step.type === 'click' || step.type === 'select');
        // Insert locator declarations right after the last `readonly … Locator;` line (or after the class opening).
        const classOpen = new RegExp(`export\\s+class\\s+${targetPo.className}[^\\{]*\\{`).exec(source);
        if (!classOpen)
            throw new Error(`Could not parse the class body of ${targetPo.relativePath}.`);
        const declLines = newLocators.map((p) => `  readonly ${p.name}: Locator;`).join('\n');
        const ctorInit = newLocators.map((p) => `    this.${p.name} = ${p.expression};`).join('\n');
        const methodBlocks = newMethods
            .map((step) => {
            const loc = locatorNameFor(step, planLocators(steps));
            if (step.type === 'fill') {
                return `  async fill${pascal(step.target)}(value: string): Promise<void> {\n    await this.${loc}.fill(value);\n  }`;
            }
            if (step.type === 'select') {
                return `  async select${pascal(step.target)}(value: string): Promise<void> {\n    await this.${loc}.selectOption(value);\n  }`;
            }
            return `  async click${pascal(step.target)}(): Promise<void> {\n    await this.${loc}.click();\n  }`;
        })
            .join('\n\n');
        const existingMethodNames = new Set(targetPo.methods.map((m) => m.name));
        const NAV_CANDIDATES = ['goto', 'open', 'visit', 'navigate', 'load'];
        const navMethod = NAV_CANDIDATES.find((name) => existingMethodNames.has(name)) || 'goto';
        const firstRoute = steps.find((step) => step.type === 'navigate' && step.target?.trim())?.target?.trim() || '/';
        const blocks = methodBlocks.split('\n\n');
        if (!NAV_CANDIDATES.some((name) => existingMethodNames.has(name))) {
            // The page object has no navigation entry point — add one so the generated spec can open the route.
            blocks.unshift(`  async goto(route: string = '${escapeLiteral(firstRoute)}'): Promise<void> {\n    await this.page.goto(route);\n  }`);
        }
        const freshMethods = blocks
            .filter((block) => {
            const name = /async\s+(\w+)\s*\(/.exec(block)?.[1];
            return name ? !existingMethodNames.has(name) : block.trim().length > 0;
        })
            .join('\n\n');
        // Build the modified POM deterministically.
        let poNext = source;
        const declRe = /(?:^|\n)[^\S\n]*(?:readonly\s+|private\s+|public\s+|protected\s+)?\w+\s*:\s*Locator;[ \t]*/g;
        let lastDeclEnd = -1;
        let declMatch;
        while ((declMatch = declRe.exec(poNext))) {
            lastDeclEnd = declMatch.index + declMatch[0].length;
        }
        if (newLocators.length > 0) {
            if (lastDeclEnd > 0) {
                const tail = poNext.slice(lastDeclEnd);
                poNext = `${poNext.slice(0, lastDeclEnd)}\n${declLines}${tail.startsWith('\n') ? '' : '\n'}${tail}`;
            }
            else {
                const openIdx = poNext.indexOf('{', classOpen.index);
                poNext = `${poNext.slice(0, openIdx + 1)}\n${declLines}${poNext.slice(openIdx + 1)}`;
            }
        }
        const ctorMatch = /constructor\s*\([^)]*\)\s*\{/.exec(poNext);
        if (ctorMatch && newLocators.length > 0) {
            const afterOpen = ctorMatch.index + ctorMatch[0].length;
            const pageAssign = /\n[^\S\n]*this\.page\s*=\s*\w+;[ \t]*/.exec(poNext.slice(afterOpen, afterOpen + 400));
            const insertAt = pageAssign ? afterOpen + pageAssign.index + pageAssign[0].length : afterOpen;
            poNext = `${poNext.slice(0, insertAt)}\n${ctorInit}${poNext.slice(insertAt)}`;
        }
        if (freshMethods) {
            const classEnd = poNext.lastIndexOf('}');
            poNext = `${poNext.slice(0, classEnd).trimEnd()}\n\n${freshMethods}\n${poNext.slice(classEnd)}`;
        }
        const files = [
            {
                relativePath: targetPo.relativePath,
                action: 'modify',
                originalCode: source,
                proposedCode: poNext,
                explanation: `Adds ${newLocators.length} locator(s) and ${freshMethods ? freshMethods.split('\n\n').length : 0} action method(s) to ${targetPo.className}. Assertions remain in the spec.`,
                unifiedDiff: (0, changeApplier_1.unifiedDiff)(targetPo.relativePath, source, poNext),
            },
        ];
        if (targetSpec) {
            const specNext = appendSpecTest(targetSpec, className, targetPo.relativePath, featureLabel, testTitle, tags, steps, navMethod);
            files.push({
                relativePath: targetSpec.relativePath,
                action: 'modify',
                originalCode: targetSpec.source,
                proposedCode: specNext,
                explanation: `Inserts a new test case "${testTitle}" inside the existing describe block.`,
                unifiedDiff: (0, changeApplier_1.unifiedDiff)(targetSpec.relativePath, targetSpec.source, specNext),
            });
        }
        else {
            const specRel = `tests/${kebab(featureName.replace(/Page$/, ''))}.spec.ts`;
            const specCode = generateSpec(className, targetPo.relativePath, featureLabel, testTitle, tags, steps, navMethod);
            files.push({
                relativePath: specRel,
                action: 'create',
                originalCode: '',
                proposedCode: specCode,
                explanation: `No spec imports ${targetPo.className} yet — a new spec is generated.`,
                unifiedDiff: (0, changeApplier_1.unifiedDiff)(specRel, '', specCode),
            });
            warnings.push(`No existing spec found for ${targetPo.className}; a new spec file was generated instead.`);
        }
        return { mode: 'update_existing', pageObjectClass: targetPo.className, files, warnings, deterministic: true };
    }
    /** Apply reviewed changes with `.pw-control-center-backups/` backup + manifest. */
    applyChanges(request) {
        const { root } = readProjectRoot(request.projectId);
        if (!request.files?.length)
            return { ok: false, message: 'Nothing to apply.', appliedFiles: [] };
        try {
            const outcome = (0, changeApplier_1.applyPlannedWrites)(root, 'flow-studio', request.files.map((f) => ({
                relativePath: f.relativePath,
                action: f.action,
                proposedCode: f.proposedCode,
                edits: f.edits,
            })));
            try {
                ArtifactRetentionService_1.artifactRetentionService.pruneProjectBackups(root);
            }
            catch (error) {
                console.warn('[Artifact Retention] Could not prune old project backups:', error?.message || error);
            }
            return {
                ok: true,
                message: `Applied ${outcome.appliedFiles.length} file(s) — backups in ${outcome.backupDir}`,
                appliedFiles: outcome.appliedFiles,
                backupDir: outcome.backupDir,
            };
        }
        catch (err) {
            return { ok: false, message: err?.message || String(err), appliedFiles: [] };
        }
    }
}
exports.DeterministicFlowEngine = DeterministicFlowEngine;
function appendSpecTest(spec, className, pageObjectRel, featureLabel, testTitle, tags, steps, navMethod = 'goto') {
    const generated = generateSpec(className, pageObjectRel, featureLabel, testTitle, tags, steps, navMethod);
    const start = generated.indexOf('  test(');
    const end = generated.lastIndexOf('  });');
    const block = start >= 0 && end > start ? generated.slice(start, end + '  });'.length) : '';
    if (!block)
        return spec.source;
    const source = spec.source;
    const lastDescribeClose = source.lastIndexOf('});');
    const hasDescribe = lastDescribeClose > 0 && /test\.describe\(/.test(source);
    if (hasDescribe) {
        const before = source.slice(0, lastDescribeClose).replace(/\s*$/, '\n');
        const after = source.slice(lastDescribeClose);
        return `${before}\n${block}\n${after}`;
    }
    // Flat spec (no describe wrapper) — append the block on its own describe.
    const poImport = pageObjectRel.replace(/\.(ts|tsx)$/, '');
    const importSpecifier = poImport.startsWith('.') ? poImport : `../${poImport}`;
    const needsImport = !new RegExp(`import\\s*\\{[^}]*\\b${className}\\b`).test(source);
    const withImport = needsImport
        ? `import { ${className} } from '${importSpecifier}';\n${source}`
        : source;
    return `${withImport.replace(/\s*$/, '\n\n')}test.describe('${escapeLiteral(featureLabel)}', () => {\n${block}\n});\n`;
}
exports.default = DeterministicFlowEngine;
