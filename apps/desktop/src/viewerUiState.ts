export interface ReadingProgressState {
  ratio: number;
  percent: number;
  scrollable: boolean;
}

export interface ReadingProgressPercentState {
  percent: number;
  scrollable: boolean;
}

export interface FoldSummaryState {
  foldedCount: number;
  foldableCount: number;
  foldedHeadings: string[];
}

type Listener = () => void;

const EMPTY_FOLD_SUMMARY: FoldSummaryState = {
  foldedCount: 0,
  foldableCount: 0,
  foldedHeadings: [],
};

let readingProgress: ReadingProgressState = {
  ratio: 0,
  percent: 0,
  scrollable: false,
};

let progressPercentSnap: ReadingProgressPercentState = {
  percent: 0,
  scrollable: false,
};

let activeOutlineHeading: string | null = null;
let foldSummary: FoldSummaryState = EMPTY_FOLD_SUMMARY;

const progressFrameListeners = new Set<Listener>();
const progressPercentListeners = new Set<Listener>();
const headingListeners = new Set<Listener>();
const foldSummaryListeners = new Set<Listener>();

function notify(listeners: Set<Listener>): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getViewerReadingProgress(): ReadingProgressState {
  return readingProgress;
}

export function getViewerReadingProgressPercent(): ReadingProgressPercentState {
  return progressPercentSnap;
}

export function getViewerActiveOutlineHeading(): string | null {
  return activeOutlineHeading;
}

export function getViewerFoldSummary(): FoldSummaryState {
  return foldSummary;
}

export function subscribeViewerReadingProgressFrame(listener: Listener): () => void {
  progressFrameListeners.add(listener);
  return () => {
    progressFrameListeners.delete(listener);
  };
}

export function subscribeViewerReadingProgressPercent(listener: Listener): () => void {
  progressPercentListeners.add(listener);
  return () => {
    progressPercentListeners.delete(listener);
  };
}

export function subscribeViewerActiveOutlineHeading(listener: Listener): () => void {
  headingListeners.add(listener);
  return () => {
    headingListeners.delete(listener);
  };
}

export function subscribeViewerFoldSummary(listener: Listener): () => void {
  foldSummaryListeners.add(listener);
  return () => {
    foldSummaryListeners.delete(listener);
  };
}

export function setViewerReadingProgress(next: {
  ratio: number;
  scrollable: boolean;
}): void {
  const ratio = Number.isFinite(next.ratio)
    ? Math.max(0, Math.min(1, next.ratio))
    : 0;
  const scrollable = Boolean(next.scrollable);
  const percent = scrollable ? Math.round(ratio * 100) : 0;

  const frameChanged =
    readingProgress.ratio !== ratio || readingProgress.scrollable !== scrollable;
  const percentChanged =
    progressPercentSnap.percent !== percent ||
    progressPercentSnap.scrollable !== scrollable;

  if (!frameChanged && !percentChanged) return;

  readingProgress = { ratio, percent, scrollable };
  if (percentChanged) {
    progressPercentSnap = { percent, scrollable };
  }

  if (frameChanged) {
    notify(progressFrameListeners);
  }
  if (percentChanged) {
    notify(progressPercentListeners);
  }
}

export function setViewerActiveOutlineHeading(heading: string | null): void {
  if (activeOutlineHeading === heading) return;
  activeOutlineHeading = heading;
  notify(headingListeners);
}

export function setViewerFoldSummary(summary: FoldSummaryState): void {
  if (
    foldSummary.foldedCount === summary.foldedCount &&
    foldSummary.foldableCount === summary.foldableCount &&
    foldSummary.foldedHeadings.length === summary.foldedHeadings.length &&
    foldSummary.foldedHeadings.every((h, idx) => h === summary.foldedHeadings[idx])
  ) {
    return;
  }

  foldSummary = {
    foldedCount: summary.foldedCount,
    foldableCount: summary.foldableCount,
    foldedHeadings: [...summary.foldedHeadings],
  };
  notify(foldSummaryListeners);
}

export function resetViewerUiState(): void {
  setViewerReadingProgress({ ratio: 0, scrollable: false });
  setViewerFoldSummary(EMPTY_FOLD_SUMMARY);
}
