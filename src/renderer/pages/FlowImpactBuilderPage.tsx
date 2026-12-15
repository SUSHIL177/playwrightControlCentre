import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileCode2,
  GitCompareArrows,
  Layers,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  FlowApplyResult,
  FlowChangeType,
  FlowGenerationResult,
  FlowImpactResult,
  FlowStep,
  FlowStepType,
  LocatorKind,
  ProjectConfig,
} from '@shared/types';

interface FlowImpactBuilderPageProps {
  project: ProjectConfig | null;
  isRunning?: boolean;
  onRunImpacted: (specPaths: string[]) => void;
  onRefreshData?: () => Promise<void>;
}

const CHANGE_TYPES: Array<{ id: FlowChangeType; label: string; hint: string }> = [
  { id: 'flow_modified', label: 'Flow modified', hint: 'Existing user journey changed' },
  { id: 'new_feature', label: 'New feature', hint: 'New capability to cover' },
  { id: 'defect_fix', label: 'Defect regression', hint: 'Bug fix that needs a guard' },
];

const STEP_TYPES: Array<{ id: FlowStepType; label: string }> = [
  { id: 'navigate', label: 'Navigate' },
  { id: 'fill', label: 'Fill Input' },
  { id: 'click', label: 'Click Element' },
  { id: 'select', label: 'Select Option' },
  { id: 'assert_visible', label: 'Assert Visible' },
  { id: 'assert_text', label: 'Assert Text' },
  { id: 'assert_url', label: 'Assert URL' },
];

const LOCATOR_KINDS: Array<{ id: LocatorKind; label: string }> = [
  { id: 'role', label: 'Role + name' },
  { id: 'testId', label: 'Test ID' },
  { id: 'label', label: 'Label' },
  { id: 'placeholder', label: 'Placeholder' },
  { id: 'text', label: 'Text' },
];

const ROLES = ['button', 'link', 'heading', 'textbox', 'combobox', 'checkbox', 'tab', 'menuitem'];

const newStep = (index: number, type: FlowStepType = 'click'): FlowStep => ({
  id: `step-${Date.now()}-${index}`,
  type,
  locatorKind: 'role',
  role: type === 'fill' || type === 'select' ? 'textbox' : 'button',
  target: '',
  value: '',
});

