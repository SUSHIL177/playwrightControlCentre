import React, { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { Copy, Maximize2, Minimize2, RotateCcw, Search, Square, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { TerminalLogChunk } from '@shared/types';
import { RunHealthStrip } from './RunHealthStrip';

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
const DEFAULT_TERMINAL_HEIGHT = 220;
const MIN_TERMINAL_HEIGHT = 96;
const TERMINAL_HEIGHT_KEY = 'pacc.liveTerminal.height';
const MIN_ZOOM = 70;
const MAX_ZOOM = 180;
const ZOOM_STEP = 10;

function stripAnsi(raw: string): string {
  return raw.replace(ANSI_REGEX, '');
}

function getMaxTerminalHeight(): number {
  const viewportHeight = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800;
  return Math.max(MIN_TERMINAL_HEIGHT, Math.floor(viewportHeight * 0.75));
}

function clampTerminalHeight(height: number): number {
  const safeHeight = Number.isFinite(height) ? Math.round(height) : DEFAULT_TERMINAL_HEIGHT;
  return Math.max(MIN_TERMINAL_HEIGHT, Math.min(getMaxTerminalHeight(), safeHeight));
}

function readTerminalHeight(): number {
  if (typeof window === 'undefined') return DEFAULT_TERMINAL_HEIGHT;
  try {
    const stored = window.localStorage.getItem(TERMINAL_HEIGHT_KEY);
    const parsed = stored === null ? DEFAULT_TERMINAL_HEIGHT : Number(stored);
    return clampTerminalHeight(Number.isFinite(parsed) ? parsed : DEFAULT_TERMINAL_HEIGHT);
  } catch {
    return clampTerminalHeight(DEFAULT_TERMINAL_HEIGHT);
  }
}

function saveTerminalHeight(height: number): void {
  try {
    window.localStorage.setItem(TERMINAL_HEIGHT_KEY, String(height));
  } catch {
    // The dock remains usable if browser storage is disabled or full.
  }
}

function readZoom(panelId: string): number {
  if (typeof window === 'undefined') return 100;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(`pacc.resizable-panel.${panelId}`) || '{}');
    const zoom = Number(parsed?.zoom);
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(Number.isFinite(zoom) ? zoom : 100)));
  } catch {
    return 100;
  }
}

