import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Edit3,
  HelpCircle,
  Highlighter,
  Lightbulb,
  Quote,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  ANNOTATION_KINDS,
  ANNOTATION_KIND_META,
  READING_STATUSES,
  READING_STATUS_META,
  formatStudyNotesMarkdown,
} from "../annotations";
import type {
  AnnotationKind,
  NoteAnnotation,
  ReadingStatus,
  UpdateAnnotationInput,
} from "../types";

function KindBadgeIcon({ kind, size = 12 }: { kind: AnnotationKind; size?: number }) {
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

interface AnnotationInspectorProps {
  noteId: string;
  title: string;
  relativePath: string;
  annotations: NoteAnnotation[];
  readingStatus: ReadingStatus;
  activeAnnotationId: string | null;
  unresolvedIds: Set<string>;
  onSetReadingStatus: (status: ReadingStatus) => Promise<void>;
  onSelectAnnotation: (annotationId: string) => void;
  onJumpToAnnotation: (annotation: NoteAnnotation) => void;
  onUpdateAnnotation: (input: UpdateAnnotationInput) => Promise<NoteAnnotation | null>;
  onDeleteAnnotation: (annotationId: string) => Promise<void>;
}

export const AnnotationInspector: React.FC<AnnotationInspectorProps> = React.memo(({
  noteId,
  title,
  relativePath,
  annotations,
  readingStatus,
  activeAnnotationId,
  unresolvedIds,
  onSetReadingStatus,
  onSelectAnnotation,
  onJumpToAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
}) => {
  const [kindFilter, setKindFilter] = useState<AnnotationKind | "all">("all");
  const [unresolvedOnly, setUnresolvedOnly] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState("");
  const [draftKind, setDraftKind] = useState<AnnotationKind>("important");
  const [savingId, setSavingId] = useState<string | null>(null);

  const listRef = useRef<HTMLUListElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>();
  const searchInputId = useId();
  const editTextareaId = useId();

  useEffect(() => {
    setEditingId(null);
    setDraftComment("");
  }, [noteId]);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  useEffect(() => {
    if (!activeAnnotationId || !listRef.current) return;
    const card = listRef.current.querySelector<HTMLElement>(
      `[data-annotation-id="${CSS.escape(activeAnnotationId)}"]`
    );
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeAnnotationId]);

  const counts = useMemo(() => {
    const byKind: Record<AnnotationKind, number> = {
      important: 0,
      question: 0,
      insight: 0,
      reference: 0,
    };
    let unresolved = 0;
    for (const item of annotations) {
      if (item.kind in byKind) byKind[item.kind]++;
      if (!item.resolved) unresolved++;
    }
    return { byKind, unresolved };
  }, [annotations]);

  const filteredAnnotations = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return annotations.filter((item) => {
      if (kindFilter !== "all" && item.kind !== kindFilter) return false;
      if (unresolvedOnly && item.resolved) return false;
      if (q) {
        const hay = `${item.quote} ${item.comment} ${item.heading}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [annotations, kindFilter, unresolvedOnly, filterQuery]);

  const handleCopyMarkdown = async () => {
    const md = formatStudyNotesMarkdown({
      title,
      relativePath,
      readingStatus,
      annotations,
    });
    try {
      await navigator.clipboard.writeText(md);
      setCopyStatus("精読メモをMarkdownとしてコピーしました");
    } catch {
      setCopyStatus("コピーできませんでした");
    }
    clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyStatus(""), 2400);
  };

  const beginEdit = (item: NoteAnnotation) => {
    setEditingId(item.id);
    setDraftKind(item.kind);
    setDraftComment(item.comment);
    onSelectAnnotation(item.id);
  };

  const saveEdit = async (item: NoteAnnotation) => {
    setSavingId(item.id);
    try {
      const nextComment = editTextareaRef.current?.value ?? draftComment;
      await onUpdateAnnotation({
        id: item.id,
        kind: draftKind,
        comment: nextComment,
      });
      setEditingId(null);
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="annotation-inspector">
      {/* Reading Status */}
      <div className="inspector-block">
        <div className="inspector-header">
          <span>理解ステータス</span>
          <span className="inspector-header-sub">元ファイル無変更</span>
        </div>
        <div
          className="reading-status-bar"
          role="group"
          aria-label="このノートの理解ステータス"
        >
          {READING_STATUSES.map((status) => (
            <button
              key={status}
              type="button"
              className={`reading-status-btn status-${status}`}
              aria-pressed={readingStatus === status}
              onClick={() => void onSetReadingStatus(status)}
            >
              {READING_STATUS_META[status].label}
            </button>
          ))}
        </div>
      </div>

      {/* Filters & Export */}
      <div className="inspector-block annotation-controls-block">
        <div className="annotation-summary-row">
          <span className="annotation-total-label">
            精読メモ ({annotations.length})
          </span>
          <button
            type="button"
            className="annotation-export-btn"
            onClick={() => void handleCopyMarkdown()}
            title="このノートのハイライトとメモをMarkdown形式でコピー"
          >
            <Copy size={12} aria-hidden="true" />
            <span>Markdownコピー</span>
          </button>
        </div>

        <p className="annotation-live-status" role="status" aria-live="polite">
          {copyStatus}
        </p>

        <div className="annotation-search-wrap">
          <Search size={12} aria-hidden="true" />
          <label htmlFor={searchInputId} className="sr-only">
            このノートのメモを検索
          </label>
          <input
            id={searchInputId}
            type="search"
            className="annotation-search-input"
            placeholder="引用・メモを絞り込み…"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
          />
          {filterQuery && (
            <button
              type="button"
              className="inline-clear-btn"
              aria-label="メモ検索をクリア"
              onClick={() => setFilterQuery("")}
            >
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="annotation-filter-row" role="group" aria-label="種別で絞り込み">
          <button
            type="button"
            className="annotation-filter-chip"
            aria-pressed={kindFilter === "all"}
            onClick={() => setKindFilter("all")}
          >
            すべて
          </button>
          {ANNOTATION_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`annotation-filter-chip kind-${kind}`}
              aria-pressed={kindFilter === kind}
              onClick={() => setKindFilter(kindFilter === kind ? "all" : kind)}
            >
              <span>{ANNOTATION_KIND_META[kind].shortLabel}</span>
              {counts.byKind[kind] > 0 && <small>{counts.byKind[kind]}</small>}
            </button>
          ))}
          <button
            type="button"
            className="annotation-filter-chip unresolved-chip"
            aria-pressed={unresolvedOnly}
            onClick={() => setUnresolvedOnly((v) => !v)}
          >
            <span>未解決のみ</span>
            {counts.unresolved > 0 && <small>{counts.unresolved}</small>}
          </button>
        </div>
      </div>

      {/* Cards */}
      <div className="annotation-cards-scroll">
        {annotations.length === 0 ? (
          <div className="annotation-empty-state">
            <Highlighter size={20} aria-hidden="true" />
            <p>
              本文のテキストを選択すると、元ファイルを変更せずにハイライトや疑問メモを残せます。
            </p>
          </div>
        ) : filteredAnnotations.length === 0 ? (
          <p className="annotation-empty-filtered">
            条件に一致する精読メモはありません。
          </p>
        ) : (
          <ul className="annotation-card-list" role="list" ref={listRef}>
            {filteredAnnotations.map((item) => {
              const isActive = activeAnnotationId === item.id;
              const isUnlinked = unresolvedIds.has(item.id);
              const isEditing = editingId === item.id;

              return (
                <li
                  key={item.id}
                  data-annotation-id={item.id}
                  className={`annotation-card kind-${item.kind} ${
                    item.resolved ? "is-resolved" : ""
                  } ${isActive ? "active" : ""}`}
                >
                  <div className="annotation-card-head">
                    <span className={`annotation-kind-badge kind-${item.kind}`}>
                      <KindBadgeIcon kind={item.kind} />
                      <span>{ANNOTATION_KIND_META[item.kind].label}</span>
                    </span>
                    <span className="annotation-card-heading truncate" title={item.heading || "冒頭"}>
                      {item.heading || "冒頭"}
                    </span>
                    <div className="annotation-card-actions">
                      <button
                        type="button"
                        className="annotation-resolve-btn"
                        aria-pressed={item.resolved}
                        title={item.resolved ? "未解決に戻す" : "解決済にする"}
                        aria-label={
                          item.resolved
                            ? `「${item.quote.slice(0, 20)}」を未解決に戻す`
                            : `「${item.quote.slice(0, 20)}」を解決済にする`
                        }
                        onClick={() =>
                          void onUpdateAnnotation({
                            id: item.id,
                            resolved: !item.resolved,
                          })
                        }
                      >
                        {item.resolved ? (
                          <CheckCircle2 size={14} aria-hidden="true" />
                        ) : (
                          <Circle size={14} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="annotation-delete-btn"
                        title="このメモを削除"
                        aria-label={`「${item.quote.slice(0, 20)}」の精読メモを削除`}
                        onClick={() => void onDeleteAnnotation(item.id)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {isUnlinked && (
                    <div className="annotation-stale-badge" title="本文変更により位置を再特定できませんでした">
                      <AlertCircle size={11} aria-hidden="true" />
                      <span>元テキスト変更</span>
                    </div>
                  )}

                  <button
                    type="button"
                    className="annotation-quote-btn"
                    onClick={() => onJumpToAnnotation(item)}
                    title="本文の該当箇所へ移動"
                  >
                    <span className="annotation-quote-text">{item.quote}</span>
                  </button>

                  {isEditing ? (
                    <div className="annotation-edit-box">
                      <div
                        className="annotation-composer-kinds"
                        role="group"
                        aria-label="種別を変更"
                      >
                        {ANNOTATION_KINDS.map((kind) => (
                          <button
                            key={kind}
                            type="button"
                            className={`annotation-kind-pill kind-${kind}`}
                            aria-pressed={draftKind === kind}
                            onClick={() => setDraftKind(kind)}
                          >
                            <span>{ANNOTATION_KIND_META[kind].shortLabel}</span>
                          </button>
                        ))}
                      </div>
                      <label htmlFor={`${editTextareaId}-${item.id}`} className="sr-only">
                        メモを編集
                      </label>
                      <textarea
                        ref={editTextareaRef}
                        id={`${editTextareaId}-${item.id}`}
                        className="annotation-composer-textarea"
                        rows={3}
                        value={draftComment}
                        onChange={(e) => setDraftComment(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setEditingId(null);
                          } else if (
                            (e.metaKey || e.ctrlKey) &&
                            e.key === "Enter" &&
                            !e.nativeEvent.isComposing
                          ) {
                            e.preventDefault();
                            void saveEdit(item);
                          }
                        }}
                        autoFocus
                      />
                      <div className="annotation-composer-actions">
                        <button
                          type="button"
                          className="secondary-btn mini"
                          onClick={() => setEditingId(null)}
                        >
                          キャンセル
                        </button>
                        <button
                          type="button"
                          className="primary-btn mini"
                          disabled={savingId === item.id}
                          onClick={() => void saveEdit(item)}
                        >
                          <Check size={12} aria-hidden="true" />
                          <span>保存</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="annotation-comment-row">
                      {item.comment ? (
                        <>
                          <p className="annotation-comment-body">{item.comment}</p>
                          <button
                            type="button"
                            className="annotation-edit-inline-btn"
                            aria-label={`「${item.quote.slice(0, 20)}」のメモを編集`}
                            onClick={() => beginEdit(item)}
                          >
                            <Edit3 size={12} aria-hidden="true" />
                            <span>編集</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="annotation-add-comment-btn"
                          onClick={() => beginEdit(item)}
                        >
                          <Edit3 size={11} aria-hidden="true" />
                          <span>メモを追加…</span>
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
});
