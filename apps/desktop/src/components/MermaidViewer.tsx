import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent, WheelEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

export function MermaidViewer({ svgHtml }: { svgHtml: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const center = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [ratio, setRatio] = useState(1);
  const [zoom, setZoom] = useState(1);

  useLayoutEffect(() => {
    const box = canvas.current?.querySelector("svg")?.viewBox.baseVal;
    if (box?.width && box.height) setRatio(box.width / box.height);
    setZoom(1);
  }, [svgHtml]);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !center.current) return;
    const { x, y } = center.current;
    el.scrollTo(x * el.scrollWidth - el.clientWidth / 2, y * el.scrollHeight - el.clientHeight / 2);
    center.current = null;
  }, [zoom]);

  const changeZoom = (rawNext: number) => {
    const el = viewport.current;
    const next = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, rawNext)) * 100) / 100;
    if (!el || next === zoom) return;
    center.current = {
      x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
      y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
    };
    setZoom(next);
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (event.pointerType === "touch" || event.button !== 0 || !event.isPrimary ||
      (event.target instanceof Element && event.target.closest("a")) ||
      (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    el.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const previous = drag.current;
    if (!previous || previous.id !== event.pointerId) return;
    event.currentTarget.scrollBy(previous.x - event.clientX, previous.y - event.clientY);
    drag.current = { id: previous.id, x: event.clientX, y: event.clientY };
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    changeZoom(zoom + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      changeZoom(zoom + ZOOM_STEP);
    } else if (event.key === "-") {
      event.preventDefault();
      changeZoom(zoom - ZOOM_STEP);
    } else if (event.key === "0") {
      event.preventDefault();
      changeZoom(1);
    }
  };

  return (
    <div className="mermaid-viewer" style={{ "--diagram-ratio": ratio } as CSSProperties}>
      <div className="mermaid-svg-container" ref={viewport} tabIndex={0} role="region"
        aria-label="Mermaid 図" data-zoomed={zoom > 1}
        onPointerDown={startDrag} onPointerMove={moveDrag}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onLostPointerCapture={() => { drag.current = null; }}>
        <div className="mermaid-viewer-canvas" ref={canvas}
          style={{ "--diagram-zoom": zoom } as CSSProperties}
          dangerouslySetInnerHTML={{ __html: svgHtml }} />
      </div>
      {zoom !== 1 && (
        <span className="mermaid-zoom-badge" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
      )}
      <div className="mermaid-viewer-controls" role="group" aria-label="図の表示操作">
        <button type="button" aria-label="上に移動" title="上に移動" disabled={zoom <= 1}
          onClick={() => viewport.current?.scrollBy(0, -72)}><ChevronUp size={16} aria-hidden="true" /></button>
        <button type="button" aria-label="拡大" title="拡大 (+ / ⌘+ホイール)" disabled={zoom >= MAX_ZOOM}
          onClick={() => changeZoom(zoom + ZOOM_STEP)}><ZoomIn size={16} aria-hidden="true" /></button>
        <button type="button" aria-label="左に移動" title="左に移動" disabled={zoom <= 1}
          onClick={() => viewport.current?.scrollBy(-72, 0)}><ChevronLeft size={16} aria-hidden="true" /></button>
        <button type="button" aria-label="全体表示" title="全体表示 (0)" disabled={zoom === 1}
          onClick={() => changeZoom(1)}><RotateCcw size={15} aria-hidden="true" /></button>
        <button type="button" aria-label="右に移動" title="右に移動" disabled={zoom <= 1}
          onClick={() => viewport.current?.scrollBy(72, 0)}><ChevronRight size={16} aria-hidden="true" /></button>
        <button type="button" aria-label="下に移動" title="下に移動" disabled={zoom <= 1}
          onClick={() => viewport.current?.scrollBy(0, 72)}><ChevronDown size={16} aria-hidden="true" /></button>
        <button type="button" aria-label="縮小" title="縮小 (- / ⌘+ホイール)" disabled={zoom <= MIN_ZOOM}
          onClick={() => changeZoom(zoom - ZOOM_STEP)}><ZoomOut size={16} aria-hidden="true" /></button>
      </div>
    </div>
  );
}
