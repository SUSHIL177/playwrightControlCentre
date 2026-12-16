"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.HealingReportExportService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const zlib_1 = __importDefault(require("zlib"));
const url_1 = require("url");
const tenant_1 = require("../platform/tenant");
const pathSecurity_1 = require("../utils/pathSecurity");
const ArtifactRetentionService_1 = require("./ArtifactRetentionService");
const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_ZIP_ENTRIES = 50_000;
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
function numberValue(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}
function formatDuration(value) {
    const ms = numberValue(value);
    return ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 1000).toFixed(2)} s`;
}
function parseBrowsers(value) {
    if (Array.isArray(value))
        return value.map(String).join(', ') || '—';
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed.map(String).join(', ') || '—' : value;
        }
        catch {
            return value || '—';
        }
    }
    return '—';
}
function textValue(value) {
    return String(value ?? '').trim();
}
function jiraCaseFields(entry, output) {
    const failure = (output.failedTests || []).find((test) => textValue(test.title || test.testTitle) === entry.testTitle &&
        textValue(test.specFilePath || test.specFile || test.file_path) === entry.specFile);
    const evidenceFromRun = [failure?.error, failure?.errorMessage, failure?.stack, failure?.stackTrace]
        .map(textValue).filter(Boolean).join('\n');
    const exactEvidence = textValue(entry.exactEvidence) || evidenceFromRun || entry.applicationDefectDetails || entry.rootCause || 'No verbatim error text was recorded.';
    const subtype = textValue(entry.subtype) || textValue(entry.issueType) ||
        (entry.classification === 'application_defect' ? 'Application behavior regression' : 'Automation script issue');
    const expectedBehavior = textValue(entry.expectedBehavior) ||
        `The product should satisfy the behavior required by the failing Playwright test “${entry.testTitle}”.`;
    const actualBehavior = textValue(entry.actualBehavior) || textValue(entry.applicationDefectDetails) ||
        textValue(failure?.error || failure?.errorMessage) || 'The latest Playwright execution did not meet the expected behavior.';
    return { subtype, exactEvidence, expectedBehavior, actualBehavior };
}
function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer)
        crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let value = n;
        for (let bit = 0; bit < 8; bit += 1)
            value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        table[n] = value >>> 0;
    }
    return table;
})();
function dosDateTime(date) {
    const year = Math.max(1980, date.getFullYear());
    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
        day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    };
}
/** Writes a standards-compliant, UTF-8 ZIP using only Node built-ins. */
function writeZipFile(target, entries) {
    if (entries.length > MAX_ZIP_ENTRIES)
        throw new Error(`Healing report bundle contains too many files (${entries.length}).`);
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    let entryCount = 0;
    for (const entry of entries) {
        const name = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!name || name.split('/').some((part) => part === '..' || part === '.'))
            continue;
        const nameBytes = Buffer.from(name, 'utf8');
        const compressed = zlib_1.default.deflateRawSync(entry.content, { level: 6 });
        if (entry.content.length > 0xffffffff || compressed.length > 0xffffffff || offset > 0xffffffff) {
            throw new Error('Healing report bundle exceeds the ZIP32 size limit.');
        }
        const crc = crc32(entry.content);
        const stamp = dosDateTime(entry.modifiedAt);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6); // UTF-8 filenames
        local.writeUInt16LE(8, 8); // deflate
        local.writeUInt16LE(stamp.time, 10);
        local.writeUInt16LE(stamp.day, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(entry.content.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        local.writeUInt16LE(0, 28);
        localParts.push(local, nameBytes, compressed);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(stamp.time, 12);
        central.writeUInt16LE(stamp.day, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(entry.content.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        centralParts.push(central, nameBytes);
        entryCount += 1;
        offset += local.length + nameBytes.length + compressed.length;
    }
    const centralDirectory = Buffer.concat(centralParts);
    if (centralDirectory.length > 0xffffffff || offset > 0xffffffff)
        throw new Error('Healing report bundle exceeds the ZIP32 size limit.');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(entryCount, 8);
    end.writeUInt16LE(entryCount, 10);
    end.writeUInt32LE(centralDirectory.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    fs_1.default.writeFileSync(target, Buffer.concat([...localParts, centralDirectory, end]));
}
function safeReportId(id) {
    if (!SAFE_ID.test(id))
        throw new Error('Invalid healing report id.');
    return id;
}
/**
 * Creates an auditable PDF and a ZIP containing that PDF plus the archived Playwright report.
 * Electron uses a hidden BrowserWindow and Chromium's printToPDF; hosted Node mode uses a small
 * built-in PDF fallback so authenticated remote users still receive a downloadable artifact.
 */
class HealingReportExportService {
    reportDirectory(agentRunId) {
        const root = path_1.default.join((0, tenant_1.tenantDataRoot)(), 'healing-reports');
        const target = path_1.default.join(root, safeReportId(agentRunId));
        return (0, pathSecurity_1.assertPathWithinRoot)(root, target);
    }
    getArtifactPath(agentRunId, kind) {
        const runId = safeReportId(agentRunId);
        const directory = this.reportDirectory(runId);
        const manifestPath = path_1.default.join(directory, 'manifest.json');
        if (!fs_1.default.existsSync(manifestPath))
            throw new Error('Healing report artifacts are not available for this agent run.');
        let manifest = {};
        try {
            manifest = JSON.parse(fs_1.default.readFileSync(manifestPath, 'utf8'));
        }
        catch {
            throw new Error('Healing report manifest is unreadable.');
        }
        const fileName = kind === 'pdf' ? manifest.pdfFileName : manifest.bundleFileName;
        if (!fileName || path_1.default.basename(fileName) !== fileName)
            throw new Error('Healing report artifact is missing from its manifest.');
        const filePath = (0, pathSecurity_1.assertPathWithinRoot)(directory, path_1.default.join(directory, fileName));
        if (!fs_1.default.existsSync(filePath) || !fs_1.default.statSync(filePath).isFile())
            throw new Error('Healing report artifact was not found.');
        return filePath;
    }
    getExecutionHtmlReportPath(batchId) {
        const safeBatchId = safeReportId(batchId);
        const reportRoot = path_1.default.join((0, tenant_1.executionsRoot)(), safeBatchId, 'html-report');
        const index = (0, pathSecurity_1.assertPathWithinRoot)(reportRoot, path_1.default.join(reportRoot, 'index.html'));
        if (!fs_1.default.existsSync(index) || !fs_1.default.statSync(index).isFile())
            throw new Error('The archived Playwright HTML report is not available.');
        return index;
    }
    async generate(request) {
        const runId = safeReportId(request.agentRunId);
        const batchId = String(request.output.batchId || 'no-batch');
        const safeBatchId = safeReportId(batchId);
        const directory = this.reportDirectory(runId);
        (0, pathSecurity_1.ensureDirSync)(directory);
        const pdfFileName = `healing-analysis-${safeBatchId}.pdf`;
        const bundleFileName = `healing-bundle-${safeBatchId}.zip`;
        const pdfPath = (0, pathSecurity_1.assertPathWithinRoot)(directory, path_1.default.join(directory, pdfFileName));
        const bundlePath = (0, pathSecurity_1.assertPathWithinRoot)(directory, path_1.default.join(directory, bundleFileName));
        const batchHtmlDir = path_1.default.join((0, tenant_1.executionsRoot)(), safeBatchId, 'html-report');
        const htmlIndex = (0, pathSecurity_1.assertPathWithinRoot)(batchHtmlDir, path_1.default.join(batchHtmlDir, 'index.html'));
        const htmlReportAvailable = fs_1.default.existsSync(htmlIndex) && fs_1.default.statSync(htmlIndex).isFile();
        const htmlReportHref = htmlReportAvailable ? (0, url_1.pathToFileURL)(htmlIndex).href : '';
        const html = this.renderHtml(request, htmlReportHref, htmlReportAvailable);
        const pdf = await this.renderPdf(html, request, htmlReportHref);
        fs_1.default.writeFileSync(pdfPath, pdf);
        const entries = [
            { name: pdfFileName, content: fs_1.default.readFileSync(pdfPath), modifiedAt: new Date() },
            {
                name: 'jira-ready-defects.md',
                content: Buffer.from(this.renderJiraMarkdown(request, htmlReportHref, htmlReportAvailable), 'utf8'),
                modifiedAt: new Date(),
            },
        ];
        if (htmlReportAvailable) {
            this.collectReportFiles(batchHtmlDir, 'html-report', entries);
        }
        else {
            entries.push({
                name: 'html-report/REPORT_NOT_AVAILABLE.txt',
                content: Buffer.from('The latest execution did not contain an archived Playwright HTML report.', 'utf8'),
                modifiedAt: new Date(),
            });
        }
        writeZipFile(bundlePath, entries);
        const summary = {
            agentRunId: runId,
            batchId: safeBatchId,
            pdfFileName,
            bundleFileName,
            htmlReportAvailable,
            generatedAt: new Date().toISOString(),
        };
        const manifestPath = (0, pathSecurity_1.assertPathWithinRoot)(directory, path_1.default.join(directory, 'manifest.json'));
        fs_1.default.writeFileSync(manifestPath, JSON.stringify(summary, null, 2), 'utf8');
        try {
            ArtifactRetentionService_1.artifactRetentionService.pruneHealingReports();
        }
        catch (error) {
            console.warn('[Artifact Retention] Could not prune old healing reports:', error?.message || error);
        }
        return summary;
    }
    collectReportFiles(reportDir, archiveRoot, entries) {
        const walk = (directory, relative) => {
            let items;
            try {
                items = fs_1.default.readdirSync(directory, { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const item of items) {
                if (item.isSymbolicLink())
                    continue;
                const absolute = (0, pathSecurity_1.assertPathWithinRoot)(reportDir, path_1.default.join(directory, item.name));
                const rel = path_1.default.join(relative, item.name).replace(/\\/g, '/');
                if (item.isDirectory()) {
                    const stat = fs_1.default.statSync(absolute);
                    entries.push({ name: `${archiveRoot}/${rel}/`, content: Buffer.alloc(0), modifiedAt: stat.mtime });
                    if (entries.length > MAX_ZIP_ENTRIES)
                        throw new Error(`Playwright HTML report has more than ${MAX_ZIP_ENTRIES} files.`);
                    walk(absolute, rel);
                }
                else if (item.isFile()) {
                    const safe = (0, pathSecurity_1.assertPathWithinRoot)(reportDir, absolute);
                    const stat = fs_1.default.statSync(safe);
                    entries.push({ name: `${archiveRoot}/${rel}`, content: fs_1.default.readFileSync(safe), modifiedAt: stat.mtime });
                    if (entries.length > MAX_ZIP_ENTRIES)
                        throw new Error(`Playwright HTML report has more than ${MAX_ZIP_ENTRIES} files.`);
                }
            }
        };
        walk(reportDir, '');
    }
    renderHtml(request, htmlReportHref, htmlReportAvailable) {
        const output = request.output;
        const batch = request.batchMetadata || {};
        const batchId = escapeHtml(output.batchId || 'No execution batch');
        const cases = Array.isArray(output.cases) ? output.cases : [];
        const defects = cases.filter((entry) => entry.classification === 'application_defect');
        const validations = cases.filter((entry) => entry.classification === 'automation_script_issue');
        const startedAt = escapeHtml(batch.startedAt || batch.start_time || '—');
        const endTime = escapeHtml(batch.endedAt || batch.end_time || '—');
        const passCount = numberValue(batch.passed);
        const failedTests = Array.isArray(output.failedTests) ? output.failedTests : [];
        const failedCount = failedTests.length || numberValue(batch.failed) + numberValue(batch.timedOut);
        const failedTestRows = failedTests.length
            ? failedTests.map((test) => {
                const errorAndStack = [test.error || test.errorMessage, test.stack || test.stackTrace]
                    .map((value) => String(value || '').trim())
                    .filter(Boolean)
                    .join('\n');
                return `<tr><td>${escapeHtml(test.title)}</td><td>${escapeHtml(test.browser)}</td><td>${escapeHtml(formatDuration(test.duration))}</td><td>${escapeHtml(test.specFilePath)}</td><td><pre>${escapeHtml(errorAndStack)}</pre></td></tr>`;
            }).join('')
            : '<tr><td colspan="5" class="muted">No failed or timed-out tests were recorded for this batch.</td></tr>';
        const validationRows = validations.length
            ? validations
                .map((entry) => {
                const status = entry.validationStatus || 'NOT_RUN';
                const duration = formatDuration(entry.validationDurationMs);
                return `<tr><td>${escapeHtml(entry.testTitle)}</td><td>${escapeHtml(entry.issueType || 'other')}</td><td>${escapeHtml(entry.targetFile)}</td><td><span class="badge ${status === 'PASSED' ? 'pass' : status === 'FAILED_ROLLED_BACK' ? 'fail' : 'pending'}">${escapeHtml(status)}</span></td><td>${escapeHtml(duration)}</td><td><pre>${escapeHtml(entry.validationLog || '')}</pre></td></tr>`;
            })
                .join('')
            : '<tr><td colspan="6" class="muted">No automation patch required validation.</td></tr>';
        const diffs = cases
            .filter((entry) => entry.classification === 'automation_script_issue' && (entry.originalSnippet || entry.replacementSnippet))
            .map((entry) => `<article class="diff"><h3>${escapeHtml(entry.testTitle)} · ${escapeHtml(entry.issueType || 'other')} · ${escapeHtml(entry.targetFile)}</h3><div class="columns"><div><h4>Before</h4><pre>${escapeHtml(entry.originalSnippet)}</pre></div><div><h4>After</h4><pre>${escapeHtml(entry.replacementSnippet)}</pre></div></div><p>${escapeHtml(entry.explanation)}</p></article>`)
            .join('') || '<p class="muted">No code replacement was proposed.</p>';
        const htmlLink = htmlReportAvailable
            ? `<a class="button" href="${escapeHtml(htmlReportHref)}">Open the interactive Playwright HTML report</a>`
            : '<p class="muted">No archived Playwright HTML report was available for this batch.</p>';
        const jiraReadySection = ['application_defect', 'mixed'].includes(output.overallVerdict)
            ? `<h2>Jira-Ready Defect Summary</h2><div class="jira"><p><b>Execution batch:</b> ${batchId} · <b>Verdict:</b> ${escapeHtml(output.overallVerdict.replace(/_/g, ' '))}</p>${defects.map((entry) => {
                const fields = jiraCaseFields(entry, output);
                return `<article class="jira-case"><h3>${escapeHtml(entry.testTitle)} · ${escapeHtml(entry.classification.replace(/_/g, ' '))}</h3><p><b>Failing case:</b> ${escapeHtml(entry.specFile)}</p><p><b>Subtype:</b> ${escapeHtml(fields.subtype)}</p><p><b>Root cause:</b> ${escapeHtml(entry.rootCause || entry.applicationDefectDetails || 'Not determined from available evidence.')}</p><p><b>Exact evidence from the latest run:</b></p><pre>${escapeHtml(fields.exactEvidence)}</pre><p><b>Expected behavior:</b> ${escapeHtml(fields.expectedBehavior)}</p><p><b>Actual behavior:</b> ${escapeHtml(fields.actualBehavior)}</p></article>`;
            }).join('') || '<p class="muted">No classified failed cases were available.</p>'}${htmlReportAvailable
                ? `<p><b>Playwright HTML report:</b> <a href="${escapeHtml(htmlReportHref)}">${escapeHtml(htmlReportHref)}</a></p>`
                : '<p><b>Playwright HTML report:</b> unavailable in the execution archive.</p>'}</div>`
            : '';
        return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Healing Analysis — ${batchId}</title>
<style>
@page { size: A4; margin: 18mm 15mm; }
:root { font-family: Arial, Helvetica, sans-serif; color: #172033; background: #fff; }
body { margin: 0; font-size: 10pt; line-height: 1.45; }
header { border-bottom: 3px solid #2563eb; padding-bottom: 12px; margin-bottom: 18px; }
header .eyebrow { color: #2563eb; text-transform: uppercase; letter-spacing: .14em; font-size: 8pt; font-weight: bold; }
h1 { margin: 4px 0; font-size: 24pt; color: #0f172a; } h2 { margin: 22px 0 8px; color: #0f172a; font-size: 14pt; border-bottom: 1px solid #cbd5e1; padding-bottom: 5px; }
h3 { font-size: 10pt; margin: 0 0 7px; } h4 { margin: 0 0 5px; font-size: 8pt; text-transform: uppercase; color: #64748b; }
.summary { background: #eff6ff; border-left: 4px solid #2563eb; padding: 12px; border-radius: 5px; }
.metrics { display: grid; grid-template-columns: repeat(4,1fr); gap: 8px; }
.metric { border: 1px solid #cbd5e1; border-radius: 5px; padding: 9px; } .metric b { display: block; font-size: 15pt; color: #0f172a; }
.metric span { font-size: 8pt; color: #64748b; }
table { width: 100%; border-collapse: collapse; font-size: 8.5pt; } th,td { padding: 6px; border: 1px solid #cbd5e1; text-align: left; vertical-align: top; }
th { background: #f1f5f9; color: #334155; } pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #0f172a; color: #e2e8f0; padding: 8px; border-radius: 4px; font: 7.5pt/1.35 Consolas, monospace; max-height: 260px; }
.badge { font-weight: bold; padding: 3px 6px; border-radius: 99px; white-space: nowrap; } .pass { color: #047857; background: #d1fae5; } .fail { color: #b91c1c; background: #fee2e2; } .pending { color: #92400e; background: #fef3c7; }
.diff { page-break-inside: avoid; margin: 10px 0; border: 1px solid #cbd5e1; border-radius: 5px; padding: 9px; } .columns { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; } .columns pre { min-height: 70px; }
.alert { border: 1px solid #dc2626; border-left: 4px solid #dc2626; padding: 8px; margin: 7px 0; background: #fff7f7; } .muted { color: #64748b; }
.jira { border: 1px solid #f59e0b; border-left: 4px solid #d97706; padding: 10px; background: #fffbeb; } .jira-case { page-break-inside: avoid; margin: 9px 0; padding-top: 8px; border-top: 1px solid #fcd34d; } .jira-case pre { max-height: none; }
a.button { display: inline-block; padding: 8px 11px; border-radius: 4px; background: #2563eb; color: #fff; text-decoration: none; font-weight: bold; }
@media print { pre { max-height: none; } }
.footer { margin-top: 25px; padding-top: 8px; border-top: 1px solid #cbd5e1; color: #64748b; font-size: 8pt; }
</style></head><body>
<header><div class="eyebrow">Playwright Automation Control Center · Audit Report</div><h1>Healing Analysis</h1><div>Agent run ${escapeHtml(request.agentRunId)} · Execution batch ${batchId}</div></header>
<h2>Executive Summary</h2><div class="summary"><b>${escapeHtml(output.overallVerdict.replace(/_/g, ' ').toUpperCase())}</b><br>${escapeHtml(output.summary)}<br><span class="muted">Confidence: ${(numberValue(output.confidence) * 100).toFixed(0)}%</span></div>
<h2>Execution Batch Metrics</h2><div class="metrics"><div class="metric"><b>${numberValue(batch.totalTests)}</b><span>Total tests</span></div><div class="metric"><b>${passCount}</b><span>Passed</span></div><div class="metric"><b>${failedCount}</b><span>Failed / timed out</span></div><div class="metric"><b>${escapeHtml(formatDuration(batch.durationMs))}</b><span>Duration</span></div></div>
<table style="margin-top:8px"><tbody><tr><th>Started</th><td>${startedAt}</td><th>Finished</th><td>${endTime}</td></tr><tr><th>Status</th><td>${escapeHtml(batch.status || '—')}</td><th>Browsers</th><td>${escapeHtml(parseBrowsers(batch.browsers))}</td></tr><tr><th>Mode / environment</th><td colspan="3">${escapeHtml(batch.mode || '—')} / ${escapeHtml(batch.environment || '—')}</td></tr></tbody></table>
<h2>Latest-Batch Failed Tests</h2><table><thead><tr><th>Test</th><th>Browser</th><th>Duration</th><th>Spec</th><th>Error / stack</th></tr></thead><tbody>${failedTestRows}</tbody></table>
<h2>Application Defect Alerts</h2>${defects.map((entry) => `<div class="alert"><b>${escapeHtml(entry.testTitle)}</b> · ${escapeHtml(entry.specFile)}<br>${escapeHtml(entry.applicationDefectDetails || entry.rootCause)}</div>`).join('') || '<p class="muted">No application defects were identified.</p>'}
${jiraReadySection}
<h2>Validation Run Results</h2><table><thead><tr><th>Test</th><th>Forensic category</th><th>Target</th><th>Validation</th><th>Duration</th><th>Validation log</th></tr></thead><tbody>${validationRows}</tbody></table>
<h2>Side-by-Side Code Replaced Diffs</h2>${diffs}
<h2>Interactive Playwright Report</h2>${htmlLink}
<div class="footer">Generated ${escapeHtml(new Date().toISOString())} · PACC agent run ${escapeHtml(request.agentRunId)}</div>
</body></html>`;
    }
    /** Copy/pasteable Jira issue text, bundled next to the PDF and native Playwright report. */
    renderJiraMarkdown(request, htmlReportHref, htmlReportAvailable) {
        const batch = request.batchMetadata || {};
        const defects = (request.output.cases || []).filter((entry) => entry.classification === 'application_defect');
        const lines = [
            '# Jira-ready application defect summary',
            '',
            `PACC agent run: ${request.agentRunId}`,
            `Execution batch: ${request.output.batchId || 'Not available'}`,
            `Batch status: ${textValue(batch.status) || 'Not available'}`,
            `Environment: ${textValue(batch.environment) || 'Not available'}`,
            `Browsers: ${parseBrowsers(batch.browsers)}`,
            '',
            'Use one issue per application-defect case below. Fields are based on the latest execution evidence; priority/severity are intentionally left for product triage.',
        ];
        if (!defects.length) {
            lines.push('', 'No application-defect cases were identified for this run.');
        }
        for (const entry of defects) {
            const fields = jiraCaseFields(entry, request.output);
            const failure = (request.output.failedTests || []).find((test) => textValue(test.title || test.testTitle) === entry.testTitle &&
                textValue(test.specFilePath || test.specFile || test.file_path) === entry.specFile);
            const reproductionSteps = [
                `1. Open the project covered by execution batch “${request.output.batchId}”.`,
                `2. Open spec “${entry.specFile}” and run the test “${entry.testTitle}” in ${textValue(failure?.browser) || 'the recorded browser'}.`,
                '3. Compare the observed result with the expected behavior below.',
            ];
            lines.push('', `## Defect: ${fields.subtype} — ${entry.testTitle}`, '', `- **Issue type:** Bug`, `- **Subtype:** ${fields.subtype}`, `- **Priority / severity:** Set during product triage`, `- **Environment:** ${textValue(batch.environment) || 'Not available'}`, `- **Browser:** ${textValue(failure?.browser) || 'Not available'}`, `- **Execution batch:** ${request.output.batchId || 'Not available'}`, `- **Failing spec:** ${entry.specFile}`, `- **Root cause:** ${textValue(entry.rootCause || entry.applicationDefectDetails) || 'Not determined from available evidence.'}`, '', '### Reproduction steps', ...reproductionSteps, '', '### Expected behavior', fields.expectedBehavior, '', '### Actual behavior', fields.actualBehavior, '', '### Exact evidence from the latest run', '```text', fields.exactEvidence, '```', '', '### Test-code safety', 'Application Defect (Test Code Preserved) — no test source was patched or validated as a code fix.');
        }
        lines.push('', '### Related reports', htmlReportAvailable
            ? `Interactive Playwright HTML report (local PACC archive): ${htmlReportHref}`
            : 'Interactive Playwright HTML report: unavailable for this batch.', 'Attach the PDF analysis and the archived Playwright report from the PACC healing bundle when creating the Jira issue.', '');
        return lines.join('\n');
    }
    async renderPdf(html, request, htmlReportHref) {
        if (process.versions.electron) {
            const electron = await import('electron');
            if (electron.BrowserWindow) {
                const win = new electron.BrowserWindow({
                    show: false,
                    width: 1200,
                    height: 900,
                    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
                });
                try {
                    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
                    const data = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
                    return Buffer.from(data);
                }
                finally {
                    if (!win.isDestroyed())
                        win.close();
                }
            }
        }
        return this.renderFallbackPdf(request, htmlReportHref);
    }
    /** Minimal standards-compliant fallback used only by the plain-Node hosted service. */
    renderFallbackPdf(request, htmlReportHref) {
        const batch = request.batchMetadata || {};
        const output = request.output;
        const lines = [
            'PLAYWRIGHT AUTOMATION CONTROL CENTER',
            'HEALING ANALYSIS AUDIT REPORT',
            `Agent run: ${request.agentRunId}`,
            `Execution batch: ${output.batchId || 'No execution batch'}`,
            '',
            'EXECUTIVE SUMMARY',
            output.overallVerdict.replace(/_/g, ' ').toUpperCase(),
            output.summary,
            `Confidence: ${(numberValue(output.confidence) * 100).toFixed(0)}%`,
            '',
            'EXECUTION BATCH METRICS',
            `Status: ${String(batch.status || '—')} | Mode: ${String(batch.mode || '—')} | Environment: ${String(batch.environment || '—')}`,
            `Total: ${numberValue(batch.totalTests)} | Passed: ${numberValue(batch.passed)} | Failed: ${numberValue(batch.failed)} | Timed out: ${numberValue(batch.timedOut)}`,
            `Duration: ${formatDuration(batch.durationMs)} | Browsers: ${parseBrowsers(batch.browsers)}`,
            `Started: ${String(batch.startedAt || batch.start_time || '—')} | Ended: ${String(batch.endedAt || batch.end_time || '—')}`,
        ];
        const failedTests = Array.isArray(output.failedTests) ? output.failedTests : [];
        lines.push('', 'LATEST-BATCH FAILED TESTS');
        lines.push(...(failedTests.length ? failedTests.flatMap((test) => [
            `${String(test.title || '')} | ${String(test.browser || '')} | ${formatDuration(test.duration)} | ${String(test.specFilePath || '')}`,
            `Error: ${String(test.error || test.errorMessage || '')}`,
            `Stack: ${String(test.stack || test.stackTrace || '')}`,
        ]) : ['No failed or timed-out tests were recorded for this batch.']));
        lines.push('', 'APPLICATION DEFECT ALERTS');
        const defects = output.cases.filter((entry) => entry.classification === 'application_defect');
        lines.push(...(defects.length ? defects.flatMap((entry) => [`${entry.testTitle} (${entry.specFile})`, entry.applicationDefectDetails || entry.rootCause]) : ['No application defects were identified.']));
        if (output.overallVerdict === 'application_defect' || output.overallVerdict === 'mixed') {
            lines.push('', 'JIRA-READY DEFECT SUMMARY', `Execution batch: ${output.batchId}`, `Verdict: ${output.overallVerdict.replace(/_/g, ' ')}`);
            for (const entry of defects) {
                const fields = jiraCaseFields(entry, output);
                lines.push('', `Failing case: ${entry.testTitle} (${entry.specFile})`, `Classification: ${entry.classification}`, `Subtype: ${fields.subtype}`, `Root cause: ${entry.rootCause || entry.applicationDefectDetails || 'Not determined from available evidence.'}`, 'Exact evidence from latest run:', fields.exactEvidence, `Expected behavior: ${fields.expectedBehavior}`, `Actual behavior: ${fields.actualBehavior}`);
            }
            lines.push(htmlReportHref ? `Playwright HTML report link: ${htmlReportHref}` : 'Playwright HTML report link: unavailable');
        }
        lines.push('', 'VALIDATION RUN RESULTS');
        const automation = output.cases.filter((entry) => entry.classification === 'automation_script_issue');
        lines.push(...(automation.length ? automation.flatMap((entry) => [
            `${entry.testTitle} | ${entry.issueType || 'other'} | ${entry.targetFile} | ${entry.validationStatus || 'NOT_RUN'} | ${formatDuration(entry.validationDurationMs)}`,
            ...(entry.validationLog ? [entry.validationLog] : []),
        ]) : ['No automation patch required validation.']));
        lines.push('', 'SIDE-BY-SIDE CODE REPLACED DIFFS');
        for (const entry of automation) {
            lines.push(`${entry.targetFile} — ${entry.testTitle}`, 'BEFORE:', entry.originalSnippet, 'AFTER:', entry.replacementSnippet, `Reason: ${entry.explanation}`, '');
        }
        if (htmlReportHref)
            lines.push(`Interactive Playwright HTML report: ${htmlReportHref}`);
        else
            lines.push('Interactive Playwright HTML report: unavailable');
        return this.buildTextPdf(lines, htmlReportHref);
    }
    buildTextPdf(lines, clickableUrl) {
        const normalized = [];
        for (const line of lines) {
            const ascii = String(line ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '?');
            const wrapped = ascii.match(/.{1,105}(?:\s|$)|.{1,105}/g) || [''];
            normalized.push(...wrapped.map((part) => part.trimEnd()));
        }
        const pages = [];
        for (let i = 0; i < normalized.length; i += 48)
            pages.push(normalized.slice(i, i + 48));
        if (!pages.length)
            pages.push(['Healing analysis report']);
        const objects = [];
        const add = (content) => {
            objects.push(content);
            return objects.length;
        };
        const catalogId = add('');
        const pagesId = add('');
        const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
        const pageIds = [];
        pages.forEach((pageLines, pageIndex) => {
            const contentParts = ['BT', '/F1 9 Tf', '48 792 Td', '12 TL'];
            pageLines.forEach((line, lineIndex) => {
                if (pageIndex === 0 && lineIndex < 2)
                    contentParts.push(`${lineIndex === 0 ? '/F1 16 Tf' : '/F1 12 Tf'}`);
                contentParts.push(`(${line.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj`, 'T*');
                if (pageIndex === 0 && lineIndex < 2)
                    contentParts.push('/F1 9 Tf');
            });
            contentParts.push('ET');
            const stream = contentParts.join('\n');
            const contentId = add(`<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream`);
            const annots = pageIndex === 0 && clickableUrl ? ' /Annots [7 0 R]' : '';
            pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R${annots} >>`));
        });
        const linkId = add(clickableUrl
            ? `<< /Type /Annot /Subtype /Link /Rect [48 36 547 56] /Border [0 0 0] /A << /S /URI /URI (${clickableUrl.replace(/[\\()]/g, (c) => `\\${c}`)}) >> >>`
            : '<< /Type /Annot /Subtype /Link /Rect [0 0 0 0] /Border [0 0 0] >>');
        // Link annotation is always object 7: catalog, pages, font, then page/content pairs.
        if (linkId !== 7) {
            for (let i = 0; i < pageIds.length; i += 1) {
                const id = pageIds[i];
                objects[id - 1] = objects[id - 1].replace('/Annots [7 0 R]', `/Annots [${linkId} 0 R]`);
            }
        }
        objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
        objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
        let pdf = '%PDF-1.4\n';
        const offsets = [0];
        objects.forEach((object, index) => {
            offsets.push(Buffer.byteLength(pdf, 'ascii'));
            pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
        });
        const xrefOffset = Buffer.byteLength(pdf, 'ascii');
        pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
        for (let i = 1; i < offsets.length; i += 1)
            pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
        pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
        return Buffer.from(pdf, 'ascii');
    }
}
exports.HealingReportExportService = HealingReportExportService;