export const FlowImpactBuilderPage: React.FC<FlowImpactBuilderPageProps> = ({
  project,
  isRunning = false,
  onRunImpacted,
  onRefreshData,
}) => {
  /* ── impact analysis state ── */
  const [changeType, setChangeType] = useState<FlowChangeType>('flow_modified');
  const [target, setTarget] = useState('');
  const [affected, setAffected] = useState('');
  const [description, setDescription] = useState('');
  const [impact, setImpact] = useState<FlowImpactResult | null>(null);
  const [analyzing, setAnalyzing] = useState(false);

  /* ── generation state ── */
  const [mode, setMode] = useState<'new_script' | 'update_existing'>('new_script');
  const [featureName, setFeatureName] = useState('Checkout');
  const [testTitle, setTestTitle] = useState('Completes the flow');
  const [tagsInput, setTagsInput] = useState('@smoke');
  const [steps, setSteps] = useState<FlowStep[]>([
    { id: 'step-seed-1', type: 'navigate', target: '/', value: '' },
    { id: 'step-seed-2', type: 'click', locatorKind: 'role', role: 'button', target: '', value: '' },
  ]);
  const [pageObjects, setPageObjects] = useState<Array<{ relativePath: string; className: string }>>([]);
  const [specFiles, setSpecFiles] = useState<Array<{ relativePath: string; testCount: number }>>([]);
  const [targetPoPath, setTargetPoPath] = useState('');
  const [targetSpecPath, setTargetSpecPath] = useState('');
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<FlowGenerationResult | null>(null);
  const [activeFile, setActiveFile] = useState(0);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<FlowApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    Promise.all([window.pwControlCenter.flowListPageObjects(project.id), window.pwControlCenter.flowListSpecFiles(project.id)])
      .then(([pos, specs]) => {
        if (cancelled) return;
        setPageObjects(pos);
        setSpecFiles(specs);
        if (!targetPoPath && pos[0]) setTargetPoPath(pos[0].relativePath);
        if (!targetSpecPath && specs[0]) setTargetSpecPath(specs[0].relativePath);
      })
      .catch((err) => setError(err?.message || 'Could not read the project source map.'));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  const tags = useMemo(
    () =>
      tagsInput
        .split(/[,\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => (t.startsWith('@') ? t : `@${t}`)),
    [tagsInput]
  );

  const analyze = async () => {
    if (!project) return;
    if (!target.trim()) {
      setError('Enter the route (e.g. /checkout) or the module/Page Object (e.g. PaymentPage) that changed.');
      return;
    }
    setAnalyzing(true);
    setError(null);
    try {
      const res = await window.pwControlCenter.flowAnalyzeImpact({
        projectId: project.id,
        changeType,
        targetRouteOrModule: target.trim(),
        affectedActionOrSelector: affected.trim(),
        description: description.trim(),
      });
      setImpact(res);
    } catch (err: any) {
      setError(err?.message || 'Impact analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const generate = async () => {
    if (!project) return;
    setGenerating(true);
    setError(null);
    setApplyResult(null);
    try {
      const res = await window.pwControlCenter.flowGenerateScript({
        projectId: project.id,
        mode,
        featureName,
        testTitle,
        tags,
        steps: steps.map((s) => ({ ...s, target: s.target.trim() })),
        pageObjectRelativePath: mode === 'update_existing' ? targetPoPath : undefined,
        specRelativePath: mode === 'update_existing' ? targetSpecPath : undefined,
      });
      setResult(res);
      setActiveFile(0);
    } catch (err: any) {
      setError(err?.message || 'Script generation failed.');
      setResult(null);
    } finally {
      setGenerating(false);
    }
  };

  const apply = async () => {
    if (!project || !result) return;
    setApplying(true);
    setError(null);
    try {
      const res = await window.pwControlCenter.flowApplyChanges({
        projectId: project.id,
        files: result.files.map((f) => ({
          relativePath: f.relativePath,
          action: f.action,
          proposedCode: f.proposedCode,
        })),
      });
      setApplyResult(res);
      if (res.ok) {
        await onRefreshData?.();
        const [pos, specs] = await Promise.all([
          window.pwControlCenter.flowListPageObjects(project.id),
          window.pwControlCenter.flowListSpecFiles(project.id),
        ]);
        setPageObjects(pos);
        setSpecFiles(specs);
      }
    } catch (err: any) {
      setError(err?.message || 'Applying the changes failed.');
    } finally {
      setApplying(false);
    }
  };

  const patchStep = (id: string, patch: Partial<FlowStep>) =>
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  if (!project) {
    return (
      <div className="p-8 text-center text-slate-400 text-sm">
        Import a local Playwright project in <strong className="text-sky-400">Project Configuration</strong> to analyze flows.
      </div>
    );
  }

  const file = result?.files[activeFile] ?? null;

  return (
    <div className="p-6 space-y-5">
      {/* ── header ── */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <GitCompareArrows className="w-5 h-5 text-emerald-400" /> Flow &amp; Impact Studio
          </h1>
          <p className="text-xs text-slate-400 mt-0.5 max-w-3xl">
            Structured-flow impact analysis and strictly-layered POM generation for <span className="text-sky-300 font-mono">{project.name}</span>.
            Every result is derived from your project's own TypeScript — identical input produces identical output.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-[10px] font-bold uppercase tracking-[0.16em]">
          <ShieldCheck className="w-3.5 h-3.5" /> Zero-AI · deterministic
        </span>
      </div>

      {error && (
        <div className="px-4 py-2 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" /> {error}
        </div>
      )}

      {/* ── 1. impact analysis ── */}
      <section className="bg-pw-panel border border-pw-border rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-sky-400" />
          <h2 className="text-sm font-bold text-white">1 · Deterministic impact analysis</h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
          <label className="text-[11px] text-slate-400 space-y-1">
            Change type
            <select
              value={changeType}
              onChange={(e) => setChangeType(e.target.value as FlowChangeType)}
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
            >
              {CHANGE_TYPES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[11px] text-slate-400 space-y-1">
            Route or module
            <input
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="/checkout or PaymentPage"
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white font-mono"
            />
          </label>
          <label className="text-[11px] text-slate-400 space-y-1">
            Affected action / selector
            <input
              value={affected}
              onChange={(e) => setAffected(e.target.value)}
              placeholder="submitOrder or button[name=&quot;Pay Now&quot;]"
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white font-mono"
            />
          </label>
          <label className="text-[11px] text-slate-400 space-y-1">
            Notes (documentation only)
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="PR summary / ticket note"
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={analyze}
            disabled={analyzing}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2"
          >
            {analyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {analyzing ? 'Scanning project…' : 'Analyze Impact'}
          </button>
          {impact && (
            <button
              data-testid="run-impacted-tests"
              onClick={() => onRunImpacted(impact.recommendedSpecPaths)}
              disabled={impact.recommendedSpecPaths.length === 0 || isRunning}
              title={impact.recommendedSpecPaths.length === 0 ? 'No impacted spec files were found' : impact.recommendedCommand}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center gap-2"
            >
              <Play className="w-4 h-4 fill-current" />
              {isRunning ? 'Run in progress…' : `Run Impacted Tests Now (${impact.recommendedSpecPaths.length})`}
            </button>
          )}
        </div>

        {impact && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2 text-[10px] font-mono">
              {[
                ['page objects', impact.scanSummary.pageObjects],
                ['spec files', impact.scanSummary.specFiles],
                ['tests', impact.scanSummary.tests],
                ['routes', impact.scanSummary.routes],
                ['symbols', impact.scanSummary.symbols],
              ].map(([label, value]) => (
                <span key={String(label)} className="px-2 py-1 rounded bg-slate-800 text-slate-300">
                  {label}: <span className="text-sky-300">{value}</span>
                </span>
              ))}
              <span className="px-2 py-1 rounded bg-slate-800 text-slate-300">
                change: <span className="text-amber-300">{impact.changeType}</span>
              </span>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <div className="bg-pw-navy border border-pw-border rounded-lg p-3 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-sky-300">
                  Impacted page objects ({impact.impactedPageObjects.length})
                </div>
                {impact.impactedPageObjects.length === 0 ? (
                  <p className="text-[11px] text-slate-500">No page object matches this route/module/symbol.</p>
                ) : (
                  impact.impactedPageObjects.map((po) => (
                    <div key={po.relativePath} className="text-[11px] border border-pw-border/60 rounded p-2 bg-black/20">
                      <div className="font-mono text-slate-200">
                        {po.relativePath}:<span className="text-amber-300">{po.line}</span>
                      </div>
                      <div className="text-slate-400 mt-0.5">
                        <span className="text-emerald-300">{po.className}</span> — {po.reason}
                      </div>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {po.matchedSymbols.map((sym) => (
                          <code key={sym} className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-sky-300">
                            {sym}
                          </code>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="bg-pw-navy border border-pw-border rounded-lg p-3 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                  Impacted tests ({impact.impactedTests.length})
                </div>
                {impact.impactedTests.length === 0 ? (
                  <p className="text-[11px] text-slate-500">No spec reaches this route/module/symbol — consider adding coverage.</p>
                ) : (
                  impact.impactedTests.map((test) => (
                    <div key={`${test.relativePath}-${test.line}`} className="text-[11px] border border-pw-border/60 rounded p-2 bg-black/20">
                      <div className="text-slate-200">{test.testTitle}</div>
                      <div className="font-mono text-slate-500 mt-0.5">
                        {test.relativePath}:{test.line}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        {test.tags.map((tag) => (
                          <span key={tag} className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-[10px] text-indigo-300">
                            {tag}
                          </span>
                        ))}
                        <span className="text-slate-500 text-[10px]">{test.reason}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="bg-black/40 border border-pw-border rounded-lg p-3 space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Recommended targeted run</div>
              <code className="block font-mono text-[11px] text-emerald-300 break-all">
                {impact.recommendedCommand || '— nothing to run (no impacted specs) —'}
              </code>
              <ul className="text-[10px] text-slate-500 space-y-0.5 pt-1">
                {impact.notes.map((note) => (
                  <li key={note}>• {note}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>

      {/* ── 2. step builder ── */}
      <section className="bg-pw-panel border border-pw-border rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Wand2 className="w-4 h-4 text-emerald-400" />
          <h2 className="text-sm font-bold text-white">2 · Structured step builder</h2>
          <span className="text-[10px] text-slate-500">no code, no prompts — every row maps to one deterministic statement</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          <label className="text-[11px] text-slate-400 space-y-1">
            Mode
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as 'new_script' | 'update_existing')}
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
            >
              <option value="new_script">New script (POM + spec)</option>
              <option value="update_existing">Update existing POM + spec</option>
            </select>
          </label>
          <label className="text-[11px] text-slate-400 space-y-1">
            Feature name
            <input
              value={featureName}
              onChange={(e) => setFeatureName(e.target.value)}
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
            />
          </label>
          <label className="text-[11px] text-slate-400 space-y-1">
            Test title
            <input
              value={testTitle}
              onChange={(e) => setTestTitle(e.target.value)}
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
            />
          </label>
          <label className="text-[11px] text-slate-400 space-y-1">
            Tags
            <input
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="@smoke @regression"
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
            />
          </label>
          {mode === 'update_existing' ? (
            <label className="text-[11px] text-slate-400 space-y-1">
              Target page object
              <select
                value={targetPoPath}
                onChange={(e) => setTargetPoPath(e.target.value)}
                className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white font-mono"
              >
                <option value="">auto-detect from feature name</option>
                {pageObjects.map((po) => (
                  <option key={po.relativePath} value={po.relativePath}>
                    {po.relativePath} · {po.className}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="text-[11px] text-slate-500 flex items-end pb-2">
              generates <span className="text-sky-300 font-mono mx-1">pages/&lt;Feature&gt;Page.ts</span> +
              <span className="text-sky-300 font-mono mx-1">tests/&lt;feature&gt;.spec.ts</span>
            </div>
          )}
        </div>

        {mode === 'update_existing' && (
          <label className="text-[11px] text-slate-400 space-y-1 block">
            Target spec (optional — defaults to the first spec importing that page object)
            <select
              value={targetSpecPath}
              onChange={(e) => setTargetSpecPath(e.target.value)}
              className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white font-mono"
            >
              <option value="">auto-detect</option>
              {specFiles.map((spec) => (
                <option key={spec.relativePath} value={spec.relativePath}>
                  {spec.relativePath} ({spec.testCount} tests)
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="overflow-x-auto border border-pw-border rounded-lg">
          <table className="w-full text-[11px]">
            <thead className="bg-pw-slate text-slate-400 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="text-left px-2 py-2 w-8">#</th>
                <th className="text-left px-2 py-2">Step type</th>
                <th className="text-left px-2 py-2">Locator</th>
                <th className="text-left px-2 py-2">Target name / label / testId</th>
                <th className="text-left px-2 py-2">Input / expected value</th>
                <th className="text-left px-2 py-2">Page object class</th>
                <th className="px-2 py-2 w-8" />
              </tr>
            </thead>
            <tbody>
              {steps.map((step, index) => {
                const needsLocator = step.type !== 'navigate' && step.type !== 'assert_url';
                return (
                  <tr key={step.id} className="border-t border-pw-border/60">
                    <td className="px-2 py-1.5 text-slate-500">{index + 1}</td>
                    <td className="px-2 py-1.5">
                      <select
                        value={step.type}
                        onChange={(e) => patchStep(step.id, { type: e.target.value as FlowStepType })}
                        className="bg-pw-navy border border-pw-border rounded px-1.5 py-1 text-[11px] text-white"
                      >
                        {STEP_TYPES.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1.5">
                      {needsLocator ? (
                        <div className="flex items-center gap-1">
                          <select
                            value={step.locatorKind || 'testId'}
                            onChange={(e) => patchStep(step.id, { locatorKind: e.target.value as LocatorKind })}
                            className="bg-pw-navy border border-pw-border rounded px-1.5 py-1 text-[11px] text-white"
                          >
                            {LOCATOR_KINDS.map((k) => (
                              <option key={k.id} value={k.id}>
                                {k.label}
                              </option>
                            ))}
                          </select>
                          {(step.locatorKind || 'testId') === 'role' && (
                            <select
                              value={step.role || 'button'}
                              onChange={(e) => patchStep(step.id, { role: e.target.value })}
                              className="bg-pw-navy border border-pw-border rounded px-1.5 py-1 text-[11px] text-white"
                            >
                              {ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-600">route</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={step.target}
                        onChange={(e) => patchStep(step.id, { target: e.target.value })}
                        placeholder={step.type === 'navigate' ? '/checkout' : step.type === 'assert_url' ? '/thank-you' : 'Pay Now'}
                        className="w-full bg-pw-navy border border-pw-border rounded px-1.5 py-1 text-[11px] text-white font-mono"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={step.value || ''}
                        onChange={(e) => patchStep(step.id, { value: e.target.value })}
                        placeholder={step.type === 'fill' ? 'qa@example.com' : step.type === 'assert_text' ? 'Order confirmed' : ''}
                        className="w-full bg-pw-navy border border-pw-border rounded px-1.5 py-1 text-[11px] text-white font-mono"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={(step.pageObjectClass || '')}
                        onChange={(e) => patchStep(step.id, { pageObjectClass: e.target.value })}
                        list="flow-po-classes"
                        placeholder={mode === 'update_existing' ? 'auto' : `${featureName}Page`}
                        className="w-full bg-pw-navy border border-pw-border rounded px-1.5 py-1 text-[11px] text-white font-mono"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <button
                        onClick={() => setSteps((prev) => prev.filter((s) => s.id !== step.id))}
                        title="Remove step"
                        className="p-1 rounded text-rose-400 hover:bg-rose-500/15"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <datalist id="flow-po-classes">
          {pageObjects.map((po) => (
            <option key={po.className} value={po.className} />
          ))}
        </datalist>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setSteps((prev) => [...prev, newStep(prev.length)])}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Add step
          </button>
          <button
            onClick={generate}
            disabled={generating || !featureName.trim()}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCode2 className="w-4 h-4" />}
            {generating ? 'Generating…' : mode === 'new_script' ? 'Generate POM + Spec' : 'Generate Update Diff'}
          </button>
        </div>
      </section>

      {/* ── 3. generated files ── */}
      {result && (
        <section className="bg-pw-panel border border-pw-border rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-bold text-white">3 · Review &amp; apply</h2>
              <span className="text-[10px] text-slate-500">
                class <span className="text-sky-300 font-mono">{result.pageObjectClass}</span>
              </span>
            </div>
            <button
              onClick={apply}
              disabled={applying || result.files.length === 0}
              className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2"
            >
              {applying ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              Apply Changes to Project
            </button>
          </div>

          {result.warnings.length > 0 && (
            <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/40 text-amber-300 text-[11px] space-y-0.5">
              {result.warnings.map((w) => (
                <div key={w}>• {w}</div>
              ))}
            </div>
          )}

          {applyResult && (
            <div
              className={`px-3 py-2 rounded-lg text-[11px] border ${
                applyResult.ok
                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
            >
              {applyResult.message}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {result.files.map((f, index) => (
              <button
                key={f.relativePath}
                onClick={() => setActiveFile(index)}
                className={`px-2.5 py-1.5 rounded text-[11px] font-mono border ${
                  index === activeFile
                    ? 'bg-sky-500/15 border-sky-500 text-sky-200'
                    : 'bg-slate-800 border-pw-border text-slate-300 hover:text-white'
                }`}
              >
                {f.relativePath}
                <span className="ml-1.5 text-[9px] uppercase text-slate-500">{f.action}</span>
              </button>
            ))}
          </div>

          {file && (
            <div className="space-y-2">
              <p className="text-[11px] text-slate-400">{file.explanation}</p>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">
                    {file.action === 'create' ? 'Current (file does not exist)' : 'Current file'}
                  </div>
                  <pre className="bg-black/50 border border-pw-border rounded-lg p-3 text-[10px] leading-relaxed text-slate-400 font-mono overflow-auto max-h-[320px]">
                    {file.originalCode || '// (new file)'}
                  </pre>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-emerald-400 mb-1">Proposed</div>
                  <pre className="bg-black/50 border border-emerald-500/30 rounded-lg p-3 text-[10px] leading-relaxed text-emerald-200 font-mono overflow-auto max-h-[320px]">
                    {file.proposedCode}
                  </pre>
                </div>
              </div>
              <details className="bg-black/40 border border-pw-border rounded-lg p-3">
                <summary className="text-[10px] uppercase tracking-wider text-slate-400 cursor-pointer">
                  Unified diff ({file.action})
                </summary>
                <pre className="mt-2 text-[10px] leading-relaxed font-mono overflow-auto max-h-[320px]">
                  {file.unifiedDiff.split('\n').map((line, i) => (
                    <div
                      key={`${i}-${line.slice(0, 8)}`}
                      className={
                        line.startsWith('+')
                          ? 'text-emerald-300'
                          : line.startsWith('-')
                          ? 'text-rose-300'
                          : line.startsWith('@@')
                          ? 'text-sky-300'
                          : 'text-slate-500'
                      }
                    >
                      {line || ' '}
                    </div>
                  ))}
                </pre>
              </details>
            </div>
          )}

          <p className="text-[10px] text-slate-500 flex items-center gap-1.5">
            <ArrowRight className="w-3 h-3" />
            Applying writes the reviewed files with a timestamped backup in
            <code className="font-mono text-slate-400">.pw-control-center-backups/</code>
            (manifest included) — instant rollback from disk.
          </p>
        </section>
      )}
    </div>
  );
};

export default FlowImpactBuilderPage;
