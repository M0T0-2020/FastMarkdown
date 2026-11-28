import { memo, useCallback, useState } from "react";
import { useAppStore } from "../store";
import type { CreateAnnotationInput, FoldCommand, NoteAnnotation, NoteDetail, TabItem } from "../types";
import { MarkdownViewer } from "./MarkdownViewer";

const EMPTY_ANNOTATIONS: NoteAnnotation[] = [];

const RETAINED_VIEW_COUNT = 3;

const TabMarkdownView = memo(function TabMarkdownView({
  tab,
  detail,
  active,
  foldCommand,
  onActiveHeadingChange,
  onAnnotationSelect,
  onAnnotationCreated,
  onUnresolvedAnnotationsChange,
  onFoldSummaryChange,
  onReadingProgressChange,
}: {
  tab: TabItem;
  detail: NoteDetail;
  active: boolean;
  foldCommand?: FoldCommand | null;
  onActiveHeadingChange?: (headingText: string | null) => void;
  onAnnotationSelect?: (annotationId: string) => void;
  onAnnotationCreated?: (annotation: NoteAnnotation) => void;
  onUnresolvedAnnotationsChange?: (noteId: string, unresolvedIds: string[]) => void;
  onFoldSummaryChange?: (summary: {
    foldedCount: number;
    foldableCount: number;
    foldedHeadings: string[];
  }) => void;
  onReadingProgressChange?: (progress: { ratio: number; scrollable: boolean }) => void;
}) {
  const tabId = tab.id;
  const annotations = useAppStore(
    (state) => state.annotationsByNote[tab.noteId] ?? EMPTY_ANNOTATIONS
  );
  const activeAnnotationId = useAppStore((state) =>
    active ? state.activeAnnotationId : null
  );
  const onScrollChange = useCallback((scrollTop: number) => {
    useAppStore.getState().updateTabScroll(tabId, scrollTop);
  }, [tabId]);
  const onTargetReached = useCallback(() => {
    useAppStore.getState().clearTabJumpTarget(tabId);
  }, [tabId]);
  const onOpenNote = useCallback(
    (targetNoteId: string, options?: { heading?: string | null }) =>
      useAppStore.getState().openNoteTab(targetNoteId, options),
    []
  );
  const onAnnotationCreate = useCallback(
    async (input: CreateAnnotationInput) => {
      const created = await useAppStore.getState().createAnnotation(input);
      if (created) onAnnotationCreated?.(created);
      return created;
    },
    [onAnnotationCreated]
  );

  return (
    <MarkdownViewer
      active={active}
      tabId={tabId}
      noteId={tab.noteId}
      content={tab.draftContent}
      frontmatter={detail.frontmatter}
      sections={detail.sections}
      scrollTop={tab.scrollTop}
      targetLine={tab.targetLine}
      targetHeading={tab.targetHeading}
      targetAnnotationId={tab.targetAnnotationId ?? null}
      annotations={annotations}
      activeAnnotationId={activeAnnotationId}
      foldCommand={active ? foldCommand : null}
      onScrollChange={onScrollChange}
      onTargetReached={onTargetReached}
      onActiveHeadingChange={active ? onActiveHeadingChange : undefined}
      onOpenNote={onOpenNote}
      onAnnotationCreate={onAnnotationCreate}
      onAnnotationSelect={active ? onAnnotationSelect : undefined}
      onUnresolvedAnnotationsChange={onUnresolvedAnnotationsChange}
      onFoldSummaryChange={active ? onFoldSummaryChange : undefined}
      onReadingProgressChange={active ? onReadingProgressChange : undefined}
    />
  );
});

export const TabMarkdownViews = memo(function TabMarkdownViews({
  tabs,
  details,
  activeViewId,
  foldCommand,
  onActiveHeadingChange,
  onAnnotationSelect,
  onAnnotationCreated,
  onUnresolvedAnnotationsChange,
  onFoldSummaryChange,
  onReadingProgressChange,
}: {
  tabs: TabItem[];
  details: Record<string, NoteDetail>;
  activeViewId: string | null;
  foldCommand?: FoldCommand | null;
  onActiveHeadingChange?: (headingText: string | null) => void;
  onAnnotationSelect?: (annotationId: string) => void;
  onAnnotationCreated?: (annotation: NoteAnnotation) => void;
  onUnresolvedAnnotationsChange?: (noteId: string, unresolvedIds: string[]) => void;
  onFoldSummaryChange?: (summary: {
    foldedCount: number;
    foldableCount: number;
    foldedHeadings: string[];
  }) => void;
  onReadingProgressChange?: (progress: { ratio: number; scrollable: boolean }) => void;
}) {
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const availableTabs = tabs.filter(
    tab => details[tab.noteId] && (tab.mode === "view" || tab.id === activeViewId)
  );
  const retainedIds = recentIds.filter(id =>
    id !== activeViewId && availableTabs.some(tab => tab.id === id)
  );
  const nextIds = (activeViewId ? [activeViewId, ...retainedIds] : retainedIds)
    .slice(0, RETAINED_VIEW_COUNT);
  if (nextIds.length !== recentIds.length || nextIds.some((id, index) => id !== recentIds[index])) {
    setRecentIds(nextIds);
  }

  // Render in tab order so activating a view doesn't move its DOM.
  return availableTabs.filter(tab => nextIds.includes(tab.id)).map(tab => (
    <TabMarkdownView
      key={tab.id}
      tab={tab}
      detail={details[tab.noteId]}
      active={tab.id === activeViewId}
      foldCommand={foldCommand}
      onActiveHeadingChange={onActiveHeadingChange}
      onAnnotationSelect={onAnnotationSelect}
      onAnnotationCreated={onAnnotationCreated}
      onUnresolvedAnnotationsChange={onUnresolvedAnnotationsChange}
      onFoldSummaryChange={onFoldSummaryChange}
      onReadingProgressChange={onReadingProgressChange}
    />
  ));
});
