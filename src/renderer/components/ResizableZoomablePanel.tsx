import React, { ReactNode, PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, ZoomIn, ZoomOut } from 'lucide-react';

interface PanelPreferences {
  zoom: number;
  width?: number;
  height?: number;
  expandedWidth?: number;
  expandedHeight?: number;
}

interface ResizableZoomablePanelProps {
  /** Stable per-surface ID. Zoom and size are stored independently for every panel. */
  panelId: string;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Surface-specific actions (filters, stop buttons, tabs) placed beside the title. */
  toolbar?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  defaultWidth?: number;
  defaultHeight?: number;
  minWidth?: number;
  minHeight?: number;
}

const MIN_ZOOM = 70;
const MAX_ZOOM = 180;
const ZOOM_STEP = 10;

function safePanelId(value: string): string {
  return String(value || 'panel').slice(0, 180);
}

function loadPreferences(panelId: string): PanelPreferences {
  const fallback: PanelPreferences = { zoom: 100 };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(`pacc.resizable-panel.${safePanelId(panelId)}`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const numeric = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : undefined;
    const zoom = numeric(parsed?.zoom);
    return {
      zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom ?? 100))),
      ...(numeric(parsed?.width) ? { width: numeric(parsed.width) } : {}),
      ...(numeric(parsed?.height) ? { height: numeric(parsed.height) } : {}),
      ...(numeric(parsed?.expandedWidth) ? { expandedWidth: numeric(parsed.expandedWidth) } : {}),
      ...(numeric(parsed?.expandedHeight) ? { expandedHeight: numeric(parsed.expandedHeight) } : {}),
    };
  } catch {
    return fallback;
  }
}

