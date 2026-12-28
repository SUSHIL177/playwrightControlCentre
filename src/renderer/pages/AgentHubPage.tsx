import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  Workflow,
  XCircle,
} from 'lucide-react';
import {
  AgentConfigsPayload,
  AgentContract,
  AgentDecisionResult,
  AgentHealingCase,
  AgentHealingOutput,
  AgentHubState,
  AgentMissionStageId,
  AgentMissionStageSnapshot,
  AgentPipelineStageId,
  AgentPipelineStageSnapshot,
  AgentPipelineStageStatus,
  AgentProgressEvent,
  AgentStreamEvent,
  AgentProvider,
  AgentRole,
  AgentResolvedConfig,
  AgentRunResult,
  ProjectConfig,
} from '@shared/types';
import { AI_PROVIDER_LABELS, canonicalAiProvider } from '@shared/aiProviders';
import { AiProfileSwitcher } from '../components/AiProfileSwitcher';

interface AgentHubPageProps {
  project: ProjectConfig | null;
  isRunning?: boolean;
  onRefreshData?: () => Promise<void>;
  /** Jump to Settings → AI Provider (the engine every agent inherits from). */
  onOpenSettings?: () => void;
}

const ROLE_ORDER: AgentRole[] = ['explorer', 'analyst', 'planner', 'generator', 'reviewer', 'triager', 'healer', 'optimizer'];

const WORKFLOW_PRESETS: Array<{ id: string; label: string; roles: AgentRole[]; hint: string }> = [
  {
    id: 'feature',
    label: 'New feature pipeline',
    roles: ['explorer', 'planner', 'generator', 'reviewer'],
    hint: 'Explorer → Planner → Generator → Reviewer',
  },
  {
    id: 'regression',
    label: 'Failure recovery pipeline',
    roles: ['triager', 'healer', 'reviewer'],
    hint: 'Triager → Healer → Reviewer (latest execution only)',
  },
  {
    id: 'audit',
    label: 'Change impact pipeline',
    roles: ['analyst', 'planner', 'optimizer'],
    hint: 'Analyst → Planner → Optimizer',
  },
];

const PROVIDERS: AgentProvider[] = ['heuristic_offline', 'gemini', 'openai-compatible', 'ollama'];

const FALLBACK_MODELS: Record<AgentProvider, string[]> = {
  heuristic_offline: ['deterministic-project-analysis'],
  gemini: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  // Any model id the configured gateway serves (OpenRouter brings its own catalogue).
  'openai-compatible': ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-4', 'llama-3.3-70b-versatile'],
  ollama: ['qwen2.5-coder:14b', 'llama3.1:8b'],
};

const statusTone = (status: AgentRunResult['status']): string => {
  switch (status) {
    case 'applied':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
    case 'awaiting_approval':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/40';
    case 'rejected':
    case 'failed':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
    case 'cancelled':
      return 'bg-slate-700/60 text-slate-300 border-slate-500/50';
    case 'running':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
    case 'queued':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/40';
    case 'interrupted':
      return 'bg-slate-700/60 text-slate-300 border-slate-500/50';
    default:
      return 'bg-slate-700/40 text-slate-300 border-pw-border';
  }
};

const PIPELINE_STAGE_LABELS: Array<{ id: AgentPipelineStageId; title: string }> = [
  { id: 'grounding', title: 'Grounding' },
  { id: 'reasoning', title: 'Reasoning' },
  { id: 'self_critique', title: 'Self-Critique' },
  { id: 'verification', title: 'Verification' },
  { id: 'report', title: 'Report' },
];

const MISSION_STAGE_LABELS: Array<{ id: AgentMissionStageId; title: string }> = [
  { id: 'inspect', title: 'Inspect latest batch & source' },
  { id: 'diagnose', title: 'AI diagnosis & patch synthesis' },
  { id: 'patch', title: 'Backup and patch' },
  { id: 'validate', title: 'Isolated Playwright validation' },
  { id: 'report', title: 'PDF / HTML reports' },
];

const isActiveAgentRun = (run?: AgentRunResult | null): boolean => run?.status === 'queued' || run?.status === 'running';

const durationLabel = (durationMs?: number): string => {
  if (!Number.isFinite(durationMs)) return '—';
  const ms = Math.max(0, Number(durationMs));
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
};

const stageTone = (status: AgentMissionStageSnapshot['status']): string => {
  switch (status) {
    case 'completed': return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200';
    case 'running': return 'border-amber-500/40 bg-amber-500/10 text-amber-200';
    case 'failed': return 'border-rose-500/40 bg-rose-500/10 text-rose-200';
    case 'cancelled': return 'border-slate-500/40 bg-slate-500/10 text-slate-300';
    case 'skipped': return 'border-slate-600/40 bg-slate-800/50 text-slate-400';
    default: return 'border-pw-border bg-black/20 text-slate-400';
  }
};

interface HealingResultCardProps {
  output: AgentHealingOutput;
  runId: string;
  actionBusy: 'pdf' | 'bundle' | 'html' | null;
  notice: string;
  onDownload: (kind: 'pdf' | 'bundle') => void;
  onOpenHtml: (batchId: string) => void;
}

const isAgentHealingOutput = (value: unknown): value is AgentHealingOutput => {
  if (!value || typeof value !== 'object') return false;
  const output = value as Partial<AgentHealingOutput>;
  return (
    typeof output.batchId === 'string' &&
    ['automation_healed', 'application_defect', 'mixed'].includes(String(output.overallVerdict)) &&
    typeof output.summary === 'string' &&
    typeof output.confidence === 'number' &&
    Array.isArray(output.cases) &&
    output.cases.every((entry) => entry && typeof entry.testTitle === 'string' && typeof entry.specFile === 'string' &&
      ['automation_script_issue', 'application_defect'].includes(entry.classification))
  );
};

