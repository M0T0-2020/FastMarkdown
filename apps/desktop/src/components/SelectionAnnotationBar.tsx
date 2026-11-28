import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  BookmarkCheck,
  Check,
  HelpCircle,
  Highlighter,
  Lightbulb,
  MessageSquarePlus,
  Quote,
  X,
} from "lucide-react";
import { ANNOTATION_KINDS, ANNOTATION_KIND_META } from "../annotations";
import type { AnnotationKind, CreateAnnotationInput } from "../types";
import { extractSelectionAnchor, type ExtractedSelectionAnchor } from "./annotationDom";

function KindIcon({ kind, size = 13 }: { kind: AnnotationKind; size?: number }) {
  switch (kind) {
    case "important":
      return <Highlighter size={size} aria-hidden="true" />;
    case "question":
      return <HelpCircle size={size} aria-hidden="true" />;
    case "insight":
      return <Lightbulb size={size} aria-hidden="true" />;
    case "reference":
      return <Quote size={size} aria-hidden="true" />;
  }
}

interface SelectionAnnotationBarProps {
  active: boolean;
  noteId: string;
  articleRef: React.RefObject<HTMLElement>;
  viewportRef: React.RefObject<HTMLDivElement>;
  onCreate: (input: CreateAnnotationInput) => Promise<unknown>;
}