export const ResizableZoomablePanel: React.FC<ResizableZoomablePanelProps> = ({
  panelId,
  title,
  subtitle,
  toolbar,
  children,
  className = '',
  bodyClassName = '',
  defaultWidth,
  defaultHeight,
  minWidth = 240,
  minHeight = 120,
}) => {
  const [preferences, setPreferences] = useState<PanelPreferences>(() => loadPreferences(panelId));
  const [isExpanded, setIsExpanded] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const loadedPanelIdRef = useRef(panelId);

  useEffect(() => {
    if (loadedPanelIdRef.current !== panelId) {
      loadedPanelIdRef.current = panelId;
      setPreferences(loadPreferences(panelId));
      return;
    }
    try {
      window.localStorage.setItem(`pacc.resizable-panel.${safePanelId(panelId)}`, JSON.stringify(preferences));
    } catch {
      // Storage can be disabled or quota-limited; the current panel still works in memory.
    }
  }, [panelId, preferences]);

  useEffect(() => {
    if (!isExpanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isExpanded]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const setZoom = (next: number) => {
    setPreferences((previous) => ({ ...previous, zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(next))) }));
  };

  const beginResize = (axis: 'x' | 'y' | 'both', event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragCleanupRef.current?.();
    const bounds = rootRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const startWidth = bounds.width;
    const startHeight = bounds.height;
    const expandedMode = isExpanded;
    const onMove = (pointer: PointerEvent) => {
      const maxWidth = Math.max(minWidth, window.innerWidth * (expandedMode ? 0.94 : 1));
      const maxHeight = Math.max(minHeight, window.innerHeight * (expandedMode ? 0.9 : 0.92));
      setPreferences((previous) => {
        const next = { ...previous };
        if (axis === 'x' || axis === 'both') {
          const width = Math.max(minWidth, Math.min(maxWidth, startWidth + pointer.clientX - startX));
          if (expandedMode) next.expandedWidth = width;
          else next.width = width;
        }
        if (axis === 'y' || axis === 'both') {
          const height = Math.max(minHeight, Math.min(maxHeight, startHeight + pointer.clientY - startY));
          if (expandedMode) next.expandedHeight = height;
          else next.height = height;
        }
        return next;
      });
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      dragCleanupRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    dragCleanupRef.current = onEnd;
  };

  const panelStyle: React.CSSProperties = isExpanded
    ? {
        width: preferences.expandedWidth ? `${preferences.expandedWidth}px` : '94vw',
        height: preferences.expandedHeight ? `${preferences.expandedHeight}px` : '90vh',
        maxWidth: '94vw',
        maxHeight: '90vh',
        minWidth: `${minWidth}px`,
        minHeight: `${minHeight}px`,
      }
    : {
        ...(preferences.width || defaultWidth ? { width: `${preferences.width || defaultWidth}px` } : { width: '100%' }),
        ...(preferences.height || defaultHeight ? { height: `${preferences.height || defaultHeight}px` } : {}),
        maxWidth: '100%',
        minWidth: 0,
        ...(preferences.height || defaultHeight ? { minHeight: `${minHeight}px` } : {}),
      };

  const controls = (
    <div className="ml-auto flex shrink-0 items-center gap-1 rounded-lg border border-pw-border/80 bg-black/20 p-0.5" data-testid={`panel-controls-${safePanelId(panelId)}`}>
      <button type="button" onClick={() => setZoom(preferences.zoom - ZOOM_STEP)} disabled={preferences.zoom <= MIN_ZOOM} title="Zoom out 10%" aria-label="Zoom out" className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35">
        <ZoomOut className="h-3.5 w-3.5" />
      </button>
      <button type="button" onClick={() => setZoom(100)} title="Reset font zoom to 100%" aria-label={`Reset zoom to 100 percent; current zoom ${preferences.zoom} percent`} data-testid={`panel-zoom-reset-${safePanelId(panelId)}`} className={`min-w-10 rounded px-1 py-0.5 text-[9px] font-bold tabular-nums ${preferences.zoom === 100 ? 'bg-slate-700 text-slate-300' : 'bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'}`}>
        {preferences.zoom}%
      </button>
      <button type="button" onClick={() => setZoom(preferences.zoom + ZOOM_STEP)} disabled={preferences.zoom >= MAX_ZOOM} title="Zoom in 10%" aria-label="Zoom in" className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-35">
        <ZoomIn className="h-3.5 w-3.5" />
      </button>
      <span className="mx-0.5 h-4 w-px bg-pw-border" />
      <button type="button" onClick={() => setIsExpanded((expanded) => !expanded)} title={isExpanded ? 'Close expanded panel' : 'Expand panel'} aria-label={isExpanded ? 'Close expanded panel' : 'Expand panel'} data-testid={`panel-expand-${safePanelId(panelId)}`} className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white">
        {isExpanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
      </button>
    </div>
  );

  const resizeHandles = (
    <>
      <div role="separator" aria-label="Resize panel height" title="Drag to resize height" onPointerDown={(event) => beginResize('y', event)} className="absolute bottom-0 left-1/2 z-20 flex h-3 w-20 -translate-x-1/2 cursor-ns-resize items-center justify-center touch-none">
        <span className="h-1 w-9 rounded-full bg-slate-500/60 hover:bg-sky-400" />
      </div>
      <div role="separator" aria-label="Resize panel width" title="Drag to resize width" onPointerDown={(event) => beginResize('x', event)} className="absolute right-0 top-1/2 z-20 flex h-16 w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center touch-none">
        <span className="h-8 w-1 rounded-full bg-slate-500/60 hover:bg-sky-400" />
      </div>
      <div role="separator" aria-label="Resize panel width and height" title="Drag to resize width and height" onPointerDown={(event) => beginResize('both', event)} className="absolute bottom-0 right-0 z-30 flex h-5 w-5 cursor-nwse-resize items-end justify-end touch-none p-0.5">
        <span className="h-3 w-3 border-b-2 border-r-2 border-slate-500/80 hover:border-sky-400" />
      </div>
    </>
  );

  const frame = (
    <div
      ref={rootRef}
      role={isExpanded ? 'dialog' : 'region'}
      aria-modal={isExpanded ? true : undefined}
      aria-label={typeof title === 'string' ? title : `Resizable panel ${panelId}`}
      style={panelStyle}
      className={`relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-pw-border bg-pw-panel shadow-sm ${className}`}
      data-testid={`resizable-panel-${safePanelId(panelId)}`}
      data-zoom={preferences.zoom}
    >
      <div className="relative z-10 flex shrink-0 flex-wrap items-center gap-2 border-b border-pw-border bg-slate-900/75 px-3 py-2">
        {(title || subtitle) && <div className="min-w-0 shrink-0">{title && <div className="text-[10px] font-bold uppercase tracking-wider text-slate-200">{title}</div>}{subtitle && <div className="truncate text-[9px] text-slate-500">{subtitle}</div>}</div>}
        {toolbar && <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{toolbar}</div>}
        {controls}
      </div>
      <div className={`min-h-0 flex-1 overflow-auto ${bodyClassName}`}>
        <div className="min-h-full min-w-0" style={{ zoom: preferences.zoom / 100 }}>{children}</div>
      </div>
      {resizeHandles}
    </div>
  );

  if (!isExpanded) return frame;
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/80 p-[3vw]" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setIsExpanded(false); }}>
      {frame}
    </div>
  );
};

export default ResizableZoomablePanel;