const HealingResultCard: React.FC<HealingResultCardProps> = ({ output, runId, actionBusy, notice, onDownload, onOpenHtml }) => {
  const artifacts = output.reportArtifacts;
  return (
    <section className="rounded-xl border border-indigo-500/40 bg-indigo-950/25 p-3 space-y-3" data-testid="healing-result-card" data-run-id={runId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-200">Healing &amp; Validation Result</h3>
          <p className="mt-1 text-[11px] text-slate-300">{output.summary}</p>
        </div>
        <span className="rounded-full border border-indigo-400/40 bg-indigo-500/15 px-2 py-1 text-[9px] font-bold uppercase text-indigo-200">
          {output.overallVerdict.replace(/_/g, ' ')} · {Math.round(output.confidence * 100)}%
        </span>
      </div>

      {output.cases.length === 0 ? (
        <div className="rounded-lg border border-pw-border bg-black/30 p-2 text-[11px] text-slate-400" data-testid="healing-empty-cases">
          {output.failedTests?.length
            ? 'No automated patch was produced. The latest-batch failure evidence is included in the report; no project files were changed.'
            : 'Latest execution passed (0 failures to heal). No project files were changed.'}
        </div>
      ) : (
        <div className="space-y-2">
          {output.cases.map((entry, index) => {
            const defect = entry.classification === 'application_defect';
            const updated = entry.codeUpdatedInProject === true && entry.validationStatus === 'PASSED';
            const rolledBack = entry.validationStatus === 'FAILED_ROLLED_BACK';
            const badge = defect
              ? 'Application Defect (Test Code Preserved)'
              : updated
              ? 'Automation Healed & Updated'
              : rolledBack
              ? 'Automation Patch Rolled Back'
              : 'Automation Script Issue';
            const badgeTone = defect
              ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
              : updated
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
              : rolledBack
              ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
              : 'border-slate-500/40 bg-slate-700/50 text-slate-200';
            const validationText = entry.validationStatus === 'PASSED'
              ? `Validated: Passed in ${((entry.validationDurationMs || 0) / 1000).toFixed(2)}s`
              : rolledBack
              ? `Rolled Back · validation failed in ${((entry.validationDurationMs || 0) / 1000).toFixed(2)}s`
              : defect
              ? 'Not run — Application Defect (Test Code Preserved)'
              : 'Not validated — patch was not applied';
            return (
              <article key={`${entry.specFile}-${entry.testTitle}-${index}`} className="rounded-lg border border-pw-border bg-black/25 p-3 space-y-2" data-testid="healing-case">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-white">{entry.testTitle}</div>
                    <div className="mt-0.5 text-[10px] font-mono text-slate-500">{entry.specFile}</div>
                  </div>
                  <span className={`rounded-full border px-2 py-1 text-[9px] font-bold ${badgeTone}`} data-testid="healing-classification-badge">
                    {badge}
                  </span>
                </div>
                <div className={`text-[10px] font-semibold ${entry.validationStatus === 'PASSED' ? 'text-emerald-300' : rolledBack ? 'text-amber-300' : defect ? 'text-rose-300' : 'text-slate-400'}`} data-testid="healing-validation-status">
                  {validationText}
                </div>
                {!defect && entry.issueType && (
                  <div className="inline-flex rounded border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-sky-200" data-testid="healing-automation-issue-type">
                    Automation forensic category · {entry.issueType.replace(/_/g, ' ')}
                  </div>
                )}
                <p className="text-[10px] text-slate-300"><span className="text-slate-500">Root cause:</span> {entry.rootCause}</p>
                {defect ? (
                  <div className="space-y-2 rounded border border-rose-500/35 bg-rose-950/25 p-2 text-[10px] text-rose-200" data-testid="healing-application-defect">
                    <p><strong>Application Defect (Test Code Preserved).</strong> {entry.applicationDefectDetails || entry.rootCause}</p>
                    {entry.subtype && <p><span className="font-semibold text-rose-100">Subtype:</span> {entry.subtype}</p>}
                    {entry.expectedBehavior && <p><span className="font-semibold text-rose-100">Expected behavior:</span> {entry.expectedBehavior}</p>}
                    {entry.actualBehavior && <p><span className="font-semibold text-rose-100">Actual behavior:</span> {entry.actualBehavior}</p>}
                    {entry.exactEvidence && (
                      <details className="rounded border border-rose-500/25 bg-black/25 p-2" data-testid="healing-exact-evidence">
                        <summary className="cursor-pointer font-semibold text-rose-100">Exact evidence from latest run</summary>
                        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[9px] text-slate-200">{entry.exactEvidence}</pre>
                      </details>
                    )}
                  </div>
                ) : (
                  <>
                    {updated && (
                      <div className="rounded border border-emerald-500/30 bg-emerald-950/20 px-2 py-1.5 text-[10px] text-emerald-200" data-testid="healing-updated-path">
                        Updated project file: <code className="font-mono">{entry.targetFile}</code>
                      </div>
                    )}
                    {!updated && entry.targetFile && <div className="text-[10px] text-slate-400">Attempted target: <code className="font-mono">{entry.targetFile}</code></div>}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2" data-testid="healing-code-diff">
                      <div><div className="mb-1 text-[9px] uppercase tracking-wider text-rose-300">Before</div><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-rose-500/20 bg-black/50 p-2 text-[10px] font-mono text-slate-300">{entry.originalSnippet || '(empty)'}</pre></div>
                      <div><div className="mb-1 text-[9px] uppercase tracking-wider text-emerald-300">After</div><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-emerald-500/20 bg-black/50 p-2 text-[10px] font-mono text-slate-200">{entry.replacementSnippet || '(empty)'}</pre></div>
                    </div>
                    <p className="text-[10px] text-slate-400">{entry.explanation}</p>
                  </>
                )}
                {entry.validationLog && (rolledBack || entry.validationStatus === 'NOT_APPLIED') && (
                  <details className="rounded border border-amber-500/25 bg-black/30 p-2" data-testid="healing-validation-log">
                    <summary className="cursor-pointer text-[10px] font-semibold text-amber-200">Validation / rollback log</summary>
                    <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[9px] text-slate-300">{entry.validationLog}</pre>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      )}

      {output.reportError && <div className="rounded border border-rose-500/40 bg-rose-950/30 p-2 text-[10px] text-rose-200">Report generation failed: {output.reportError}</div>}
      <div className="flex flex-wrap gap-2 border-t border-indigo-500/20 pt-3">
        <button type="button" onClick={() => onDownload('pdf')} disabled={!artifacts || actionBusy !== null} data-testid="healing-download-pdf" className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-[10px] font-bold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40">
          {actionBusy === 'pdf' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          Download PDF Analysis
        </button>
        <button type="button" onClick={() => onDownload('bundle')} disabled={!artifacts || actionBusy !== null} data-testid="healing-download-bundle" className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-3 py-2 text-[10px] font-bold text-indigo-100 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40">
          {actionBusy === 'bundle' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileArchive className="h-3.5 w-3.5" />}
          Download PDF + HTML Report (.zip)
        </button>
        <button type="button" onClick={() => onOpenHtml(output.batchId)} disabled={!artifacts?.htmlReportAvailable || actionBusy !== null} data-testid="healing-open-html" className="inline-flex items-center gap-1.5 rounded-lg border border-pw-border bg-slate-800 px-3 py-2 text-[10px] font-bold text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40">
          {actionBusy === 'html' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />}
          Open HTML Report
        </button>
        {!artifacts && !output.reportError && <span className="self-center text-[10px] text-slate-500">Preparing PDF and HTML bundle…</span>}
        {notice && <span className="self-center text-[10px] text-emerald-300" role="status">{notice}</span>}
      </div>
    </section>
  );
};

interface AgentRunControlProps {
  runId: string;
  run: AgentRunResult | null;
  live: boolean;
  elapsedMs: number;
  stages: AgentPipelineStageSnapshot[];
  progress: AgentProgressEvent[];
  streams: AgentStreamEvent[];
  abortBusy: boolean;
  onStop: () => void;
}

const AgentRunControl: React.FC<AgentRunControlProps> = ({ runId, run, live, elapsedMs, stages, progress, streams, abortBusy, onStop }) => {
  const runEvents = progress.filter((event) => event.runId === runId);
  const runStreams = streams.filter((event) => event.runId === runId);
  const latestStream = runStreams.at(-1);
  const activeAttempt = latestStream?.attempt;
  const activeRole = latestStream?.role;
  const activePipelineStage = latestStream?.pipelineStageId;
  const currentStream = activeRole
    ? runStreams.filter((event) => event.role === activeRole && event.attempt === activeAttempt && event.pipelineStageId === activePipelineStage)
    : [];
  const currentText = currentStream.slice(-250).map((event) => event.chunk).join('');
  const latestStatus = [...runEvents].reverse().find((event) => event.phase === 'response' && !event.outputStream);
  const latestRoleEvent = [...runEvents].reverse().find((event) => event.phase === 'start' || event.phase === 'response');
  const roleLabel = latestStream?.role || latestRoleEvent?.role || run?.steps.find((step) => step.status === 'running')?.role;
  const status = run?.runId === runId ? run.status : live ? 'running' : 'queued';
  const tokenCount = latestStream?.tokenCount ?? 0;
  const elapsedStream = latestStream?.elapsedMs;
  const providerModel = latestStream ? `${latestStream.provider} / ${latestStream.model}` : '';

  return (
    <section
      className="bg-pw-panel border border-indigo-500/45 rounded-xl p-4 space-y-4 shadow-lg shadow-indigo-950/20"
      data-testid="agent-run-control"
      data-run-id={runId}
      tabIndex={-1}
      aria-label="Active agent run stream and pipeline stages"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Activity className={`w-4 h-4 text-indigo-300 ${live ? 'animate-pulse' : ''}`} /> Active Run Stream
          </h2>
          <p className="mt-1 text-[10px] font-mono text-slate-500 truncate">{runId} · {run?.roles.join(' → ') || roleLabel || 'agent'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-1 rounded border text-[9px] uppercase font-bold ${statusTone(status)}`}>{String(status).replace(/_/g, ' ')}</span>
          <span className="inline-flex items-center gap-1.5 rounded border border-pw-border bg-black/25 px-2.5 py-1 text-[10px] text-slate-200" data-testid="agent-run-timer">
            <Clock className="w-3 h-3 text-sky-300" /> {durationLabel(elapsedMs)} elapsed
          </span>
          <span className="rounded border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[10px] font-mono text-sky-100" data-testid="agent-run-token-count">
            ~{tokenCount} tokens
          </span>
          {live && (
            <button
              type="button"
              onClick={onStop}
              disabled={abortBusy}
              data-testid="agent-stop-run"
              className="inline-flex items-center gap-2 rounded-lg border border-rose-400/70 bg-rose-600 px-4 py-2 text-[11px] font-extrabold uppercase tracking-wide text-white shadow-md shadow-rose-950/40 hover:bg-rose-500 disabled:cursor-wait disabled:opacity-60"
            >
              {abortBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Square className="w-3.5 h-3.5 fill-current" />}
              {abortBusy ? 'Stopping…' : 'Stop Run'}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-2" data-testid="agent-pipeline-stepper">
        {PIPELINE_STAGE_LABELS.map((stage, index) => {
          const snapshot = stages.find((item) => item.id === stage.id) || { id: stage.id, status: 'pending' as const };
          return (
            <div key={stage.id} className={`min-w-0 rounded-lg border p-2.5 space-y-1.5 ${stageTone(snapshot.status)}`} data-testid={`agent-pipeline-stage-${stage.id}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9px] uppercase tracking-wider opacity-70">Stage {index + 1}</span>
                <span className="text-[9px] font-bold uppercase">{snapshot.status}</span>
              </div>
              <div className="text-[11px] leading-snug font-semibold">{stage.title}</div>
              <div className="text-[9px] font-mono opacity-80">{durationLabel(snapshot.durationMs)}</div>
              {snapshot.message && <div className="text-[9px] leading-snug opacity-80 line-clamp-2" title={snapshot.message}>{snapshot.message}</div>}
            </div>
          );
        })}
      </div>

      <section className="min-w-0 rounded-xl border border-sky-500/25 bg-black/25 overflow-hidden" data-testid="agent-run-stream">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pw-border bg-slate-900/60 px-3 py-2">
          <h3 className="text-[10px] font-bold uppercase tracking-wider text-sky-200 flex items-center gap-1.5">
            <Bot className="w-3.5 h-3.5" /> {roleLabel ? `${roleLabel} · ${activePipelineStage?.replace('_', ' ') || 'live output'}` : 'Live output'}
          </h3>
          <div className="flex items-center gap-2 text-[9px] font-mono text-slate-400">
            {providerModel && <span>{providerModel}</span>}
            {elapsedStream !== undefined && <span>stream {durationLabel(elapsedStream)}</span>}
          </div>
        </div>
        <pre className="max-h-80 min-h-36 overflow-auto whitespace-pre-wrap break-words p-3 text-[10px] leading-relaxed text-slate-200 font-mono" data-testid="agent-run-stream-output">
          {currentText || latestStatus?.message || (live ? 'Grounding project evidence… waiting for the first streamed response.' : 'No streamed response was recorded for this run.')}
        </pre>
        <div className="flex items-center justify-between gap-2 border-t border-pw-border px-3 py-1.5 text-[9px] text-slate-500">
          <span>{runEvents.length} progress event(s)</span>
          <span>{latestStream ? `${latestStream.role} · attempt ${latestStream.attempt}` : 'Waiting for model stream'}</span>
        </div>
      </section>
    </section>
  );
};

interface AgentMissionControlProps {
  runId: string;
  run: AgentRunResult | null;
  live: boolean;
  elapsedMs: number;
  provider: string;
  model: string;
  tokenCount: number;
  stages: AgentMissionStageSnapshot[];
  progress: AgentProgressEvent[];
  streams: AgentStreamEvent[];
  abortBusy: boolean;
  onAbort: () => void;
  actionBusy: 'pdf' | 'bundle' | 'html' | null;
  notice: string;
  onDownload: (kind: 'pdf' | 'bundle') => void;
  onOpenHtml: (batchId: string) => void;
}

const AgentMissionControl: React.FC<AgentMissionControlProps> = ({
  runId,
  run,
  live,
  elapsedMs,
  provider,
  model,
  tokenCount,
  stages,
  progress,
  streams,
  abortBusy,
  onAbort,
  actionBusy,
  notice,
  onDownload,
  onOpenHtml,
}) => {
  const healerStep = run?.runId === runId ? run.steps.find((step) => step.role === 'healer') : null;
  const healingOutput = healerStep && isAgentHealingOutput(healerStep.output) ? healerStep.output : null;
  const healerStreams = streams.filter((event) => event.runId === runId && event.role === 'healer');
  const currentAttempt = healerStreams.at(-1)?.attempt;
  const currentAttemptStreams = healerStreams.filter((event) => event.attempt === currentAttempt);
  const aiText = currentAttemptStreams.slice(-250).map((event) => event.chunk).join('');
  const aiStatusLines = progress
    .filter((event) => event.runId === runId && event.role === 'healer' && event.phase === 'response' && !event.outputStream)
    .slice(-10);
  const validationLines = progress
    .filter((event) => event.runId === runId && event.stageId === 'validate')
    .slice(-60);
  const defects = healingOutput?.cases.filter((entry) => entry.classification === 'application_defect') ?? [];
  const status = run?.runId === runId ? run.status : live ? 'running' : 'completed';

  return (
    <section className="bg-pw-panel border border-indigo-500/35 rounded-xl p-4 space-y-4" data-testid="agent-mission-control" data-run-id={runId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-indigo-300" /> Mission Control
          </h2>
          <p className="mt-1 text-[10px] font-mono text-slate-500">{runId} · healer forensic run</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-1 rounded border text-[9px] uppercase font-bold ${statusTone(status)}`}>{status.replace(/_/g, ' ')}</span>
          <span className="inline-flex items-center gap-1.5 rounded border border-pw-border bg-black/25 px-2.5 py-1 text-[10px] text-slate-200" data-testid="agent-mission-timer">
            <Clock className="w-3 h-3 text-sky-300" /> {durationLabel(elapsedMs)} total
          </span>
          {live && (
            <button
              type="button"
              onClick={onAbort}
              disabled={abortBusy}
              data-testid="agent-abort-run"
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-1.5 text-[10px] font-bold text-rose-100 hover:bg-rose-500/25 disabled:opacity-50"
            >
              {abortBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Square className="w-3 h-3 fill-current" />}
              {abortBusy ? 'Stop requested…' : 'Stop run'}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-2" data-testid="agent-mission-stepper">
        {MISSION_STAGE_LABELS.map((stage, index) => {
          const snapshot = stages.find((item) => item.id === stage.id) || { id: stage.id, status: 'pending' as const };
          return (
            <div key={stage.id} className={`min-w-0 rounded-lg border p-2.5 space-y-1.5 ${stageTone(snapshot.status)}`} data-testid={`agent-mission-stage-${stage.id}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9px] uppercase tracking-wider opacity-70">Stage {index + 1}</span>
                <span className="text-[9px] font-bold uppercase">{snapshot.status}</span>
              </div>
              <div className="text-[10px] leading-snug font-semibold">{stage.title}</div>
              <div className="text-[9px] font-mono opacity-80">{durationLabel(snapshot.durationMs)}</div>
              {snapshot.message && <div className="text-[9px] leading-snug opacity-80 line-clamp-2" title={snapshot.message}>{snapshot.message}</div>}
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <section className="min-w-0 rounded-xl border border-sky-500/25 bg-black/25 overflow-hidden" data-testid="agent-live-ai-pane">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pw-border bg-slate-900/60 px-3 py-2">
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-sky-200 flex items-center gap-1.5"><Bot className="w-3.5 h-3.5" /> Live AI diagnosis</h3>
            <div className="flex flex-wrap items-center gap-2 text-[9px] font-mono text-slate-400">
              <span>{provider || 'provider pending'} / {model || 'model pending'}</span>
              <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-sky-200">~{tokenCount} tokens</span>
            </div>
          </div>
          <pre className="max-h-72 min-h-44 overflow-auto whitespace-pre-wrap break-words p-3 text-[10px] leading-relaxed text-slate-200 font-mono" data-testid="agent-live-ai-output">
            {aiText || aiStatusLines.map((event) => `› ${event.message}`).join('\n') || 'Waiting for model output…'}
          </pre>
          <div className="flex items-center gap-1.5 border-t border-pw-border px-3 py-1.5 text-[9px] text-slate-500">
            <Clock className="w-3 h-3" /> stream elapsed {durationLabel(healerStreams.at(-1)?.elapsedMs)}
          </div>
        </section>

        <section className="min-w-0 rounded-xl border border-amber-500/25 bg-black/25 overflow-hidden" data-testid="agent-live-validation-pane">
          <div className="flex items-center justify-between gap-2 border-b border-pw-border bg-slate-900/60 px-3 py-2">
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-amber-200 flex items-center gap-1.5"><Terminal className="w-3.5 h-3.5" /> Playwright validation · stdout / stderr</h3>
            {stages.find((stage) => stage.id === 'validate')?.status === 'running' && <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-300" />}
          </div>
          <div className="max-h-72 min-h-44 overflow-auto p-2 space-y-1 font-mono text-[9px]" data-testid="agent-live-validation-output">
            {validationLines.length ? validationLines.map((event, index) => (
              <div key={`${event.timestamp}-${index}`} className="flex gap-2 whitespace-pre-wrap break-words">
                <span className={event.outputStream === 'stderr' ? 'shrink-0 text-rose-300' : 'shrink-0 text-emerald-300'}>{event.outputStream ? `[${event.outputStream}]` : '›'}</span>
                <span className="text-slate-300">{event.message}</span>
              </div>
            )) : <div className="p-2 text-slate-500">Waiting for isolated validation output…</div>}
          </div>
        </section>
      </div>

      {defects.length > 0 && (
        <div className="rounded-lg border border-rose-500/45 bg-rose-950/30 p-3 space-y-1" data-testid="agent-mission-application-defects">
          <div className="flex items-center gap-2 text-[11px] font-bold text-rose-200"><AlertTriangle className="w-4 h-4" /> Application Defect (Test Code Preserved)</div>
          {defects.map((entry) => <div key={`${entry.specFile}-${entry.testTitle}`} className="text-[10px] text-rose-100">{entry.testTitle}: {entry.applicationDefectDetails || entry.rootCause}</div>)}
        </div>
      )}

      {healingOutput && (
        <HealingResultCard
          output={healingOutput}
          runId={runId}
          actionBusy={actionBusy}
          notice={notice}
          onDownload={onDownload}
          onOpenHtml={onOpenHtml}
        />
      )}
    </section>
  );
};

export const AgentHubPage: React.FC<AgentHubPageProps> = ({ project, onRefreshData, onOpenSettings }) => {
  const [state, setState] = useState<AgentHubState | null>(null);
  const [selectedRole, setSelectedRole] = useState<AgentRole | null>(null);
  const [openContractRole, setOpenContractRole] = useState<AgentRole | null>(null);
  const [activeContract, setActiveContract] = useState<AgentContract | null>(null);
  const [contractLoading, setContractLoading] = useState(false);
  const contractRequestId = useRef(0);
  const [contractDraft, setContractDraft] = useState('');
  const [contractDirty, setContractDirty] = useState(false);
  const [savingContract, setSavingContract] = useState(false);
  const [resettingContract, setResettingContract] = useState(false);
  const [upgradingContracts, setUpgradingContracts] = useState(false);
  const [contractUpgradeNotice, setContractUpgradeNotice] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  /** Global engine + resolved per-role configs (inheritance applied). */
  const [agentConfigs, setAgentConfigs] = useState<AgentConfigsPayload | null>(null);
  /** Models available for the override selector (fetched from the global gateway). */
  const [overrideModels, setOverrideModels] = useState<string[]>([]);
  /** True while a role's Model Override is set to a free-text value. */
  const [customModelRole, setCustomModelRole] = useState<AgentRole | null>(null);

  const [mode, setMode] = useState<'single' | 'chain'>('single');
  const [singleRole, setSingleRole] = useState<AgentRole>('reviewer');
  const [presetId, setPresetId] = useState('feature');
  const [taskInput, setTaskInput] = useState('');
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState<AgentRunResult | null>(null);
  const [progress, setProgress] = useState<AgentProgressEvent[]>([]);
  const [streamEvents, setStreamEvents] = useState<AgentStreamEvent[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const runControlRef = useRef<HTMLDivElement | null>(null);
  const [missionRunId, setMissionRunId] = useState<string | null>(null);
  const [missionNow, setMissionNow] = useState(Date.now());
  const [abortBusy, setAbortBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [decision, setDecision] = useState<AgentDecisionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<{ stepIndex: number; fileIndex: number } | null>(null);
  const [healingReportAction, setHealingReportAction] = useState<'pdf' | 'bundle' | 'html' | null>(null);
  const [healingReportNotice, setHealingReportNotice] = useState('');

  const openContract = async (role: AgentRole, forceReload = false) => {
    if (!project) return;
    if (!forceReload && openContractRole === role && activeContract) return;
    if (forceReload && contractDirty) return;

    const requestId = ++contractRequestId.current;
    setSelectedRole(role);
    setOpenContractRole(role);
    setActiveContract(null);
    setContractDraft('');
    setContractDirty(false);
    setContractLoading(true);
    setError(null);
    try {
      const contract = await window.pwControlCenter.getAgentContract(project.id, role);
      if (requestId !== contractRequestId.current) return;
      setActiveContract(contract);
      setContractDraft(contract.markdown);
    } catch (err: any) {
      if (requestId === contractRequestId.current) setError(err?.message || 'Could not load the selected agent contract.');
    } finally {
      if (requestId === contractRequestId.current) setContractLoading(false);
    }
  };

  const hideContract = () => {
    if (contractDirty && !window.confirm('Discard unsaved changes to this agent contract?')) return;
    contractRequestId.current += 1;
    setOpenContractRole(null);
    setActiveContract(null);
    setContractDraft('');
    setContractDirty(false);
    setContractLoading(false);
  };

  const load = async (includeOpenContract = true) => {
    if (!project) return;
    setError(null);
    try {
      const hub = await window.pwControlCenter.getAgentHub(project.id);
      setState(hub);
      setAgentConfigs({ globalAi: hub.globalAi, configs: hub.configs });
      // Model choices for the per-agent override selector come from the inherited gateway.
      if (typeof window.pwControlCenter.listProviderModels === 'function' && hub.globalAi?.provider) {
        window.pwControlCenter
          .listProviderModels(hub.globalAi.provider, hub.globalAi.baseUrl)
          .then((catalog) => setOverrideModels((catalog?.models || []).map((m) => m.id)))
          .catch(() => setOverrideModels([]));
      }
      if (includeOpenContract && openContractRole && !contractDirty) {
        await openContract(openContractRole, true);
      }
      if (hub.runs[0] && !run) {
        const latestRun = hub.runs[0];
        setRun(latestRun);
        activeRunIdRef.current = latestRun.runId;
        setActiveRunId(latestRun.runId);
        setRunning(isActiveAgentRun(latestRun));
        setMissionRunId(latestRun.roles.includes('healer') ? latestRun.runId : null);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not load the agent hub for this project.');
    }
  };

  useEffect(() => {
    contractRequestId.current += 1;
    setSelectedRole(null);
    setOpenContractRole(null);
    setActiveContract(null);
    setContractDraft('');
    setContractDirty(false);
    setContractLoading(false);
    activeRunIdRef.current = null;
    setActiveRunId(null);
    setMissionRunId(null);
    setRun(null);
    setRunning(false);
    setProgress([]);
    setStreamEvents([]);
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  useEffect(() => {
    if (typeof window.pwControlCenter?.onAgentProgress !== 'function') return;
    const unsubscribe = window.pwControlCenter.onAgentProgress((event: AgentProgressEvent) => {
      if (!event) return;
      setProgress((prev) => [...prev.slice(-499), event]);
      if (event.role === 'healer') setMissionRunId(event.runId);
      if (activeRunIdRef.current === event.runId) {
        if (event.phase === 'done' || event.phase === 'step_error' || event.phase === 'cancelled') {
          setRunning(false);
          const terminalStatus = event.phase === 'cancelled'
            ? 'cancelled'
            : event.phase === 'step_error'
              ? 'failed'
              : /awaiting approval/i.test(event.message) ? 'awaiting_approval' : 'completed';
          setRun((prev) => prev?.runId === event.runId ? { ...prev, status: terminalStatus, finishedAt: event.timestamp } : prev);
        } else if (event.phase === 'queued' || event.phase === 'start') setRunning(true);
      }
    });
    return () => {
      try { unsubscribe?.(); } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => {
    if (typeof window.pwControlCenter?.onAgentStream !== 'function') return;
    const unsubscribe = window.pwControlCenter.onAgentStream((event: AgentStreamEvent) => {
      if (!event) return;
      setStreamEvents((prev) => [...prev.slice(-499), event]);
      if (event.role === 'healer') setMissionRunId(event.runId);
    });
    return () => {
      try { unsubscribe?.(); } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => {
    if (!activeRunId) return;
    activeRunIdRef.current = activeRunId;
    const frame = window.requestAnimationFrame(() => {
      const panel = runControlRef.current;
      panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      panel?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeRunId]);

  useEffect(() => {
    if (!running || !activeRunId || !project) return;
    let disposed = false;
    let polling = false;
    const pollRun = async () => {
      if (polling) return;
      polling = true;
      try {
        const hub = await window.pwControlCenter.getAgentHub(project.id);
        if (disposed) return;
        setState(hub);
        const freshRun = hub.runs.find((entry) => entry.runId === activeRunId);
        if (freshRun) {
          setRun(freshRun);
          const stillActive = isActiveAgentRun(freshRun);
          setRunning(stillActive);
        }
      } catch { /* progress events remain the primary live-update path */ }
      finally { polling = false; }
    };
    const timer = window.setInterval(() => { void pollRun(); }, 750);
    void pollRun();
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [running, activeRunId, project?.id]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setMissionNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [running]);

  const activeConfig: AgentResolvedConfig | null = selectedRole ? agentConfigs?.configs?.[selectedRole] ?? null : null;
  const selectedContractPath = selectedRole
    ? state?.contracts.find((contract) => contract.role === selectedRole)?.relativePath ?? `.pacc/agents/${selectedRole}.md`
    : '';
  const selectedContractIsOpen = selectedRole !== null && openContractRole === selectedRole;

  /** Model choices for the override selector: fetched catalogue + the global model + role defaults. */
  const overrideModelOptions = useMemo(() => {
    const globalModel = agentConfigs?.globalAi.model;
    const suggested = FALLBACK_MODELS[canonicalAiProvider(agentConfigs?.globalAi.provider) as AgentProvider] ?? [];
    const tier = activeConfig?.suggestedModel;
    const stored = activeConfig?.override?.model;
    return Array.from(
      new Set([
        ...(globalModel ? [globalModel] : []),
        ...overrideModels,
        ...(tier ? [tier] : []),
        ...suggested,
        ...(stored ? [stored] : []),
      ])
    ).filter(Boolean);
  }, [agentConfigs, overrideModels, activeConfig]);

  const selectRole = (role: AgentRole) => {
    contractRequestId.current += 1;
    setSelectedRole(role);
    setOpenContractRole(null);
    setActiveContract(null);
    setContractDraft('');
    setContractDirty(false);
    setContractLoading(false);
    setCustomModelRole(null);
  };

  const saveContract = async () => {
    if (!project || !selectedRole || openContractRole !== selectedRole) return;
    const role = selectedRole;
    const requestId = contractRequestId.current;
    setSavingContract(true);
    setError(null);
    try {
      const saved = await window.pwControlCenter.saveAgentContract(project.id, role, contractDraft);
      // A role switch or close while the write is in flight must not restore hidden Markdown.
      if (requestId !== contractRequestId.current) return;
      setActiveContract(saved);
      setContractDraft(saved.markdown);
      setContractDirty(false);
    } catch (err: any) {
      if (requestId === contractRequestId.current) setError(err?.message || 'Saving the contract failed.');
    } finally {
      setSavingContract(false);
    }
  };

  const upgradeAllContracts = async () => {
    if (!project || upgradingContracts) return;
    if (!window.confirm('Upgrade all eight .pacc/agents contracts to the built-in Elite v3 baselines? Custom role instructions will be replaced; learned project memory is preserved.')) return;
    setUpgradingContracts(true);
    setContractUpgradeNotice('');
    setError(null);
    try {
      const result = await window.pwControlCenter.upgradeAgentContracts(project.id);
      contractRequestId.current += 1;
      setOpenContractRole(null);
      setActiveContract(null);
      setContractDraft('');
      setContractDirty(false);
      await load(false);
      setContractUpgradeNotice(`Upgraded ${result.upgraded} role contracts to Elite v3.`);
    } catch (err: any) {
      setError(err?.message || 'Could not upgrade the agent contracts.');
    } finally {
      setUpgradingContracts(false);
    }
  };

  const resetHealerContract = async () => {
    if (!project || selectedRole !== 'healer' || openContractRole !== 'healer') return;
    const requestId = contractRequestId.current;
    setResettingContract(true);
    setError(null);
    try {
      const reset = await window.pwControlCenter.resetAgentContract(project.id, 'healer');
      if (requestId !== contractRequestId.current) return;
      setActiveContract(reset);
      setContractDraft(reset.markdown);
      setContractDirty(false);
    } catch (err: any) {
      if (requestId === contractRequestId.current) setError(err?.message || 'Resetting the healer contract failed.');
    } finally {
      setResettingContract(false);
    }
  };

  /** Persist one agent's override. `'inherit'` resets that field to the global setting. */
  const saveOverride = async (
    role: AgentRole,
    override: { provider?: AgentProvider | 'inherit'; model?: string; endpoint?: string }
  ) => {
    setSavingConfig(true);
    setError(null);
    try {
      const payload = await window.pwControlCenter.saveAgentOverride(role, override);
      setAgentConfigs(payload);
      setState((prev) => prev ? { ...prev, globalAi: payload.globalAi, configs: payload.configs } : prev);
    } catch (err: any) {
      setError(err?.message || 'Saving the agent override failed.');
    } finally {
      setSavingConfig(false);
    }
  };

  const stopAgentRun = async () => {
    const runId = activeRunIdRef.current || activeRunId;
    if (!project || !runId || !running) return;
    setAbortBusy(true);
    setError(null);
    try {
      const result = await window.pwControlCenter.cancelAgentRun(project.id, runId);
      if (!result?.ok) setError(result?.message || 'No active run was found to stop.');
    } catch (err: any) {
      setError(err?.message || 'Could not request cancellation.');
    } finally {
      setAbortBusy(false);
    }
  };

  const runAgent = async () => {
    if (!project) return;
    setRunning(true);
    setError(null);
    setDecision(null);
    setProgress([]);
    setStreamEvents([]);
    setMissionRunId(null);
    setActiveRunId(null);
    activeRunIdRef.current = null;
    setRun(null);
    setFeedback('');
    setActiveDiff(null);
    setHealingReportAction(null);
    setHealingReportNotice('');
    try {
      const preset = WORKFLOW_PRESETS.find((p) => p.id === presetId) ?? WORKFLOW_PRESETS[0];
      const result =
        mode === 'single'
          ? await window.pwControlCenter.runAgent({
              projectId: project.id,
              role: singleRole,
              input: taskInput.trim() || 'Review the current state of this project.',
            })
          : await window.pwControlCenter.runAgentWorkflow({
              projectId: project.id,
              roles: preset.roles,
              input: taskInput.trim() || 'Run the pipeline on the current state of this project.',
            });
      activeRunIdRef.current = result.runId;
      setActiveRunId(result.runId);
      setRun(result);
      setRunning(isActiveAgentRun(result));
      setMissionRunId(result.roles.includes('healer') ? result.runId : null);
      setState((prev) => (prev ? { ...prev, runs: [result, ...prev.runs.filter((r) => r.runId !== result.runId)] } : prev));
      const firstDiff = result.steps.findIndex((s) => (s.fileChanges?.length ?? 0) > 0);
      if (firstDiff >= 0) setActiveDiff({ stepIndex: firstDiff, fileIndex: 0 });
    } catch (err: any) {
      setRunning(false);
      setError(err?.message || 'The agent run failed.');
    }
  };

  const approve = async () => {
    if (!project || !run) return;
    setDeciding(true);
    setError(null);
    try {
      const res = await window.pwControlCenter.approveAgentRun({ projectId: project.id, runId: run.runId });
      setDecision(res);
      if (res.ok) {
        await onRefreshData?.();
        await load();
        setRun((prev) => (prev ? { ...prev, status: 'applied', appliedFiles: res.appliedFiles, backupDir: res.backupDir } : prev));
      }
    } catch (err: any) {
      setError(err?.message || 'Applying the run failed.');
    } finally {
      setDeciding(false);
    }
  };

  const reject = async () => {
    if (!project || !run) return;
    setDeciding(true);
    setError(null);
    try {
      const res = await window.pwControlCenter.rejectAgentRun({
        projectId: project.id,
        runId: run.runId,
        feedback: feedback.trim() || undefined,
      });
      setDecision(res);
      if (res.ok) {
        await load();
        setRun((prev) => (prev ? { ...prev, status: 'rejected', feedback: feedback.trim() } : prev));
      }
    } catch (err: any) {
      setError(err?.message || 'Recording the rejection failed.');
    } finally {
      setDeciding(false);
    }
  };

  const downloadHealingReport = async (agentRunId: string, kind: 'pdf' | 'bundle') => {
    setHealingReportAction(kind);
    setHealingReportNotice('');
    setError(null);
    try {
      const result = await window.pwControlCenter.downloadHealingReport(agentRunId, kind);
      setHealingReportNotice(result?.cancelled ? 'Download cancelled.' : result?.message || 'Healing report download started.');
    } catch (err: any) {
      setError(err?.message || 'Could not download the healing report.');
    } finally {
      setHealingReportAction(null);
    }
  };

  const openHealingHtmlReport = async (batchId: string) => {
    if (!batchId) return;
    setHealingReportAction('html');
    setHealingReportNotice('');
    setError(null);
    try {
      await window.pwControlCenter.openHealingHtmlReport(batchId);
      setHealingReportNotice('Interactive Playwright HTML report opened.');
    } catch (err: any) {
      setError(err?.message || 'Could not open the Playwright HTML report.');
    } finally {
      setHealingReportAction(null);
    }
  };

  if (!project) {
    return (
      <div className="p-8 text-center text-slate-400 text-sm">
        Import a local Playwright project in <strong className="text-sky-400">Project Configuration</strong> to use the agent hub.
      </div>
    );
  }

  const currentDiffFile =
    run && activeDiff
      ? run.steps[activeDiff.stepIndex]?.fileChanges?.[activeDiff.fileIndex] ?? null
      : null;

  const selectedActiveRun = activeRunId
    ? run?.runId === activeRunId ? run : state?.runs.find((entry) => entry.runId === activeRunId) ?? null
    : null;
  const activeRunEvents = activeRunId ? progress.filter((event) => event.runId === activeRunId) : [];
  const activeRunStreams = activeRunId ? streamEvents.filter((event) => event.runId === activeRunId) : [];
  const activeRunStart = selectedActiveRun?.startedAt || activeRunEvents[0]?.timestamp || activeRunStreams[0]?.timestamp;
  const activeRunEnd = selectedActiveRun?.finishedAt || (!running ? activeRunEvents.at(-1)?.timestamp : undefined);
  const activeRunElapsedMs = activeRunStart
    ? Math.max(0, (activeRunEnd ? Date.parse(activeRunEnd) : missionNow) - Date.parse(activeRunStart))
    : 0;
  const pipelineStages: AgentPipelineStageSnapshot[] = PIPELINE_STAGE_LABELS.map(({ id }) => {
    const saved = selectedActiveRun?.pipelineStages?.find((snapshot) => snapshot.id === id);
    const events = activeRunEvents.filter((event) => event.pipelineStageId === id);
    const stateEvent = [...events].reverse().find((event) => event.pipelineStageStatus);
    const lastEvent = events.at(-1);
    const status = stateEvent?.pipelineStageStatus || saved?.status || 'pending';
    const startedAt = stateEvent?.pipelineStageStartedAt || saved?.startedAt;
    const finishedAt = stateEvent?.pipelineStageFinishedAt || saved?.finishedAt;
    const durationMs = stateEvent?.pipelineStageDurationMs ?? saved?.durationMs ?? (status === 'running' && startedAt ? Math.max(0, missionNow - Date.parse(startedAt)) : undefined);
    return {
      id,
      status,
      ...(startedAt ? { startedAt } : {}),
      ...(finishedAt ? { finishedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(lastEvent?.message || saved?.message ? { message: lastEvent?.message || saved?.message } : {}),
    };
  });

  const missionEvents = missionRunId ? progress.filter((event) => event.runId === missionRunId) : [];
  const missionStreams = missionRunId ? streamEvents.filter((event) => event.runId === missionRunId && event.role === 'healer') : [];
  const selectedMissionRun = run?.runId === missionRunId && run.roles.includes('healer') ? run : null;
  const missionStart = selectedMissionRun?.startedAt || missionEvents[0]?.timestamp || missionStreams[0]?.timestamp;
  const missionEnd = selectedMissionRun?.finishedAt || (!running ? missionEvents.at(-1)?.timestamp : undefined);
  const missionElapsedMs = missionStart
    ? Math.max(0, (missionEnd ? Date.parse(missionEnd) : missionNow) - Date.parse(missionStart))
    : 0;
  const missionStages: AgentMissionStageSnapshot[] = MISSION_STAGE_LABELS.map(({ id }) => {
    const snapshots = selectedMissionRun?.missionStages || [];
    const saved = snapshots.find((snapshot) => snapshot.id === id);
    const events = missionEvents.filter((event) => event.stageId === id);
    const stateEvent = [...events].reverse().find((event) => event.stageStatus);
    const lastEvent = events.at(-1);
    const status = stateEvent?.stageStatus || saved?.status || 'pending';
    const startedAt = stateEvent?.stageStartedAt || saved?.startedAt;
    const finishedAt = stateEvent?.stageFinishedAt || saved?.finishedAt;
    const durationMs = stateEvent?.stageDurationMs ?? saved?.durationMs ?? (status === 'running' && startedAt ? Math.max(0, missionNow - Date.parse(startedAt)) : undefined);
    return {
      id,
      status,
      ...(startedAt ? { startedAt } : {}),
      ...(finishedAt ? { finishedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(lastEvent?.message || saved?.message ? { message: lastEvent?.message || saved?.message } : {}),
    };
  });
  const latestHealerStream = missionStreams.at(-1);
  const healerStep = selectedMissionRun?.steps.find((step) => step.role === 'healer');
  const healerConfig = agentConfigs?.configs?.healer;
  const missionProvider = healerStep?.provider || latestHealerStream?.provider || healerConfig?.effectiveProvider || '';
  const missionModel = healerStep?.model || latestHealerStream?.model || healerConfig?.effectiveModel || '';
  const missionTokenCount = latestHealerStream?.tokenCount || 0;

  return (
    <div className="p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <Bot className="w-5 h-5 text-indigo-400" /> AI Agent Hub
          </h1>
          <p className="text-xs text-slate-400 mt-0.5 max-w-3xl">
            PACC's own multi-agent pipeline for <span className="text-sky-300 font-mono">{project.name}</span>. Each agent is a
            Markdown contract in <code className="font-mono text-slate-300">.pacc/agents/</code> — edit the contract, pick the model
            per role, then run one agent or a chained workflow. Generated proposals need your approval; healer patches are backed up, validated and rolled back when validation fails.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-bold uppercase tracking-[0.16em] ${
              state?.llmAvailable
                ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {state?.llmAvailable ? 'Provider configured' : 'Offline deterministic mode'}
          </span>
          <AiProfileSwitcher compact onActivated={() => { void load(); }} />
          <button
            onClick={() => { void load(); }}
            title="Reload contracts and runs"
            className="w-8 h-8 flex items-center justify-center rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* ── Active AI Engine: every agent inherits this unless overridden ── */}
      <div
        data-testid="agent-engine-banner"
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10"
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="font-bold uppercase tracking-[0.16em] text-indigo-300 text-[10px]">Active AI Engine</span>
          <span className="text-slate-300">Global Default:</span>
          <code data-testid="agent-engine-provider" className="font-mono text-indigo-200">
            {agentConfigs?.globalAi.provider ?? '—'}
          </code>
          <span className="text-slate-500">·</span>
          <code data-testid="agent-engine-model" className="font-mono text-emerald-200">
            {agentConfigs?.globalAi.model ?? '—'}
          </code>
          {agentConfigs?.globalAi.baseUrl && (
            <span className="text-slate-500 truncate max-w-[260px]" title={agentConfigs.globalAi.baseUrl}>
              @ {agentConfigs.globalAi.baseUrl}
            </span>
          )}
          <span
            className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
              agentConfigs?.globalAi.hasCredential
                ? 'bg-emerald-500/15 text-emerald-300'
                : agentConfigs?.globalAi.provider === 'ollama'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            {agentConfigs?.globalAi.hasCredential
              ? 'key stored'
              : agentConfigs?.globalAi.provider === 'ollama'
                ? 'local · no key'
                : 'no key'}
          </span>
          {agentConfigs && Object.values(agentConfigs.configs).some((c) => !c.inherited) && (
            <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-[9px] font-bold uppercase text-indigo-200">
              {Object.values(agentConfigs.configs).filter((c) => !c.inherited).length} override(s)
            </span>
          )}
        </div>
        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            data-testid="agent-open-settings"
            className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold"
          >
            Change in Settings →
          </button>
        )}
      </div>

      {error && (
        <div className="px-4 py-2 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" /> {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* ── contracts ── */}
        <section className="xl:col-span-2 bg-pw-panel border border-pw-border rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <Workflow className="w-4 h-4 text-indigo-400" /> Agent contracts
            </h2>
            <div className="flex items-center gap-2">
              {contractUpgradeNotice && <span className="text-[10px] text-emerald-300" role="status" data-testid="agent-contract-upgrade-notice">{contractUpgradeNotice}</span>}
              <button
                type="button"
                onClick={() => void upgradeAllContracts()}
                disabled={upgradingContracts}
                data-testid="agent-upgrade-all-contracts"
                title="Replace all eight project agent contracts with their Elite v3 baselines; learned project memory is retained."
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/50 bg-indigo-500/15 px-3 py-1.5 text-[10px] font-bold text-indigo-100 hover:bg-indigo-500/25 disabled:cursor-wait disabled:opacity-50"
              >
                {upgradingContracts ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {upgradingContracts ? 'Upgrading…' : 'Upgrade All Contracts to Elite v3'}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {ROLE_ORDER.map((role) => {
              const cfg = agentConfigs?.configs[role];
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => selectRole(role)}
                  data-testid={`agent-role-${role}`}
                  aria-pressed={selectedRole === role}
                  aria-controls="agent-config-row"
                  className={`px-2.5 py-1.5 rounded text-[11px] font-medium border ${
                    selectedRole === role
                      ? 'bg-indigo-500/15 border-indigo-500 text-indigo-200'
                      : 'bg-slate-800 border-pw-border text-slate-300 hover:text-white'
                  }`}
                  title={`Select ${role} agent settings`}
                >
                  {role}
                  {selectedRole === role && (
                    <span
                      className={`ml-1 text-[9px] ${cfg && !cfg.inherited ? 'text-amber-300' : 'text-slate-500'}`}
                      aria-label={cfg && !cfg.inherited ? 'Model override active' : 'Inherits global model'}
                    >
                      {cfg && !cfg.inherited ? '★' : '↺'}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {selectedRole === null ? (
            <div
              data-testid="agent-contract-hidden"
              role="status"
              className="rounded-lg border border-pw-border bg-black/20 p-3 text-[11px] text-slate-400"
            >
              Select an agent to view its Provider and Model Override settings. Contract Markdown stays closed until you click its file badge.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-2 text-[11px]" data-testid="agent-config-row">
                {savingConfig && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
                <label className="space-y-1 text-slate-400">
                  Provider
                  <select
                    value={activeConfig?.inherited || !activeConfig?.override.provider ? 'inherit' : activeConfig.override.provider}
                    onChange={(e) => {
                      const value = e.target.value as AgentProvider | 'inherit';
                      void saveOverride(selectedRole, {
                        provider: value,
                        // Switching provider without an explicit model keeps inheritance.
                        model: activeConfig?.override.model || 'inherit',
                      });
                    }}
                    data-testid="agent-provider-select"
                    className="block bg-pw-navy border border-pw-border rounded px-2 py-1 text-[11px] text-white"
                  >
                    <option value="inherit">Inherit Global Settings</option>
                    {PROVIDERS.map((p) => (
                      <option key={p} value={p}>
                        {AI_PROVIDER_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-slate-400">
                  Model Override
                  <select
                    value={
                      activeConfig?.override.model
                        ? overrideModelOptions.includes(activeConfig.override.model)
                          ? activeConfig.override.model
                          : '__custom__'
                        : 'inherit'
                    }
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value === '__custom__') {
                        setCustomModelRole(selectedRole);
                        return;
                      }
                      setCustomModelRole(null);
                      void saveOverride(selectedRole, {
                        provider: activeConfig?.override.provider || 'inherit',
                        model: value === 'inherit' ? 'inherit' : value,
                      });
                    }}
                    data-testid="agent-model-override"
                    className="block bg-pw-navy border border-pw-border rounded px-2 py-1 text-[11px] text-white min-w-[220px]"
                  >
                    <option value="inherit">Inherit Global Settings</option>
                    {overrideModelOptions.map((m) => (
                      <option key={m} value={m}>
                        {m}
                        {m === agentConfigs?.globalAi.model ? ' · global' : m === activeConfig?.suggestedModel ? ' · suggested' : ''}
                      </option>
                    ))}
                    {activeConfig?.override.model && !overrideModelOptions.includes(activeConfig.override.model) && (
                      <option value="__custom__">{activeConfig.override.model} (custom)</option>
                    )}
                    <option value="__custom__">Custom model…</option>
                  </select>
                </label>

                {(customModelRole === selectedRole || (activeConfig?.override.model && !overrideModelOptions.includes(activeConfig.override.model))) && (
                  <label className="space-y-1 text-slate-400">
                    Custom model
                    <input
                      defaultValue={activeConfig?.override.model || ''}
                      onBlur={(e) =>
                        void saveOverride(selectedRole, {
                          provider: activeConfig?.override.provider || 'inherit',
                          model: e.target.value.trim() || 'inherit',
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      }}
                      placeholder="e.g. openrouter/free"
                      spellCheck={false}
                      data-testid="agent-model-custom"
                      className="block bg-pw-navy border border-pw-border rounded px-2 py-1 text-[11px] text-white font-mono w-56"
                    />
                  </label>
                )}

                <button
                  type="button"
                  onClick={() => void saveOverride(selectedRole, { provider: 'inherit', model: 'inherit' })}
                  disabled={savingConfig || activeConfig?.inherited !== false}
                  data-testid="agent-reset-override"
                  title="Reset this agent to the global provider and model"
                  className="px-2 py-1 rounded border border-pw-border bg-slate-800 text-[10px] text-slate-300 hover:text-white disabled:opacity-40"
                >
                  Reset to global
                </button>

                <span className="text-[10px] pb-1" data-testid="agent-effective-config">
                  {activeConfig?.inherited ? (
                    <span className="text-slate-500">
                      Inherits {agentConfigs?.globalAi.provider} · {agentConfigs?.globalAi.model}
                    </span>
                  ) : (
                    <span className="text-amber-300">
                      Override → {activeConfig?.effectiveProvider} · {activeConfig?.effectiveModel}
                    </span>
                  )}
                </span>
              </div>

              <button
                type="button"
                onClick={() => void openContract(selectedRole)}
                disabled={contractLoading}
                data-testid="agent-open-contract"
                aria-expanded={selectedContractIsOpen}
                aria-controls="agent-contract-details"
                className="inline-flex items-center gap-2 rounded-lg border border-pw-border bg-slate-900/70 px-3 py-2 text-[11px] font-mono text-sky-200 hover:border-indigo-400/60 hover:bg-slate-800 disabled:opacity-50"
              >
                <FileCode2 className="h-3.5 w-3.5" />
                <span data-testid="agent-contract-badge" className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5">📄 {selectedContractPath}</span>
                <span>View / Edit Contract</span>
              </button>

              {selectedContractIsOpen && contractLoading && (
                <div data-testid="agent-contract-loading" role="status" className="rounded-lg border border-pw-border bg-black/20 p-3 text-[11px] text-slate-400">
                  <div className="flex items-center justify-between gap-2">
                    <span>Loading {selectedContractPath}…</span>
                    <button
                      type="button"
                      onClick={hideContract}
                      data-testid="agent-hide-contract"
                      aria-label="Hide .md File / Close Contract"
                      className="text-slate-300 hover:text-white"
                    >
                      Hide .md File
                    </button>
                  </div>
                </div>
              )}

              {selectedContractIsOpen && activeContract && (
                <div id="agent-contract-details" data-testid="agent-contract-details" className="space-y-3 rounded-lg border border-pw-border bg-black/20 p-3">
                  <div data-testid="agent-contract-header" className="flex flex-wrap items-center justify-between gap-2 border-b border-pw-border pb-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-200">{activeContract.title}</div>
                      <div className="text-[10px] text-slate-500 font-mono">{activeContract.relativePath}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedRole === 'healer' && (
                        <button
                          type="button"
                          onClick={() => void resetHealerContract()}
                          disabled={resettingContract || savingContract}
                          data-testid="agent-reset-healer-contract-v3"
                          title="Replace this project’s healer Markdown with the Elite v3 forensic contract"
                          className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-40 text-amber-100 text-[11px] font-semibold flex items-center gap-1.5"
                        >
                          {resettingContract ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                          Reset to Elite v3 Contract
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={saveContract}
                        disabled={savingContract || !contractDirty}
                        data-testid="agent-save-contract"
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-[11px] font-semibold flex items-center gap-1.5"
                      >
                        {savingContract ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        Save contract
                      </button>
                      <button
                        type="button"
                        onClick={hideContract}
                        disabled={savingContract || resettingContract}
                        data-testid="agent-hide-contract"
                        aria-label="Hide .md File / Close Contract"
                        title="Close the contract and clear its Markdown from view"
                        className="px-3 py-1.5 rounded-lg border border-pw-border bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold"
                      >
                        Hide .md File
                      </button>
                    </div>
                  </div>

                  <textarea
                    data-testid="agent-contract-content"
                    aria-label={`${selectedRole} agent Markdown contract`}
                    value={contractDraft}
                    onChange={(e) => {
                      setContractDraft(e.target.value);
                      setContractDirty(true);
                    }}
                    spellCheck={false}
                    className="w-full h-72 bg-black/50 border border-pw-border rounded-lg p-3 text-[11px] leading-relaxed text-slate-200 font-mono"
                  />
                  {activeContract.learnedRules.length > 0 && (
                    <div className="bg-pw-navy border border-pw-border rounded-lg p-2.5 space-y-1">
                      <div className="text-[10px] uppercase tracking-wider text-emerald-300">Learned project memory</div>
                      {activeContract.learnedRules.slice(-6).map((rule) => (
                        <div key={rule} className="text-[10px] text-slate-400">
                          • {rule}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* ── run panel ── */}
        <section className="bg-pw-panel border border-pw-border rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" /> Run
          </h2>

          <div className="flex gap-1.5">
            <button
              onClick={() => setMode('single')}
              className={`flex-1 px-2 py-1.5 rounded text-[11px] border font-medium ${
                mode === 'single' ? 'bg-sky-500/15 border-sky-500 text-sky-200' : 'bg-slate-800 border-pw-border text-slate-300'
              }`}
            >
              Single agent
            </button>
            <button
              onClick={() => setMode('chain')}
              className={`flex-1 px-2 py-1.5 rounded text-[11px] border font-medium ${
                mode === 'chain' ? 'bg-indigo-500/15 border-indigo-500 text-indigo-200' : 'bg-slate-800 border-pw-border text-slate-300'
              }`}
            >
              Chained workflow
            </button>
          </div>

          {mode === 'single' ? (
            <label className="text-[11px] text-slate-400 space-y-1 block">
              Agent
              <select
                value={singleRole}
                onChange={(e) => setSingleRole(e.target.value as AgentRole)}
                data-testid="agent-single-role-select"
                className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
              >
                {ROLE_ORDER.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="text-[11px] text-slate-400 space-y-1 block">
              Workflow
              <select
                value={presetId}
                onChange={(e) => setPresetId(e.target.value)}
                className="w-full bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-xs text-white"
              >
                {WORKFLOW_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <span className="block text-[10px] text-slate-500 pt-1">
                {WORKFLOW_PRESETS.find((p) => p.id === presetId)?.hint}
              </span>
            </label>
          )}

          <label className="text-[11px] text-slate-400 space-y-1 block">
            Task input
            <textarea
              value={taskInput}
              onChange={(e) => setTaskInput(e.target.value)}
              placeholder={
                mode === 'single'
                  ? singleRole === 'explorer'
                    ? 'Base URL: https://staging.example.com — inventory the checkout flow'
                    : 'Describe the change, defect, spec files to review…'
                  : 'Describe the feature or the latest-batch failure set to process…'
              }
              className="w-full h-24 bg-pw-navy border border-pw-border rounded-lg px-2.5 py-2 text-[11px] text-white"
            />
          </label>

          <button
            onClick={runAgent}
            disabled={running}
            className="w-full px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2"
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />}
            {running ? 'Agents working…' : mode === 'single' ? `Run ${singleRole}` : 'Run workflow'}
          </button>

          {progress.length > 0 && (
            <div className="bg-black/50 border border-pw-border rounded-lg p-2 max-h-40 overflow-auto space-y-0.5">
              {progress.map((p, i) => (
                <div key={`${p.timestamp}-${i}`} className="text-[10px] font-mono flex gap-1.5">
                  <span className="text-slate-600">{new Date(p.timestamp).toLocaleTimeString([], { hour12: false })}</span>
                  <span className="text-indigo-300">{p.role}</span>
                  <span className={p.phase === 'step_error' ? 'text-rose-300' : 'text-slate-400'}>{p.message}</span>
                </div>
              ))}
            </div>
          )}

          {state && state.runs.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Recent runs</div>
              <div className="max-h-36 overflow-auto space-y-1">
                {state.runs.slice(0, 8).map((r) => (
                  <button
                    key={r.runId}
                    onClick={() => {
                      setRun(r);
                      activeRunIdRef.current = r.runId;
                      setActiveRunId(r.runId);
                      setRunning(isActiveAgentRun(r));
                      setMissionRunId(r.roles.includes('healer') ? r.runId : null);
                      setDecision(null);
                      const firstDiff = r.steps.findIndex((s) => (s.fileChanges?.length ?? 0) > 0);
                      setActiveDiff(firstDiff >= 0 ? { stepIndex: firstDiff, fileIndex: 0 } : null);
                    }}
                    className={`w-full text-left px-2 py-1 rounded border text-[10px] flex items-center justify-between gap-2 ${
                      run?.runId === r.runId ? 'border-sky-500 bg-sky-500/10' : 'border-pw-border bg-slate-800/40'
                    }`}
                  >
                    <span className="font-mono text-slate-300 truncate">{r.runId}</span>
                    <span className="text-slate-500">{r.roles.join('→')}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {activeRunId && (
        <div ref={runControlRef} tabIndex={-1} className="scroll-mt-4 outline-none" data-testid="agent-run-control-anchor">
          <AgentRunControl
            runId={activeRunId}
            run={selectedActiveRun}
            live={running && selectedActiveRun?.runId === activeRunId}
            elapsedMs={activeRunElapsedMs}
            stages={pipelineStages}
            progress={progress}
            streams={streamEvents}
            abortBusy={abortBusy}
            onStop={() => void stopAgentRun()}
          />
        </div>
      )}

      {missionRunId && (
        <AgentMissionControl
          runId={missionRunId}
          run={selectedMissionRun}
          live={running && activeRunId === missionRunId}
          elapsedMs={missionElapsedMs}
          provider={missionProvider}
          model={missionModel}
          tokenCount={missionTokenCount}
          stages={missionStages}
          progress={progress}
          streams={streamEvents}
          abortBusy={abortBusy}
          onAbort={() => void stopAgentRun()}
          actionBusy={healingReportAction}
          notice={healingReportNotice}
          onDownload={(kind) => void downloadHealingReport(missionRunId, kind)}
          onOpenHtml={(batchId) => void openHealingHtmlReport(batchId)}
        />
      )}

      {/* ── run detail ── */}
      {run && (
        <section className="bg-pw-panel border border-pw-border rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-sky-400" />
              <h2 className="text-sm font-bold text-white font-mono">{run.runId}</h2>
              <span className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${statusTone(run.status)}`}>
                {run.status.replace('_', ' ')}
              </span>
              <span className="text-[10px] text-slate-500">{run.roles.join(' → ')}</span>
            </div>
            {run.status === 'awaiting_approval' && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={approve}
                  disabled={deciding}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold flex items-center gap-1.5"
                >
                  {deciding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ThumbsUp className="w-3.5 h-3.5" />}
                  Approve &amp; Apply
                </button>
                <input
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  placeholder="Why reject? (becomes a learned rule)"
                  className="bg-pw-navy border border-pw-border rounded px-2 py-1.5 text-[11px] text-white w-64"
                />
                <button
                  onClick={reject}
                  disabled={deciding}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-[11px] font-semibold flex items-center gap-1.5"
                >
                  <ThumbsDown className="w-3.5 h-3.5" /> Reject &amp; Record Feedback
                </button>
              </div>
            )}
          </div>

          {decision && (
            <div
              className={`px-3 py-2 rounded-lg text-[11px] border ${
                decision.ok
                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
            >
              {decision.message}
              {decision.contractUpdated && <span className="text-slate-400"> · contract memory updated</span>}
            </div>
          )}

          <div className="space-y-2">
            {run.steps.map((step, index) => (
              <div key={`${step.role}-${index}`} className="border border-pw-border rounded-lg bg-pw-navy p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                    <span className="text-[11px] font-bold text-white">
                      {index + 1}. {step.role}
                    </span>
                    <span className="text-[10px] text-slate-500">{step.title}</span>
                    <span
                      className={`text-[9px] px-1.5 py-0.5 rounded uppercase font-bold ${
                        step.status === 'done'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : step.status === 'error'
                          ? 'bg-rose-500/15 text-rose-300'
                          : step.status === 'running'
                          ? 'bg-amber-500/15 text-amber-300'
                          : 'bg-slate-700/40 text-slate-400'
                      }`}
                    >
                      {step.status}
                    </span>
                    {typeof step.confidence === 'number' && (
                      <span className="text-[10px] text-slate-400">
                        confidence <span className="text-sky-300 font-mono">{Math.round(step.confidence * 100)}%</span>
                      </span>
                    )}
                    {step.provider && <span className="text-[9px] text-slate-500 font-mono">{step.provider}/{step.model}</span>}
                  </div>
                  {(step.fileChanges?.length ?? 0) > 0 && (
                    <span className="text-[10px] text-amber-300 flex items-center gap-1">
                      <FileCode2 className="w-3 h-3" /> {step.fileChanges?.length} file change(s)
                    </span>
                  )}
                </div>

                {step.summary && <p className="text-[11px] text-slate-300">{step.summary}</p>}
                {step.error && <p className="text-[11px] text-rose-300">{step.error}</p>}

                {step.output !== undefined && step.output !== null && (
                  <details className="bg-black/40 border border-pw-border rounded p-2">
                    <summary className="text-[10px] uppercase tracking-wider text-slate-400 cursor-pointer">
                      Structured output
                    </summary>
                    <pre className="mt-1.5 text-[10px] text-slate-300 font-mono overflow-auto max-h-56">
                      {JSON.stringify(step.output, null, 2)}
                    </pre>
                  </details>
                )}

                {(step.fileChanges?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {step.fileChanges?.map((change, fileIndex) => (
                      <button
                        key={change.relativePath}
                        onClick={() => setActiveDiff({ stepIndex: index, fileIndex })}
                        className={`px-2 py-1 rounded text-[10px] font-mono border ${
                          activeDiff?.stepIndex === index && activeDiff?.fileIndex === fileIndex
                            ? 'border-sky-500 bg-sky-500/10 text-sky-200'
                            : 'border-pw-border bg-slate-800 text-slate-300'
                        }`}
                      >
                        {change.relativePath} · {change.action}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {currentDiffFile && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Current file</div>
                <pre className="bg-black/50 border border-pw-border rounded-lg p-3 text-[10px] font-mono text-slate-400 overflow-auto max-h-80">
                  {currentDiffFile.originalCode || '// (new file)'}
                </pre>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-emerald-400 mb-1">Agent proposal</div>
                <pre className="bg-black/50 border border-emerald-500/30 rounded-lg p-3 text-[10px] font-mono text-emerald-200 overflow-auto max-h-80">
                  {currentDiffFile.proposedCode}
                </pre>
              </div>
            </div>
          )}

          {run.appliedFiles && run.appliedFiles.length > 0 && (
            <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/40 text-emerald-300 text-[11px] flex items-center gap-2">
              <Check className="w-3.5 h-3.5" /> Applied {run.appliedFiles.join(', ')}
              {run.backupDir && <span className="text-slate-400">· backups in {run.backupDir}</span>}
            </div>
          )}
        </section>
      )}
    </div>
  );
};

export default AgentHubPage;