export const SelectionAnnotationBar: React.FC<SelectionAnnotationBarProps> = React.memo(({
  active,
  noteId,
  articleRef,
  viewportRef,
  onCreate,
}) => {
  const [anchor, setAnchor] = useState<ExtractedSelectionAnchor | null>(null);
  const anchorRef = useRef<ExtractedSelectionAnchor | null>(anchor);
  anchorRef.current = anchor;
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftKind, setDraftKind] = useState<AnnotationKind>("important");
  const [draftComment, setDraftComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const commentId = useId();

  const dismiss = useCallback(() => {
    setAnchor(null);
    setComposerOpen(false);
    setDraftComment("");
    setSaving(false);
  }, []);

  useEffect(() => {
    dismiss();
  }, [active, noteId, dismiss]);

  const syncSelection = useCallback(() => {
    if (!active || composerOpen) return;
    const article = articleRef.current;
    if (!article) {
      setAnchor(null);
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
      setAnchor(null);
      return;
    }
    const extracted = extractSelectionAnchor(article, selection);
    if (!extracted) {
      setAnchor(null);
      return;
    }
    setAnchor(extracted);
  }, [active, articleRef, composerOpen]);

  useEffect(() => {
    if (!active) return;
    const viewport = viewportRef.current;
    if (!viewport) return;

    let frameId: number | null = null;
    const scheduleSync = () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        frameId = null;
        syncSelection();
      });
    };

    const onPointerUp = (event: PointerEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return;
      scheduleSync();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return;
      if (event.shiftKey || event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowDown") {
        scheduleSync();
      }
    };
    const onSelectionChange = () => {
      if (composerOpen || !anchorRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setAnchor(null);
      }
    };

    viewport.addEventListener("pointerup", onPointerUp);
    viewport.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      viewport.removeEventListener("pointerup", onPointerUp);
      viewport.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [active, composerOpen, syncSelection, viewportRef]);

  // Only watch scroll / outside clicks while the selection toolbar or composer is actually open
  useEffect(() => {
    if (!active || !anchor) return;
    const viewport = viewportRef.current;
    if (!viewport) return;

    const onScroll = () => {
      if (!composerOpen) setAnchor(null);
    };
    const onPointerDownOutside = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node) && composerOpen) {
        dismiss();
      }
    };

    viewport.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("pointerdown", onPointerDownOutside);

    return () => {
      viewport.removeEventListener("scroll", onScroll);
      document.removeEventListener("pointerdown", onPointerDownOutside);
    };
  }, [active, anchor, composerOpen, dismiss, viewportRef]);

  // Roving tabindex fallback only when native focusgroup is unsupported
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || !anchor || composerOpen) return;
    if ("focusGroup" in HTMLElement.prototype) return;

    const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>("button"));
    if (buttons.length === 0) return;
    buttons.forEach((btn, idx) => {
      btn.tabIndex = idx === 0 ? 0 : -1;
    });

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (!(target instanceof HTMLButtonElement) || !buttons.includes(target)) return;
      buttons.forEach((btn) => {
        btn.tabIndex = btn === target ? 0 : -1;
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (idx < 0) return;
      const rtl = getComputedStyle(bar).direction === "rtl";
      let nextIdx: number | null = null;
      if (event.key === "ArrowRight") nextIdx = (idx + (rtl ? -1 : 1) + buttons.length) % buttons.length;
      else if (event.key === "ArrowLeft") nextIdx = (idx + (rtl ? 1 : -1) + buttons.length) % buttons.length;
      else if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = buttons.length - 1;
      if (nextIdx !== null) {
        event.preventDefault();
        buttons[nextIdx]?.focus();
      }
    };

    bar.addEventListener("focusin", onFocusIn);
    bar.addEventListener("keydown", onKeyDown);
    return () => {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("keydown", onKeyDown);
    };
  }, [anchor, composerOpen]);

  useLayoutEffect(() => {
    if (!anchor || !containerRef.current) return;
    const box = containerRef.current.getBoundingClientRect();
    const viewRect = viewportRef.current?.getBoundingClientRect();
    const minLeft = Math.max(12, viewRect ? viewRect.left + 8 : 12);
    const maxLeft = Math.min(window.innerWidth - box.width - 12, viewRect ? viewRect.right - box.width - 8 : window.innerWidth - box.width - 12);
    const centerLeft = anchor.rect.left + anchor.rect.width / 2 - box.width / 2;
    const clampedLeft = Math.max(minLeft, Math.min(Math.max(minLeft, maxLeft), centerLeft));

    const minTop = Math.max(52, viewRect ? viewRect.top + 8 : 52);
    const aboveTop = anchor.rect.top - box.height - 10;
    const belowTop = anchor.rect.bottom + 10;
    const resolvedTop =
      aboveTop >= minTop
        ? aboveTop
        : Math.min(window.innerHeight - box.height - 12, belowTop);

    setCoords({
      left: Math.round(clampedLeft),
      top: Math.round(Math.max(12, resolvedTop)),
    });
  }, [anchor, composerOpen, viewportRef]);

  useEffect(() => {
    if (composerOpen) {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }, [composerOpen]);

  const submitAnnotation = async (kind: AnnotationKind, comment: string) => {
    if (!anchor || saving) return;
    setSaving(true);
    try {
      await onCreate({
        note_id: noteId,
        kind,
        quote: anchor.quote,
        prefix: anchor.prefix,
        suffix: anchor.suffix,
        start_offset: anchor.start_offset,
        end_offset: anchor.end_offset,
        heading: anchor.heading,
        start_line: anchor.start_line,
        comment: comment.trim(),
      });
      window.getSelection()?.removeAllRanges();
      dismiss();
    } finally {
      setSaving(false);
    }
  };

  if (!active || !anchor) return null;

  return (
    <div
      ref={containerRef}
      className={`selection-annotation-bar ${composerOpen ? "with-composer" : ""}`}
      style={{ left: coords.left, top: coords.top }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      {!composerOpen ? (
        <div
          ref={toolbarRef}
          className="selection-annotation-bar-row"
          role="toolbar"
          aria-label="ハイライトとメモの追加"
          {...({ focusgroup: "toolbar wrap" } as Record<string, string>)}
        >
          <div className="selection-annotation-group" role="group" aria-label="ハイライト種別">
            {ANNOTATION_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                className={`selection-kind-btn kind-${kind}`}
                title={`${ANNOTATION_KIND_META[kind].label}: ${ANNOTATION_KIND_META[kind].description}`}
                disabled={saving}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void submitAnnotation(kind, "")}
              >
                <KindIcon kind={kind} />
                <span>{ANNOTATION_KIND_META[kind].shortLabel}</span>
              </button>
            ))}
          </div>
          <span className="selection-bar-sep" role="separator" aria-orientation="vertical" />
          <button
            type="button"
            className="selection-note-trigger"
            title="コメント・疑問メモを付けて保存"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDraftKind("question");
              setComposerOpen(true);
            }}
          >
            <MessageSquarePlus size={13} aria-hidden="true" />
            <span>メモ付き</span>
          </button>
        </div>
      ) : (
        <form
          className="annotation-composer"
          onSubmit={(e) => {
            e.preventDefault();
            const currentComment = textareaRef.current?.value ?? draftComment;
            void submitAnnotation(draftKind, currentComment);
          }}
        >
          <div className="annotation-composer-head">
            <span className="annotation-composer-title">
              <BookmarkCheck size={13} aria-hidden="true" />
              <span>精読メモを追加</span>
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label="メモ入力を閉じる"
              title="閉じる (Esc)"
              onClick={dismiss}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          <blockquote className="annotation-composer-quote" title={anchor.quote}>
            {anchor.quote.length > 120 ? `${anchor.quote.slice(0, 120)}…` : anchor.quote}
          </blockquote>

          <div
            className="annotation-composer-kinds"
            role="group"
            aria-label="メモの種別"
          >
            {ANNOTATION_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                className={`annotation-kind-pill kind-${kind}`}
                aria-pressed={draftKind === kind}
                onClick={() => setDraftKind(kind)}
              >
                <KindIcon kind={kind} size={12} />
                <span>{ANNOTATION_KIND_META[kind].label}</span>
              </button>
            ))}
          </div>

          <label className="sr-only" htmlFor={commentId}>
            余白メモの内容
          </label>
          <textarea
            id={commentId}
            ref={textareaRef}
            className="annotation-composer-textarea"
            rows={3}
            placeholder="疑問点、自分の言葉での要約、根拠メモを入力…"
            value={draftComment}
            onChange={(e) => setDraftComment(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                const currentComment = textareaRef.current?.value ?? draftComment;
                void submitAnnotation(draftKind, currentComment);
              }
            }}
          />

          <div className="annotation-composer-actions">
            <span className="annotation-composer-hint">⌘/Ctrl+Enter で保存</span>
            <button
              type="button"
              className="secondary-btn mini"
              onClick={dismiss}
            >
              キャンセル
            </button>
            <button
              type="submit"
              className="primary-btn mini"
              disabled={saving}
            >
              <Check size={13} aria-hidden="true" />
              <span>保存</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
});
