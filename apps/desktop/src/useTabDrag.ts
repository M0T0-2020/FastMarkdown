import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "./api";
import { computeTabReorderSlot, isDetachDrop, type TabSlotMetric } from "./tabDragGeometry";
import type { ThemeMode } from "./types";

export interface TabDropIndicator {
  tabId: string;
  side: "left" | "right";
  insertBeforeId: string | null;
  targetTitle: string;
}

export interface TabDragOptions {
  theme?: ThemeMode;
  detached?: boolean;
  tabCount?: number;
  onCancel?: (title: string) => void;
}

export interface TabDragVisual {
  sourceTabId: string;
  x: number;
  y: number;
  detach: boolean;
  target: string | null;
  targetTitle: string | null;
  checking: boolean;
  title: string;
  osGhost: boolean;
  dropIndicator: TabDropIndicator | null;
}

function sameDropIndicator(a: TabDropIndicator | null, b: TabDropIndicator | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.tabId === b.tabId && a.side === b.side && a.insertBeforeId === b.insertBeforeId;
}

export function useTabDrag(
  reorder: (id: string, before: string | null) => void,
  detach: (id: string, targetWindow?: string) => Promise<void>,
  options: TabDragOptions = {}
) {
  const [dragging, setDragging] = useState<TabDragVisual | null>(null);
  const [error, setError] = useState<string | null>(null);
  const suppressClick = useRef(false);
  const suppressTimer = useRef<ReturnType<typeof setTimeout> | undefined>();
  const activePointerId = useRef<number | null>(null);
  const cleanup = useRef<() => void>(() => {});
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => () => {
    clearTimeout(suppressTimer.current);
    cleanup.current();
  }, []);

  const scheduleResetSuppressClick = () => {
    clearTimeout(suppressTimer.current);
    if (!suppressClick.current) return;
    suppressTimer.current = setTimeout(() => {
      suppressClick.current = false;
    }, 0);
  };

  const start = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    if (activePointerId.current !== null && activePointerId.current !== event.pointerId) return;
    event.preventDefault();
    cleanup.current();
    clearTimeout(suppressTimer.current);
    setError(null);
    suppressClick.current = false;
    const element = event.currentTarget;
    const strip = element.closest<HTMLElement>(".tabs-strip");
    if (!strip) return;
    const origin = { x: event.clientX, y: event.clientY };
    const pointerId = event.pointerId;
    activePointerId.current = pointerId;
    const draggedWidth = element.offsetWidth || 180;
    const title = element.querySelector(".tab-title")?.textContent?.trim() || "ドキュメント";
    const theme = optionsRef.current.theme ?? "dark";

    // Finish any in-flight FLIP animation on tabs so initial layout measurements stay crisp.
    strip.querySelectorAll<HTMLElement>("[data-note-tab]").forEach((tabEl) => {
      if (typeof tabEl.getAnimations === "function") {
        tabEl.getAnimations().forEach((anim) => anim.finish());
      }
    });

    let moved = false;
    let stopped = false;
    let pending = false;
    let latest: PointerEvent | null = null;
    let latestOutside = false;
    let latestIndicator: TabDropIndicator | null = null;
    let interval: ReturnType<typeof setInterval> | undefined;
    let scrollRaf: number | undefined;
    let lastScrollTime = 0;
    let osGhostRequested = false;
    let osGhostActive = false;
    let fallbackPreviewActive = false;
    let unlistenTarget: (() => void) | undefined;

    const getViewport = () => ({ width: window.innerWidth, height: window.innerHeight });

    const clearStripDropMarker = () => {
      strip.removeAttribute("data-drop");
      strip.style.removeProperty("--drop-x");
      strip.style.removeProperty("--drop-y");
      strip.style.removeProperty("--drop-h");
    };

    const resolveDropIndicator = (clientX: number): TabDropIndicator | null => {
      const stripRect = strip.getBoundingClientRect();
      const tabEls = Array.from(strip.querySelectorAll<HTMLElement>("[data-note-tab]"));
      const rtl = getComputedStyle(strip).direction === "rtl";
      const metrics: TabSlotMetric[] = tabEls.map((el) => {
        const left = el.offsetLeft;
        const width = el.offsetWidth;
        return {
          id: el.dataset.noteTab ?? "",
          left,
          right: left + width,
          midpoint: left + width / 2,
        };
      });

      const clampedClientX = Math.min(Math.max(clientX, stripRect.left), stripRect.right);
      const contentX = clampedClientX - stripRect.left - strip.clientLeft + strip.scrollLeft;
      const slot = computeTabReorderSlot(contentX, id, metrics, rtl);

      if (!slot) {
        clearStripDropMarker();
        return null;
      }

      const indicatorEl = tabEls.find((el) => el.dataset.noteTab === slot.indicatorTabId);
      const prevEl = slot.insertionIndex > 0 ? tabEls[slot.insertionIndex - 1] : null;
      const nextEl = slot.insertionIndex < tabEls.length ? tabEls[slot.insertionIndex] : null;

      let seamX: number | null = null;
      if (prevEl && nextEl) {
        const prevRect = prevEl.getBoundingClientRect();
        const nextRect = nextEl.getBoundingClientRect();
        seamX = rtl
          ? (nextRect.right + prevRect.left) / 2
          : (prevRect.right + nextRect.left) / 2;
      } else if (indicatorEl) {
        const indicatorRect = indicatorEl.getBoundingClientRect();
        seamX = slot.indicatorSide === "left" ? indicatorRect.left : indicatorRect.right;
      }

      if (seamX !== null && seamX >= stripRect.left - 2 && seamX <= stripRect.right + 2) {
        const dropX = Math.max(stripRect.left + 1.5, Math.min(stripRect.right - 1.5, seamX));
        strip.setAttribute("data-drop", slot.indicatorSide);
        strip.style.setProperty("--drop-x", `${dropX}px`);
        strip.style.setProperty("--drop-y", `${stripRect.top}px`);
        strip.style.setProperty("--drop-h", `${stripRect.height}px`);
      } else {
        clearStripDropMarker();
      }

      const targetTitle = indicatorEl?.querySelector(".tab-title")?.textContent?.trim() || "タブ";
      return {
        tabId: slot.indicatorTabId,
        side: slot.indicatorSide,
        insertBeforeId: slot.insertBeforeId,
        targetTitle,
      };
    };

    const stopAutoScroll = () => {
      if (scrollRaf !== undefined) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = undefined;
      }
      lastScrollTime = 0;
    };

    const computeScrollVelocity = (clientX: number, stripRect: DOMRect): number => {
      if (strip.scrollWidth <= strip.clientWidth) return 0;
      const edgeZone = Math.min(draggedWidth, stripRect.width / 3);
      if (edgeZone <= 0) return 0;
      const leftDepth = stripRect.left + edgeZone - clientX;
      if (leftDepth > 0 && strip.scrollLeft > 0) {
        return -Math.min(leftDepth / edgeZone, 1.8) * 420;
      }
      const rightDepth = clientX - (stripRect.right - edgeZone);
      const maxScroll = strip.scrollWidth - strip.clientWidth;
      if (rightDepth > 0 && strip.scrollLeft < maxScroll - 0.5) {
        return Math.min(rightDepth / edgeZone, 1.8) * 420;
      }
      return 0;
    };

    const autoScrollStep = (now: number) => {
      if (stopped || !moved || latestOutside || !latest) {
        stopAutoScroll();
        return;
      }
      const stripRect = strip.getBoundingClientRect();
      const velocity = computeScrollVelocity(latest.clientX, stripRect);
      if (velocity === 0) {
        stopAutoScroll();
        return;
      }

      const dt = lastScrollTime ? Math.min((now - lastScrollTime) / 1000, 0.05) : 0;
      lastScrollTime = now;

      if (dt > 0) {
        const before = strip.scrollLeft;
        strip.scrollLeft += velocity * dt;
        if (strip.scrollLeft === before) {
          stopAutoScroll();
          return;
        }
        const nextIndicator = resolveDropIndicator(latest.clientX);
        if (!sameDropIndicator(latestIndicator, nextIndicator)) {
          latestIndicator = nextIndicator;
          setDragging((state) => (state ? { ...state, dropIndicator: nextIndicator } : null));
        }
      }

      scrollRaf = requestAnimationFrame(autoScrollStep);
    };

    const ensureAutoScroll = (clientX: number, stripRect: DOMRect) => {
      if (stopped || !moved || latestOutside) {
        stopAutoScroll();
        return;
      }
      if (computeScrollVelocity(clientX, stripRect) === 0) {
        stopAutoScroll();
        return;
      }
      if (scrollRaf === undefined) {
        lastScrollTime = 0;
        scrollRaf = requestAnimationFrame(autoScrollStep);
      }
    };

    const stopFallbackPolling = () => {
      clearInterval(interval);
      interval = undefined;
    };

    const clearFallbackPreview = () => {
      stopFallbackPolling();
      if (!fallbackPreviewActive) return;
      fallbackPreviewActive = false;
      void api.previewTabDrop(null, null).catch(() => {});
    };

    const inspectTargetFallback = async () => {
      if (pending || stopped || !latest || osGhostActive || !latestOutside) return;
      const point = latest;
      const outside = isDetachDrop(point.clientX, point.clientY, strip.getBoundingClientRect(), getViewport());
      if (!outside) {
        clearFallbackPreview();
        return;
      }
      pending = true;
      fallbackPreviewActive = true;
      try {
        const target = await api.previewTabDrop(point.screenX, point.screenY, title);
        if (stopped) {
          fallbackPreviewActive = false;
          await api.previewTabDrop(null, null);
          return;
        }
        if (latest && !isDetachDrop(latest.clientX, latest.clientY, strip.getBoundingClientRect(), getViewport())) return;
        setDragging(state => state ? { ...state, target, checking: false } : null);
      } catch {
        if (!stopped) setDragging(state => state ? { ...state, target: null, checking: true } : null);
      } finally { pending = false; }
    };

    const startFallbackPolling = () => {
      if (stopped || osGhostActive || !latestOutside) return;
      if (interval === undefined) {
        interval = setInterval(() => void inspectTargetFallback(), 80);
      }
      void inspectTargetFallback();
    };

    const activateOsGhost = () => {
      if (osGhostRequested || osGhostActive || stopped) return;
      if (!isTauriRuntime()) {
        startFallbackPolling();
        return;
      }
      osGhostRequested = true;
      void api.startTabDragGhost(title, theme)
        .then((started) => {
          if (stopped) {
            if (started) void api.stopTabDragGhost().catch(() => {});
            return;
          }
          if (started) {
            osGhostActive = true;
            stopFallbackPolling();
            setDragging(state => state ? { ...state, osGhost: true, checking: false } : null);
          } else {
            osGhostRequested = false;
            startFallbackPolling();
          }
        })
        .catch(() => {
          osGhostRequested = false;
          if (!stopped && latestOutside) startFallbackPolling();
        });
    };

    const deactivateOsGhost = () => {
      clearFallbackPreview();
      if (!osGhostRequested && !osGhostActive) return;
      osGhostRequested = false;
      osGhostActive = false;
      setDragging(state => state ? { ...state, osGhost: false, target: null, targetTitle: null } : null);
      void api.stopTabDragGhost().catch(() => {});
    };

    if (isTauriRuntime()) {
      void listen<{ target?: string | null; targetTitle?: string | null }>("tab-drag-target", ({ payload }) => {
        if (stopped) return;
        setDragging(state => state ? {
          ...state,
          target: payload?.target ?? null,
          targetTitle: payload?.targetTitle ?? null,
          checking: false,
        } : null);
      }).then((fn) => {
        if (stopped) fn();
        else unlistenTarget = fn;
      }).catch(() => {});
    }

    try {
      element.setPointerCapture(pointerId);
    } catch {
      // Window listeners below remain active even if capture is unavailable.
    }

    const detachListeners = () => {
      stopped = true;
      if (activePointerId.current === pointerId) activePointerId.current = null;
      stopAutoScroll();
      stopFallbackPolling();
      clearStripDropMarker();
      document.documentElement.classList.remove("tab-drag-active");
      unlistenTarget?.();
      unlistenTarget = undefined;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      try {
        if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already released.
      }
      setDragging(null);
      cleanup.current = () => {};
    };

    const stopAndClear = () => {
      const hadGhost = osGhostRequested || osGhostActive;
      const hadFallback = fallbackPreviewActive;
      osGhostRequested = false;
      osGhostActive = false;
      fallbackPreviewActive = false;
      detachListeners();
      scheduleResetSuppressClick();
      if (hadGhost) {
        void api.stopTabDragGhost().catch(() => {});
      } else if (hadFallback) {
        void api.previewTabDrop(null, null).catch(() => {});
      }
    };

    const finishDrop = (e: PointerEvent) => {
      const hadGhost = osGhostRequested || osGhostActive;
      const hadFallback = fallbackPreviewActive;
      const shouldDetach =
        moved &&
        (hadGhost || isDetachDrop(e.clientX, e.clientY, strip.getBoundingClientRect(), getViewport()));
      const dropIndicator = !shouldDetach && moved ? resolveDropIndicator(e.clientX) : null;
      osGhostRequested = false;
      osGhostActive = false;
      fallbackPreviewActive = false;
      detachListeners();
      scheduleResetSuppressClick();

      if (shouldDetach) {
        const resolveTarget = hadGhost
          ? api.stopTabDragGhost()
          : (hadFallback ? api.previewTabDrop(null, null).catch(() => null) : Promise.resolve(null))
              .then(() => api.windowAtPoint(e.screenX, e.screenY));
        void resolveTarget
          .then((targetWindow) => {
            if (targetWindow) {
              return detach(id, targetWindow);
            }
            if (optionsRef.current.detached && (optionsRef.current.tabCount ?? 0) === 1 && isTauriRuntime()) {
              return api.moveCurrentWindowToCursor();
            }
            return detach(id, undefined);
          })
          .catch(() => setError("移動先を確認できませんでした。タブは元のウィンドウに保持しています。"));
      } else {
        if (hadGhost) void api.stopTabDragGhost().catch(() => {});
        else if (hadFallback) void api.previewTabDrop(null, null).catch(() => {});
        if (moved && dropIndicator) {
          reorder(id, dropIndicator.insertBeforeId);
        }
      }
    };

    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (moved && e.buttons === 0) {
        finishDrop(e);
        return;
      }
      if (!moved && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < 6) return;
      e.preventDefault();
      if (!moved) {
        document.documentElement.classList.add("tab-drag-active");
        window.getSelection()?.removeAllRanges();
      }
      moved = true;
      latest = e;
      suppressClick.current = true;
      const stripRect = strip.getBoundingClientRect();
      const outside = isDetachDrop(e.clientX, e.clientY, stripRect, getViewport());
      latestOutside = outside;

      if (outside) {
        stopAutoScroll();
        clearStripDropMarker();
        latestIndicator = null;
        activateOsGhost();
        if (!osGhostActive && !osGhostRequested) {
          void inspectTargetFallback();
        }
      } else {
        deactivateOsGhost();
        latestIndicator = resolveDropIndicator(e.clientX);
        ensureAutoScroll(e.clientX, stripRect);
      }

      const previewY = outside
        ? e.clientY
        : Math.max(e.clientY, stripRect.bottom - 12);

      setDragging(previous => ({
        sourceTabId: id,
        x: Math.min(Math.max(0, e.clientX), Math.max(0, window.innerWidth - 310)),
        y: Math.min(Math.max(0, previewY), Math.max(0, window.innerHeight - 70)),
        detach: outside,
        target: outside && previous?.detach ? previous.target : null,
        targetTitle: outside && previous?.detach ? previous.targetTitle : null,
        checking: !outside || osGhostActive ? false : (outside !== previous?.detach ? true : previous?.checking ?? true),
        title,
        osGhost: osGhostActive,
        dropIndicator: latestIndicator,
      }));
    };

    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      finishDrop(e);
    };

    const cancelDrag = (announceCancel: boolean) => {
      const wasMoved = moved;
      suppressClick.current = wasMoved;
      stopAndClear();
      scheduleResetSuppressClick();
      if (wasMoved) {
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (announceCancel) {
          optionsRef.current.onCancel?.(title);
        }
      }
    };

    const cancel = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      cancelDrag(false);
    };

    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelDrag(true);
      }
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    cleanup.current = stopAndClear;
  };

  return { start, dragging, suppressClick, error };
}
