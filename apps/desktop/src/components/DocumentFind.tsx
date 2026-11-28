import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { findPreviewMatches, findTextMatches } from "./documentFindMatches";

type EditorFindBridge = typeof import("./editorFindBridge");
let cachedEditorBridge: EditorFindBridge | null = null;
let editorBridgePromise: Promise<EditorFindBridge> | null = null;

function loadEditorFindBridge(): Promise<EditorFindBridge> {
  if (cachedEditorBridge) return Promise.resolve(cachedEditorBridge);
  if (!editorBridgePromise) {
    editorBridgePromise = import("./editorFindBridge").then((mod) => {
      cachedEditorBridge = mod;
      return mod;
    });
  }
  return editorBridgePromise;
}

type Matches =
  | { mode: "preview"; viewport: HTMLElement; ranges: Range[] }
  | {
      mode: "editor";
      editor: EditorView;
      bridge: EditorFindBridge;
      ranges: ReturnType<typeof findTextMatches>;
    };

export const DocumentFind = memo(function DocumentFind({ stage, tabId, editing, content }: {
  stage: RefObject<HTMLDivElement>;
  tabId: string | null;
  editing: boolean;
  content: string | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [matches, setMatches] = useState<Matches | null>(null);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!tabId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
        event.isComposing || event.key.toLowerCase() !== "f" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], dialog, .modal-backdrop')) return;
      event.preventDefault();
      if (!open) {
        previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpen(true);
      } else {
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, tabId]);

  const visible = open && Boolean(tabId);
  useLayoutEffect(() => {
    if (visible) {
      input.current?.focus();
      input.current?.select();
    }
  }, [visible]);

  useEffect(() => { setIndex(0); }, [tabId, editing]);

  useEffect(() => {
    if (!open || !tabId || !query || !stage.current) {
      setMatches(null);
      return;
    }
    if (editing) {
      let cancelled = false;
      const hostStage = stage.current;
      const runEditorFind = (bridge: EditorFindBridge) => {
        if (cancelled) return;
        const editor = bridge.getEditorViewFromStage(hostStage);
        if (editor) {
          setMatches({
            mode: "editor",
            editor,
            bridge,
            ranges: findTextMatches(editor.state.doc.toString(), query, matchCase),
          });
        } else {
          setMatches(null);
        }
      };

      if (cachedEditorBridge) {
        const bridge = cachedEditorBridge;
        const timer = setTimeout(() => runEditorFind(bridge), 60);
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }

      void loadEditorFindBridge().then(runEditorFind);
      return () => {
        cancelled = true;
      };
    }

    const viewport = stage.current.querySelector<HTMLElement>(".markdown-viewer-scroll:not([hidden])");
    const article = viewport?.querySelector<HTMLElement>(".markdown-article");
    if (!viewport || !article) {
      setMatches(null);
      return;
    }
    const updateMatches = () => setMatches({ mode: "preview", viewport, ranges: findPreviewMatches(article, query, matchCase) });
    updateMatches();
    let frameId: number | null = null;
    const scheduleUpdate = () => {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        updateMatches();
      });
    };
    const observer = new MutationObserver(scheduleUpdate);
    observer.observe(article, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [stage, open, tabId, editing, content, query, matchCase]);

  const count = matches?.ranges.length ?? 0;
  const active = count ? Math.min(index, count - 1) : 0;

  useEffect(() => {
    if (!matches || !count) return;
    if (matches.mode === "editor") {
      const { editor, bridge, ranges } = matches;
      return bridge.applyEditorFindMarks(editor, ranges, active);
    }
    const { viewport, ranges } = matches;
    const current = ranges[active];
    // Code blocks and Mermaid diagrams can scroll independently of the preview.
    for (let parent = current.startContainer.parentElement; parent && parent !== viewport; parent = parent.parentElement) {
      if (parent.scrollWidth <= parent.clientWidth && parent.scrollHeight <= parent.clientHeight) continue;
      const style = getComputedStyle(parent);
      const clip = parent.getBoundingClientRect();
      const hit = current.getBoundingClientRect();
      if (/auto|scroll/.test(style.overflowX) && (hit.left < clip.left || hit.right > clip.right)) {
        parent.scrollLeft += hit.left - clip.left - parent.clientWidth / 2;
      }
      if (/auto|scroll/.test(style.overflowY) && (hit.top < clip.top || hit.bottom > clip.bottom)) {
        parent.scrollTop += hit.top - clip.top - parent.clientHeight / 2;
      }
    }
    const bounds = current.getBoundingClientRect();
    const viewBounds = viewport.getBoundingClientRect();
    viewport.scrollBy(bounds.left - viewBounds.left - viewport.clientWidth / 2,
      bounds.top - viewBounds.top - viewport.clientHeight / 2);
    if (typeof Highlight !== "undefined" && CSS.highlights) {
      const all = new Highlight();
      all.priority = 10;
      ranges.forEach((range, i) => { if (i !== active) all.add(range); });
      const currentHighlight = new Highlight(current);
      currentHighlight.priority = 11;
      CSS.highlights.set("document-find-match", all);
      CSS.highlights.set("document-find-current", currentHighlight);
      return () => {
        CSS.highlights.delete("document-find-match");
        CSS.highlights.delete("document-find-current");
      };
    }
    // Older WebViews can still show the current result without modifying the preview DOM.
    const container = stage.current;
    if (!container) return;
    const overlay = document.createElement("div");
    overlay.className = "document-find-overlay";
    overlay.setAttribute("aria-hidden", "true");
    container.append(overlay);
    const paint = () => {
      const stageBounds = container.getBoundingClientRect();
      const clip = viewport.getBoundingClientRect();
      overlay.style.left = `${clip.left - stageBounds.left}px`;
      overlay.style.top = `${clip.top - stageBounds.top}px`;
      overlay.style.width = `${viewport.clientWidth}px`;
      overlay.style.height = `${viewport.clientHeight}px`;
      overlay.replaceChildren(...Array.from(current.getClientRects(), rect => {
        const box = document.createElement("span");
        box.style.left = `${rect.left - clip.left}px`;
        box.style.top = `${rect.top - clip.top}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
        return box;
      }));
    };
    paint();
    viewport.addEventListener("scroll", paint, true);
    const resize = new ResizeObserver(paint);
    resize.observe(viewport);
    return () => {
      viewport.removeEventListener("scroll", paint, true);
      resize.disconnect();
      overlay.remove();
    };
  }, [matches, count, active, stage]);

  const move = (direction: number) => {
    if (count) setIndex((active + direction + count) % count);
  };
  const close = () => {
    setOpen(false);
    const target = previousFocus.current;
    if (target?.isConnected && !target.closest("[hidden]") && target !== document.body) {
      target.focus({ preventScroll: true });
    } else {
      stage.current?.querySelector<HTMLElement>(".cm-content, .markdown-viewer-scroll:not([hidden])")?.focus({ preventScroll: true });
    }
  };

  if (!open || !tabId) return null;
  return (
    <div className="document-find" role="search" aria-label="ファイル内検索"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        } else if (event.key === "Enter" && event.target === input.current) {
          event.preventDefault();
          move(event.shiftKey ? -1 : 1);
        }
      }}>
      <div className="document-find-input">
        <input type="text" ref={input} value={query} placeholder="ファイル内を検索"
          aria-label="ファイル内を検索" onChange={event => { setQuery(event.target.value); setIndex(0); }} />
        <button type="button" title="大文字と小文字を区別" aria-label="大文字と小文字を区別"
          aria-pressed={matchCase} onClick={() => { setMatchCase(value => !value); setIndex(0); }}>Aa</button>
      </div>
      <output aria-live="polite">{query ? (count ? `${active + 1} / ${count}` : "一致なし") : ""}</output>
      <button type="button" aria-label="前の一致" title="前の一致 (Shift+Enter)" disabled={!count} onClick={() => move(-1)}><ChevronUp size={16} /></button>
      <button type="button" aria-label="次の一致" title="次の一致 (Enter)" disabled={!count} onClick={() => move(1)}><ChevronDown size={16} /></button>
      <button type="button" aria-label="検索を閉じる" title="閉じる (Esc)" onClick={close}><X size={16} /></button>
    </div>
  );
});
