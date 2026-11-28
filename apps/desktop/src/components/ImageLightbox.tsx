import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  CSSProperties,
  KeyboardEvent,
  PointerEvent,
  WheelEvent,
} from "react";
import { RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 5;
const ZOOM_STEP = 0.25;

const SUPPORTS_CLOSED_BY =
  typeof HTMLDialogElement !== "undefined" &&
  "closedBy" in HTMLDialogElement.prototype;

export interface ImageLightboxProps {
  src: string;
  alt: string;
  label: string;
  onClose: () => void;
}

/** Modal image/SVG lightbox with fit-to-viewport scaling, zoom, and pointer panning. */
export function ImageLightbox({ src, alt, label, onClose }: ImageLightboxProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const centerRef = useRef<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const pressedOutsideRef = useRef(false);

  const [aspectRatio, setAspectRatio] = useState(16 / 9);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    try {
      dialog.showModal();
    } catch {
      // Ignore if already open or detached
    }
  }, []);

  const syncAspectRatio = () => {
    const img = imgRef.current;
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setAspectRatio(img.naturalWidth / img.naturalHeight);
    }
  };

  useLayoutEffect(() => {
    setZoom(1);
    syncAspectRatio();
  }, [src]);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el || !centerRef.current) return;
    const { x, y } = centerRef.current;
    el.scrollTo(
      x * el.scrollWidth - el.clientWidth / 2,
      y * el.scrollHeight - el.clientHeight / 2
    );
    centerRef.current = null;
  }, [zoom]);

  const changeZoom = (rawNext: number) => {
    const el = viewportRef.current;
    const next = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, rawNext)) * 100) / 100;
    if (!el || next === zoom) return;
    const sw = el.scrollWidth || 1;
    const sh = el.scrollHeight || 1;
    centerRef.current = {
      x: (el.scrollLeft + el.clientWidth / 2) / sw,
      y: (el.scrollTop + el.clientHeight / 2) / sh,
    };
    setZoom(next);
  };

  const isOutsideDialog = (event: PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (
      event.pointerType === "touch" ||
      event.button !== 0 ||
      !event.isPrimary ||
      (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)
    ) {
      return;
    }
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    el.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const prev = dragRef.current;
    if (!prev || prev.id !== event.pointerId) return;
    event.currentTarget.scrollBy(prev.x - event.clientX, prev.y - event.clientY);
    dragRef.current = { id: prev.id, x: event.clientX, y: event.clientY };
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    changeZoom(zoom + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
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

  const isSvg = src.startsWith("data:image/svg+xml");

  return (
    <dialog
      ref={dialogRef}
      className="image-lightbox"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={(event) => {
        event.currentTarget.returnValue = "";
        onClose();
      }}
      onPointerDown={(event) => {
        if (SUPPORTS_CLOSED_BY) return;
        pressedOutsideRef.current = isOutsideDialog(event);
      }}
      onPointerUp={(event) => {
        if (SUPPORTS_CLOSED_BY) return;
        if (pressedOutsideRef.current && isOutsideDialog(event)) {
          dialogRef.current?.close();
        }
        pressedOutsideRef.current = false;
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="image-lightbox-header">
        <h2 id={titleId} className="image-lightbox-title" title={label}>
          {label}
        </h2>
        <div className="image-lightbox-controls" role="group" aria-label="画像ズーム操作">
          <button
            type="button"
            className="image-lightbox-btn"
            aria-label="縮小"
            title="縮小 (- / ⌘+ホイール)"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => changeZoom(zoom - ZOOM_STEP)}
          >
            <ZoomOut size={16} aria-hidden="true" />
          </button>
          <span className="image-lightbox-zoom-readout" aria-live="polite">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="image-lightbox-btn"
            aria-label="拡大"
            title="拡大 (+ / ⌘+ホイール)"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => changeZoom(zoom + ZOOM_STEP)}
          >
            <ZoomIn size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="image-lightbox-btn"
            aria-label="全体表示"
            title="全体表示 (0)"
            disabled={zoom === 1}
            onClick={() => changeZoom(1)}
          >
            <RotateCcw size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            autoFocus
            className="image-lightbox-btn image-lightbox-close"
            aria-label="閉じる"
            title="閉じる (Esc)"
            onClick={() => dialogRef.current?.close()}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        ref={viewportRef}
        className="image-lightbox-viewport"
        tabIndex={0}
        role="region"
        aria-label="拡大画像ビューア"
        data-zoomed={zoom > 1}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onLostPointerCapture={() => {
          dragRef.current = null;
        }}
        onDoubleClick={() => changeZoom(zoom === 1 ? 2 : 1)}
        onWheel={handleWheel}
      >
        <div
          className="image-lightbox-canvas"
          style={
            {
              "--image-ratio": aspectRatio,
              "--image-zoom": zoom,
            } as CSSProperties
          }
        >
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            data-svg={isSvg ? "true" : undefined}
            draggable={false}
            onLoad={syncAspectRatio}
          />
        </div>
      </div>
    </dialog>
  );
}
