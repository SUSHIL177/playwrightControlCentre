import React, { useEffect, useRef, useState } from 'react';
import { Trash2, Copy, Search, Square } from 'lucide-react';
import { TerminalLogChunk } from '@shared/types';
import { RunHealthStrip } from './RunHealthStrip';
import { ResizableZoomablePanel } from './ResizableZoomablePanel';

interface LiveTerminalPanelProps {
  logs: TerminalLogChunk[];
  isRunning: boolean;
  onClear: () => void;
  onStopExecution: () => void;
  fullPage?: boolean;
  /** Optional id of the in-flight batch — shown next to the title so teammates see WHICH run this is. */
  activeExecutionId?: string | null;
  /** Increment to force the docked panel to expand (e.g. when joining a run mid-execution). */
  autoExpandKey?: number;
}

const ANSI_REGEX = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

function stripAnsi(raw: string): string {
  return raw.replace(ANSI_REGEX, '');
}

export const LiveTerminalPanel: React.FC<LiveTerminalPanelProps> = ({
  logs,
  isRunning,
  onClear,
  onStopExecution,
  fullPage = false,
  activeExecutionId = null,
  autoExpandKey = 0,
}) => {
  const [expanded, setExpanded] = useState(fullPage);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'errors' | 'passed'>('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (autoScroll) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs, autoScroll]);

  // A key bump means "the user (or a reconnect) just hydrated into a running batch" — make
  // the dock tall enough to read while preserving any size the user has already saved.
  useEffect(() => {
    if (autoExpandKey > 0 && !fullPage) setExpanded(true);
  }, [autoExpandKey, fullPage]);

  const cleanedLogs = logs.map((entry) => ({ ...entry, cleanText: stripAnsi(entry.text) }));
  const filteredLogs = cleanedLogs.filter((entry) => {
    if (search && !entry.cleanText.toLowerCase().includes(search.toLowerCase())) return false;
    if (filter === 'errors') return entry.stream === 'stderr' || /Error:|✘|failed|timedOut/i.test(entry.cleanText);
    if (filter === 'passed') return /✓|passed/i.test(entry.cleanText);
    return true;
  });

  const handleCopy = () => {
    void navigator.clipboard?.writeText(filteredLogs.map((entry) => entry.cleanText).join(''));
  };

  const toolbar = (
    <>
      <div className="flex items-center gap-1 text-[11px]" role="group" aria-label="Terminal log filter">
        {(['all', 'errors', 'passed'] as const).map((value) => (
          <button
            key={value}
            onClick={() => setFilter(value)}
            aria-pressed={filter === value}
            className={`px-2 py-0.5 rounded capitalize ${filter === value ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-slate-200'}`}
          >
            {value}
          </button>
        ))}
      </div>
      <RunHealthStrip active={isRunning} />
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1.5" />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Filter output..."
          aria-label="Filter terminal output"
          className="bg-pw-navy border border-pw-border rounded pl-7 pr-2 py-0.5 text-xs text-slate-200 focus:outline-none focus:border-sky-500 w-28 sm:w-40"
        />
      </div>
      <label className="flex items-center gap-1 text-[11px] text-slate-400 cursor-pointer whitespace-nowrap">
        <input type="checkbox" checked={autoScroll} onChange={(event) => setAutoScroll(event.target.checked)} className="rounded border-slate-600" />
        Auto-scroll
      </label>
      {isRunning && (
        <button onClick={onStopExecution} className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center gap-1">
          <Square className="w-3 h-3 fill-current" /> Stop
        </button>
      )}
      <button onClick={handleCopy} title="Copy Output" aria-label="Copy terminal output" className="p-1 text-slate-400 hover:text-white">
        <Copy className="w-3.5 h-3.5" />
      </button>
      <button onClick={onClear} title="Clear Terminal" aria-label="Clear terminal" className="p-1 text-slate-400 hover:text-white">
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </>
  );

  return (
    <ResizableZoomablePanel
      panelId={fullPage ? 'live-terminal-full-page' : 'live-terminal-dock'}
      title={<span className="flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${isRunning ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />PLAYWRIGHT LIVE TERMINAL</span>}
      subtitle={activeExecutionId ? <code className="font-mono text-[9px] text-emerald-300/90">Batch {activeExecutionId}</code> : undefined}
      toolbar={toolbar}
      defaultHeight={fullPage ? undefined : expanded ? 320 : 144}
      minHeight={fullPage ? 180 : 120}
      className={`bg-[#070B14] ${fullPage ? 'h-full rounded-none border-0 shadow-none' : 'rounded-none border-x-0 border-b-0'}`}
      bodyClassName="bg-[#070B14]"
    >
      <div className="min-h-full p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
        {filteredLogs.length === 0 ? (
          <div className="text-slate-500 italic">Ready. Start a Playwright execution batch to stream live stdout/stderr output here...</div>
        ) : (
          filteredLogs.map((chunk, index) => {
            const isErr = chunk.stream === 'stderr' || /Error:|✘|failed|timedOut/i.test(chunk.cleanText);
            const isSys = chunk.stream === 'system';
            const isPassLine = /^\s*✓/m.test(chunk.cleanText);
            return (
              <span
                key={`${chunk.executionId}-${chunk.timestamp}-${index}`}
                className={isSys ? 'text-sky-400 font-semibold' : isErr ? 'text-rose-400' : isPassLine ? 'text-emerald-400' : 'text-slate-200'}
              >
                {chunk.cleanText}
              </span>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </ResizableZoomablePanel>
  );
};