function saveZoom(panelId: string, zoom: number): void {
  try {
    const key = `pacc.resizable-panel.${panelId}`;
    const parsed = JSON.parse(window.localStorage.getItem(key) || '{}');
    window.localStorage.setItem(key, JSON.stringify({ ...parsed, zoom }));
  } catch {
    // Zoom is a convenience; storage failures should not affect terminal output.
  }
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
  const panelId = fullPage ? 'live-terminal-full-page' : 'live-terminal-dock';
  const [terminalHeight, setTerminalHeight] = useState(readTerminalHeight);
  const [zoom, setZoom] = useState(() => readZoom(panelId));
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'errors' | 'passed'>('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const heightBeforeMaximizeRef = useRef(DEFAULT_TERMINAL_HEIGHT);

  useEffect(() => {
    if (autoExpandKey > 0 && !fullPage) setIsCollapsed(false);
  }, [autoExpandKey, fullPage]);

  useEffect(() => {
    const handleResize = () => {
      setTerminalHeight((currentHeight) => {
        const nextHeight = clampTerminalHeight(isMaximized ? Math.floor(window.innerHeight * 0.65) : currentHeight);
        if (nextHeight !== currentHeight) saveTerminalHeight(nextHeight);
        return nextHeight;
      });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isMaximized]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const cleanedLogs = logs.map((entry) => ({ ...entry, cleanText: stripAnsi(entry.text) }));
  const filteredLogs = cleanedLogs.filter((entry) => {
    if (search && !entry.cleanText.toLowerCase().includes(search.toLowerCase())) return false;
    if (filter === 'errors') return entry.stream === 'stderr' || /Error:|✘|failed|timedOut/i.test(entry.cleanText);
    if (filter === 'passed') return /✓|passed/i.test(entry.cleanText);
    return true;
  });

  useEffect(() => {
    if (!autoScroll || isCollapsed) return;
    const scrollBody = scrollBodyRef.current;
    if (!scrollBody) return;
    if (typeof scrollBody.scrollTo === 'function') {
      scrollBody.scrollTo({ top: scrollBody.scrollHeight, behavior: 'smooth' });
    } else {
      scrollBody.scrollTop = scrollBody.scrollHeight;
    }
  }, [logs, filter, search, autoScroll, isCollapsed]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(filteredLogs.map((entry) => entry.cleanText).join(''));
  };

  const resetHeight = () => {
    const nextHeight = clampTerminalHeight(DEFAULT_TERMINAL_HEIGHT);
    heightBeforeMaximizeRef.current = nextHeight;
    setIsMaximized(false);
    setIsCollapsed(false);
    setTerminalHeight(nextHeight);
    saveTerminalHeight(nextHeight);
  };

  const toggleMaximize = () => {
    setIsCollapsed(false);
    if (isMaximized) {
      const restoredHeight = clampTerminalHeight(heightBeforeMaximizeRef.current);
      setTerminalHeight(restoredHeight);
      saveTerminalHeight(restoredHeight);
      setIsMaximized(false);
      return;
    }

    heightBeforeMaximizeRef.current = terminalHeight;
    const maximizedHeight = clampTerminalHeight(Math.floor(window.innerHeight * 0.65));
    setTerminalHeight(maximizedHeight);
    saveTerminalHeight(maximizedHeight);
    setIsMaximized(true);
  };

  const beginResize = (event: ReactMouseEvent<HTMLDivElement> | ReactPointerEvent<HTMLDivElement>) => {
    if (fullPage) return;
    event.preventDefault();
    event.stopPropagation();
    // Pointer and mouse handlers both run for a physical mouse; start one drag only.
    if (dragCleanupRef.current) return;

    const startY = event.clientY;
    const startHeight = terminalHeight;
    let nextHeight = startHeight;
    let finished = false;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
    setIsCollapsed(false);

    const updateHeight = (clientY: number) => {
      nextHeight = clampTerminalHeight(startHeight + (startY - clientY));
      setTerminalHeight(nextHeight);
      setIsMaximized(false);
    };
    const onMouseMove = (moveEvent: MouseEvent) => updateHeight(moveEvent.clientY);
    const onPointerMove = (moveEvent: PointerEvent) => updateHeight(moveEvent.clientY);
    const finishDrag = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', finishDrag);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('blur', finishDrag);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      saveTerminalHeight(nextHeight);
      dragCleanupRef.current = null;
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', finishDrag);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('blur', finishDrag);
    dragCleanupRef.current = finishDrag;
  };

  const setZoomLevel = (nextZoom: number) => {
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(nextZoom)));
    setZoom(next);
    saveZoom(panelId, next);
  };

  const panelHeight = isCollapsed && !fullPage ? 36 : terminalHeight;
  const panelStyle: React.CSSProperties = fullPage
    ? { height: '100%', minHeight: 0 }
    : { height: `${panelHeight}px`, minHeight: `${panelHeight}px`, maxHeight: `${panelHeight}px` };

  return (
    <section
      role="region"
      aria-label="PLAYWRIGHT LIVE TERMINAL"
      data-testid={fullPage ? 'live-terminal-full-page' : 'live-terminal-dock'}
      data-terminal-height={terminalHeight}
      data-collapsed={isCollapsed}
      data-maximized={isMaximized}
      data-zoom={zoom}
      style={panelStyle}
      className={`relative flex w-full flex-col overflow-hidden bg-[#070B14] ${fullPage ? 'h-full min-h-0' : 'shrink-0 min-h-0'}`}
    >
      {!fullPage && (
        <div
          role="separator"
          aria-label="Resize terminal height"
          aria-orientation="horizontal"
          title="Drag to resize. Double-click to reset height to 220px."
          data-testid="live-terminal-resize-handle"
          onMouseDown={beginResize}
          onPointerDown={beginResize}
          onDoubleClick={resetHeight}
          className="group flex h-2 w-full shrink-0 cursor-ns-resize select-none items-center justify-center transition-colors hover:bg-sky-500/40 touch-none"
        >
          <span className="h-1 w-10 rounded-full bg-slate-700 transition-colors group-hover:bg-sky-400" />
        </div>
      )}

      <header className="shrink-0 border-b border-pw-border bg-slate-900/75">
        <div className={`flex items-center justify-between gap-2 ${isCollapsed && !fullPage ? 'h-[27px] px-2' : 'min-h-9 flex-wrap px-3 py-1.5'}`}>
          <div className="flex min-w-0 items-center gap-2">
            <span className={`h-2 w-2 shrink-0 rounded-full ${isRunning ? 'animate-pulse bg-emerald-400' : 'bg-slate-500'}`} />
            <span className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-200">PLAYWRIGHT LIVE TERMINAL</span>
            {activeExecutionId && !isCollapsed && (
              <code className="truncate font-mono text-[9px] text-emerald-300/90">Batch {activeExecutionId}</code>
            )}
          </div>

          {!isCollapsed && !fullPage && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={resetHeight}
                title="Reset terminal height to 220px"
                aria-label="Reset terminal height to 220 pixels"
                data-testid="terminal-reset-height"
                className="inline-flex items-center gap-1 rounded border border-pw-border px-1.5 py-1 text-[9px] text-slate-400 hover:bg-slate-700 hover:text-white"
              >
                <RotateCcw className="h-3 w-3" /> <span className="hidden sm:inline">Reset</span>
              </button>
              <button
                type="button"
                onClick={toggleMaximize}
                title={isMaximized ? 'Restore previous terminal height' : 'Maximize terminal to 65vh'}
                aria-label={isMaximized ? 'Restore terminal height' : 'Maximize terminal to 65vh'}
                data-testid="terminal-maximize-toggle"
                className="inline-flex items-center gap-1 rounded border border-pw-border px-1.5 py-1 text-[9px] text-slate-400 hover:bg-slate-700 hover:text-white"
              >
                {isMaximized ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
                <span className="hidden sm:inline">{isMaximized ? 'Restore' : 'Maximize'}</span>
              </button>
            </div>
          )}

          {!fullPage && (
            <button
              type="button"
              onClick={() => setIsCollapsed((collapsed) => !collapsed)}
              title={isCollapsed ? 'Expand terminal' : 'Minimize / Collapse to Header Bar'}
              aria-label={isCollapsed ? 'Expand terminal' : 'Minimize / Collapse to Header Bar'}
              aria-expanded={!isCollapsed}
              data-testid="terminal-collapse-toggle"
              className="ml-auto inline-flex shrink-0 items-center gap-1 rounded border border-pw-border px-1.5 py-1 text-[9px] text-slate-400 hover:bg-slate-700 hover:text-white"
            >
              {isCollapsed ? <Maximize2 className="h-3 w-3" /> : <Minimize2 className="h-3 w-3" />}
              <span className="hidden sm:inline">{isCollapsed ? 'Expand' : 'Minimize'}</span>
            </button>
          )}
        </div>

        {(!isCollapsed || fullPage) && (
          <div className="flex flex-wrap items-center gap-2 px-3 pb-1.5">
            <div className="flex items-center gap-1 text-[11px]" role="group" aria-label="Terminal log filter">
              {(['all', 'errors', 'passed'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFilter(value)}
                  aria-pressed={filter === value}
                  className={`rounded px-2 py-0.5 capitalize ${filter === value ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  {value}
                </button>
              ))}
            </div>
            <RunHealthStrip active={isRunning} />
            <div className="relative">
              <Search className="absolute left-2 top-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Filter output..."
                aria-label="Filter terminal output"
                className="w-28 rounded border border-pw-border bg-pw-navy py-0.5 pl-7 pr-2 text-xs text-slate-200 focus:border-sky-500 focus:outline-none sm:w-40"
              />
            </div>
            <label className="flex cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] text-slate-400">
              <input type="checkbox" checked={autoScroll} onChange={(event) => setAutoScroll(event.target.checked)} className="rounded border-slate-600" />
              Auto-scroll
            </label>
            {isRunning && (
              <button type="button" onClick={onStopExecution} className="flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-xs font-medium text-white hover:bg-rose-500">
                <Square className="h-3 w-3 fill-current" /> Stop
              </button>
            )}
            <button type="button" onClick={handleCopy} title="Copy Output" aria-label="Copy terminal output" className="p-1 text-slate-400 hover:text-white">
              <Copy className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={onClear} title="Clear Terminal" aria-label="Clear terminal" className="p-1 text-slate-400 hover:text-white">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
            <div className="ml-auto flex shrink-0 items-center gap-1 rounded-lg border border-pw-border/80 bg-black/20 p-0.5" data-testid={`panel-controls-${panelId}`}>
              <button type="button" onClick={() => setZoomLevel(zoom - ZOOM_STEP)} disabled={zoom <= MIN_ZOOM} title="Zoom out 10%" aria-label="Zoom out" className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35">
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => setZoomLevel(100)} title="Reset font zoom to 100%" aria-label={`Reset zoom to 100 percent; current zoom ${zoom} percent`} data-testid={`panel-zoom-reset-${panelId}`} className={`min-w-10 rounded px-1 py-0.5 text-[9px] font-bold tabular-nums ${zoom === 100 ? 'bg-slate-700 text-slate-300' : 'bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'}`}>
                {zoom}%
              </button>
              <button type="button" onClick={() => setZoomLevel(zoom + ZOOM_STEP)} disabled={zoom >= MAX_ZOOM} title="Zoom in 10%" aria-label="Zoom in" className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35">
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </header>

      {(!isCollapsed || fullPage) && (
        <div ref={scrollBodyRef} data-testid="live-terminal-log-body" className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-[#070B14]">
          <div className="min-h-full min-w-0 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap" style={{ zoom: zoom / 100 }}>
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
          </div>
        </div>
      )}
    </section>
  );
};
