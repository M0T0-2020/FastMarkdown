export interface TabStripBounds { left: number; right: number; top: number; bottom: number }
export interface ViewportSize { width: number; height: number }

export interface TabSlotMetric {
  id: string;
  left: number;
  right: number;
  midpoint: number;
}

export interface TabReorderSlot {
  /** Tab ID before which the dragged tab should be inserted, or null to append at the end. */
  insertBeforeId: string | null;
  /** Neighbor tab whose left or right edge should illuminate as the insertion cue. */
  indicatorTabId: string;
  /** Which visual edge of indicatorTabId should glow. */
  indicatorSide: "left" | "right";
  /** Insertion boundary index in the current tab array (0..tabs.length). */
  insertionIndex: number;
}

// Leaving any viewport edge immediately enters cross-window/detach mode (essential for detached
// child windows whose tab strip touches top=0/left=0). Inside the viewport, a small dead zone
// prevents accidental detach while reordering tabs close to the strip.
export function isDetachDrop(
  x: number,
  y: number,
  bounds: TabStripBounds,
  viewport?: ViewportSize
): boolean {
  if (
    viewport &&
    (x < 0 || y < 0 || x > viewport.width || y > viewport.height)
  ) {
    return true;
  }
  return (
    x < bounds.left - 40 ||
    x > bounds.right + 40 ||
    y < bounds.top - 40 ||
    y > bounds.bottom + 40
  );
}

/**
 * Computes the reorder insertion slot from layout midpoints in the tab strip's content coordinate space.
 * Returns null when dropping at the current pointer position would be a no-op (the dragged tab's own slot).
 */
export function computeTabReorderSlot(
  pointerContentX: number,
  draggedId: string,
  tabs: readonly TabSlotMetric[],
  rtl = false
): TabReorderSlot | null {
  const draggedIndex = tabs.findIndex((tab) => tab.id === draggedId);
  if (draggedIndex < 0 || tabs.length < 2) return null;

  let insertionIndex = tabs.length;
  for (let i = 0; i < tabs.length; i++) {
    const beforeHere = rtl
      ? tabs[i].midpoint < pointerContentX
      : tabs[i].midpoint > pointerContentX;
    if (beforeHere) {
      insertionIndex = i;
      break;
    }
  }

  // Skip no-op drops on either boundary of the dragged tab's own slot.
  if (insertionIndex === draggedIndex || insertionIndex === draggedIndex + 1) {
    return null;
  }

  const insertBeforeId = insertionIndex < tabs.length ? tabs[insertionIndex].id : null;

  if (insertionIndex === 0) {
    return {
      insertBeforeId,
      indicatorTabId: tabs[0].id,
      indicatorSide: rtl ? "right" : "left",
      insertionIndex,
    };
  }

  if (insertionIndex === tabs.length) {
    return {
      insertBeforeId,
      indicatorTabId: tabs[tabs.length - 1].id,
      indicatorSide: rtl ? "left" : "right",
      insertionIndex,
    };
  }

  const prev = tabs[insertionIndex - 1];
  const next = tabs[insertionIndex];
  const onPrevSide = rtl
    ? pointerContentX >= prev.left
    : pointerContentX <= prev.right;

  if (onPrevSide) {
    return {
      insertBeforeId,
      indicatorTabId: prev.id,
      indicatorSide: rtl ? "left" : "right",
      insertionIndex,
    };
  }

  return {
    insertBeforeId,
    indicatorTabId: next.id,
    indicatorSide: rtl ? "right" : "left",
    insertionIndex,
  };
}
