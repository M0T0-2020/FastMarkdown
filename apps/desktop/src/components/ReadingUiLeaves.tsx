import React, { memo, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { FoldCommandType, SectionHeading } from "../types";
import {
  getViewerActiveOutlineHeading,
  getViewerFoldSummary,
  getViewerReadingProgress,
  getViewerReadingProgressPercent,
  subscribeViewerActiveOutlineHeading,
  subscribeViewerFoldSummary,
  subscribeViewerReadingProgressFrame,
  subscribeViewerReadingProgressPercent,
} from "../viewerUiState";

export const ReadingProgressBar = memo(function ReadingProgressBar({
  visible,
}: {
  visible: boolean;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const initial = getViewerReadingProgress();

  useEffect(() => {
    const sync = () => {
      const bar = barRef.current;
      if (!bar) return;
      const state = getViewerReadingProgress();
      bar.hidden = !visible || !state.scrollable;
      bar.style.setProperty("--reading-progress", String(state.ratio));
    };
    sync();
    return subscribeViewerReadingProgressFrame(sync);
  }, [visible]);

  return (
    <div
      ref={barRef}
      className="reading-progress-bar"
      aria-hidden="true"
      hidden={!visible || !initial.scrollable}
      style={{ "--reading-progress": String(initial.ratio) } as React.CSSProperties}
    >
      <div className="reading-progress-fill" />
    </div>
  );
});

export const ReadingProgressStatus = memo(function ReadingProgressStatus({
  visible,
}: {
  visible: boolean;
}) {
  const { percent, scrollable } = useSyncExternalStore(
    subscribeViewerReadingProgressPercent,
    getViewerReadingProgressPercent
  );

  if (!visible || !scrollable) return null;

  return (
    <>
      <span className="status-reading-progress" id="readingProgressText">
        読了 {percent}%
      </span>
      <span className="status-sep">·</span>
    </>
  );
});

export const OutlineReadingProgressPct = memo(function OutlineReadingProgressPct({
  visible,
}: {
  visible: boolean;
}) {
  const { percent, scrollable } = useSyncExternalStore(
    subscribeViewerReadingProgressPercent,
    getViewerReadingProgressPercent
  );

  if (!visible || !scrollable) return null;

  return <span className="outline-progress-pct">読了 {percent}%</span>;
});

export const OutlineFoldControls = memo(function OutlineFoldControls({
  visible,
  onFoldCommand,
}: {
  visible: boolean;
  onFoldCommand: (type: FoldCommandType) => void;
}) {
  const { foldedCount, foldableCount } = useSyncExternalStore(
    subscribeViewerFoldSummary,
    getViewerFoldSummary
  );

  if (!visible || foldableCount === 0) return null;

  return (
    <div
      className="outline-fold-controls"
      role="group"
      aria-label="セクション折りたたみ操作"
    >
      <button
        type="button"
        id="foldExpandAll"
        className="outline-fold-btn"
        disabled={foldedCount === 0}
        onClick={() => onFoldCommand("expand-all")}
      >
        すべて展開
      </button>
      <button
        type="button"
        id="foldOutlineH2"
        className="outline-fold-btn"
        onClick={() => onFoldCommand("outline-h2")}
      >
        H2で俯瞰
      </button>
      <button
        type="button"
        id="foldCollapseAll"
        className="outline-fold-btn"
        disabled={foldedCount >= foldableCount}
        onClick={() => onFoldCommand("collapse-all")}
      >
        すべて折りたたむ
      </button>
    </div>
  );
});

export const OutlineSectionList = memo(function OutlineSectionList({
  sections,
  onSelectSection,
}: {
  sections: SectionHeading[];
  onSelectSection: (sec: SectionHeading) => void;
}) {
  const activeOutlineHeading = useSyncExternalStore(
    subscribeViewerActiveOutlineHeading,
    getViewerActiveOutlineHeading
  );
  const foldSummary = useSyncExternalStore(
    subscribeViewerFoldSummary,
    getViewerFoldSummary
  );

  const foldedHeadingSet = useMemo(
    () => new Set(foldSummary.foldedHeadings.map((h) => h.trim().toLowerCase())),
    [foldSummary.foldedHeadings]
  );

  const normalizedActive =
    activeOutlineHeading !== null ? activeOutlineHeading.trim().toLowerCase() : null;

  return (
    <div className="outline-list">
      {sections.map((sec) => {
        const headingKey = sec.heading.trim().toLowerCase();
        const isActiveHeading =
          normalizedActive !== null && headingKey === normalizedActive;
        const isFoldedHeading = foldedHeadingSet.has(headingKey);
        return (
          <button
            key={sec.id}
            type="button"
            aria-current={isActiveHeading ? "location" : undefined}
            className={`outline-item level-${sec.heading_level} ${
              isActiveHeading ? "active" : ""
            } ${isFoldedHeading ? "is-folded" : ""}`}
            onClick={() => onSelectSection(sec)}
          >
            <span className="truncate">{sec.heading}</span>
            {isFoldedHeading && (
              <span className="outline-folded-badge" aria-label="折りたたみ中">
                閉
              </span>
            )}
            <span className="outline-line">L{sec.start_line}</span>
          </button>
        );
      })}
    </div>
  );
});
