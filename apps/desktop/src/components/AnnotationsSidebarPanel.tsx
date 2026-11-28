import React, { useId, useMemo, useState } from "react";
import {
  CheckCircle2,
  Circle,
  HelpCircle,
  Highlighter,
  Lightbulb,
  Quote,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import {
  ANNOTATION_KINDS,
  ANNOTATION_KIND_META,
  READING_STATUSES,
  READING_STATUS_META,
} from "../annotations";
import type { AnnotationKind, NoteAnnotation, ReadingStatus } from "../types";

function KindIcon({ kind, size = 12 }: { kind: AnnotationKind; size?: number }) {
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

interface AnnotationsSidebarPanelProps {
  allAnnotations: NoteAnnotation[];
  readingStates: Record<string, ReadingStatus>;
  activeAnnotationId: string | null;
  onOpenAnnotation: (noteId: string, annotationId: string) => void;
  onToggleResolved: (annotation: NoteAnnotation) => Promise<unknown>;
}

export const AnnotationsSidebarPanel: React.FC<AnnotationsSidebarPanelProps> = React.memo(({
  allAnnotations,
  readingStates,
  activeAnnotationId,
  onOpenAnnotation,
  onToggleResolved,
}) => {
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<AnnotationKind | "all">("all");
  const [statusFilter, setStatusFilter] = useState<ReadingStatus | "all">("all");
  const [unresolvedOnly, setUnresolvedOnly] = useState(false);

  const searchId = useId();
  const statusSelectId = useId();

  const summary = useMemo(() => {
    let unresolvedQuestions = 0;
    for (const item of allAnnotations) {
      if (!item.resolved && item.kind === "question") unresolvedQuestions++;
    }
    let reviewNotes = 0;
    for (const st of Object.values(readingStates)) {
      if (st === "review") reviewNotes++;
    }
    return { unresolvedQuestions, reviewNotes };
  }, [allAnnotations, readingStates]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allAnnotations.filter((item) => {
      if (kindFilter !== "all" && item.kind !== kindFilter) return false;
      if (unresolvedOnly && item.resolved) return false;
      if (statusFilter !== "all") {
        const noteStatus = readingStates[item.note_id] ?? "unread";
        if (noteStatus !== statusFilter) return false;
      }
      if (q) {
        const hay = `${item.note_title} ${item.relative_path} ${item.heading} ${item.quote} ${item.comment}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allAnnotations, kindFilter, unresolvedOnly, statusFilter, readingStates, query]);

  const resetFilters = () => {
    setQuery("");
    setKindFilter("all");
    setStatusFilter("all");
    setUnresolvedOnly(false);
  };

  return (
    <div className="annotations-sidebar-panel">
      <div className="panel-head">
        <h2>精読メモ</h2>
        <div className="panel-head-actions">
          <button
            type="button"
            className="icon-btn"
            title="フィルタをリセット"
            aria-label="精読メモのフィルタをリセット"
            onClick={resetFilters}
          >
            <RotateCcw size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="panel-content">
        <div className="annotations-summary-pills">
          <span className="summary-stat-pill">
            全体 <strong>{allAnnotations.length}</strong> 件
          </span>
          <span className="summary-stat-pill warn">
            未解決の疑問 <strong>{summary.unresolvedQuestions}</strong>
          </span>
          <span className="summary-stat-pill review">
            要再確認ノート <strong>{summary.reviewNotes}</strong>
          </span>
        </div>

        <div className="search-box">
          <Search size={15} aria-hidden="true" />
          <label htmlFor={searchId} className="sr-only">
            すべての精読メモを検索
          </label>
          <input
            id={searchId}
            type="search"
            placeholder="メモ・引用・ノート名で検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="inline-clear-btn"
              aria-label="検索をクリア"
              onClick={() => setQuery("")}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>

        <label className="filter-label" htmlFor={statusSelectId}>
          理解ステータスで絞り込み
        </label>
        <div className="scope">
          <select
            id={statusSelectId}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ReadingStatus | "all")}
          >
            <option value="all">すべての理解ステータス</option>
            {READING_STATUSES.map((st) => (
              <option key={st} value={st}>
                {READING_STATUS_META[st].label}
              </option>
            ))}
          </select>
        </div>

        <div className="annotation-filter-row" role="group" aria-label="メモ種別">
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
              {ANNOTATION_KIND_META[kind].shortLabel}
            </button>
          ))}
          <button
            type="button"
            className="annotation-filter-chip unresolved-chip"
            aria-pressed={unresolvedOnly}
            onClick={() => setUnresolvedOnly((v) => !v)}
          >
            未解決のみ
          </button>
        </div>

        <div className="results-header">
          <span aria-live="polite">{filtered.length} 件の精読メモ</span>
        </div>

        {filtered.length === 0 ? (
          <p className="empty">
            {allAnnotations.length === 0
              ? "まだ精読メモがありません。ノート本文のテキストを選択してハイライトや疑問メモを追加できます。"
              : "条件に一致する精読メモがありません。"}
          </p>
        ) : (
          <ul className="cross-annotation-list" role="list">
            {filtered.map((item) => {
              const noteStatus = readingStates[item.note_id] ?? "unread";
              const isActive = activeAnnotationId === item.id;
              return (
                <li
                  key={item.id}
                  className={`cross-annotation-item kind-${item.kind} ${
                    item.resolved ? "is-resolved" : ""
                  } ${isActive ? "active" : ""}`}
                >
                  <div className="cross-annotation-top">
                    <span className={`annotation-kind-badge kind-${item.kind}`}>
                      <KindIcon kind={item.kind} size={11} />
                      <span>{ANNOTATION_KIND_META[item.kind].label}</span>
                    </span>
                    {noteStatus !== "unread" && (
                      <span className={`note-status-mini status-${noteStatus}`}>
                        {READING_STATUS_META[noteStatus].shortLabel}
                      </span>
                    )}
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
                      onClick={() => void onToggleResolved(item)}
                    >
                      {item.resolved ? (
                        <CheckCircle2 size={13} aria-hidden="true" />
                      ) : (
                        <Circle size={13} aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  <button
                    type="button"
                    className="cross-annotation-jump"
                    onClick={() => onOpenAnnotation(item.note_id, item.id)}
                  >
                    <strong className="truncate">{item.note_title}</strong>
                    <small className="truncate">
                      {item.root_name} / {item.relative_path}
                      {item.heading ? ` · ${item.heading}` : ""}
                    </small>
                    <span className="cross-annotation-quote">{item.quote}</span>
                    {item.comment && (
                      <span className="cross-annotation-comment">{item.comment}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
});
