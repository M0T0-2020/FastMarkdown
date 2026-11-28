import React from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { NoteSummary } from "../types";

const VIRTUALIZE_THRESHOLD = 60;
const ROW_HEIGHT_PX = 30;

interface VirtualizedNoteListProps {
  notes: NoteSummary[];
  scrollElementRef: React.RefObject<HTMLElement | null>;
  renderNoteCard: (note: NoteSummary) => React.ReactNode;
}

export const VirtualizedNoteList: React.FC<VirtualizedNoteListProps> = React.memo(({
  notes,
  scrollElementRef,
  renderNoteCard,
}) => {
  if (notes.length <= VIRTUALIZE_THRESHOLD) {
    return <>{notes.map((n) => renderNoteCard(n))}</>;
  }

  return (
    <VirtualNoteRows
      notes={notes}
      scrollElementRef={scrollElementRef}
      renderNoteCard={renderNoteCard}
    />
  );
});

const VirtualNoteRows: React.FC<VirtualizedNoteListProps> = ({
  notes,
  scrollElementRef,
  renderNoteCard,
}) => {
  const virtualizer = useVirtualizer({
    count: notes.length,
    getScrollElement: () => scrollElementRef.current,
    estimateSize: () => ROW_HEIGHT_PX,
    overscan: 12,
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      style={{
        height: `${virtualizer.getTotalSize()}px`,
        width: "100%",
        position: "relative",
      }}
    >
      {virtualItems.map((virtualRow) => {
        const note = notes[virtualRow.index];
        return (
          <div
            key={note.id}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              height: `${virtualRow.size}px`,
              transform: `translateY(${virtualRow.start}px)`,
            }}
          >
            {renderNoteCard(note)}
          </div>
        );
      })}
    </div>
  );
};
