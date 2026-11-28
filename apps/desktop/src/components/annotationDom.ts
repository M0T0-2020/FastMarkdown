import type { NoteAnnotation } from "../types";

export const EXCLUDED_ANNOTATION_SELECTOR =
  "button, script, style, [hidden], .katex-mathml, .heading-line-pill, .frontmatter-card, .code-block-header, .mermaid-viewer-controls, .mermaid-zoom-badge";

const BLOCK_SELECTOR =
  "address, blockquote, dd, div, dl, dt, figcaption, h1, h2, h3, h4, h5, h6, li, p, pre, td, th";

export interface PreviewTextPiece {
  node: Text;
  offset: number;
  length: number;
}

export interface PreviewTextIndex {
  text: string;
  pieces: PreviewTextPiece[];
}

export interface ExtractedSelectionAnchor {
  quote: string;
  prefix: string;
  suffix: string;
  start_offset: number;
  end_offset: number;
  heading: string;
  start_line: number;
  rect: DOMRect;
}

export interface ResolvedAnnotationItem {
  annotation: NoteAnnotation;
  range: Range;
  start: number;
  end: number;
}

export const ANNOTATION_HIGHLIGHT_NAMES = [
  "annotation-important",
  "annotation-question",
  "annotation-insight",
  "annotation-reference",
  "annotation-resolved",
  "annotation-active",
] as const;

export function collectPreviewTextIndex(article: HTMLElement): PreviewTextIndex {
  const walker = document.createTreeWalker(
    article,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node instanceof Element) {
          if (node.matches(EXCLUDED_ANNOTATION_SELECTOR)) {
            return NodeFilter.FILTER_REJECT;
          }
          return node.matches("br") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );

  const pieces: PreviewTextPiece[] = [];
  let text = "";
  let currentBlock: Element | null = null;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) {
      if (text.length > 0 && !text.endsWith("\n")) {
        text += "\n";
      }
      continue;
    }
    if (!node.data) continue;
    const nextBlock = node.parentElement?.closest(BLOCK_SELECTOR) ?? null;
    if (nextBlock !== currentBlock && text.length > 0 && !text.endsWith("\n")) {
      text += "\n";
    }
    currentBlock = nextBlock;
    pieces.push({
      node,
      offset: text.length,
      length: node.data.length,
    });
    text += node.data;
  }

  return { text, pieces };
}

function findPrecedingHeading(
  article: HTMLElement,
  targetNode: Node
): { heading: string; startLine: number } {
  const headings = Array.from(article.querySelectorAll<HTMLElement>("[data-heading]"));
  let matched: HTMLElement | null = null;

  for (const headingEl of headings) {
    if (headingEl === targetNode || headingEl.contains(targetNode)) {
      matched = headingEl;
      break;
    }
    const rel = headingEl.compareDocumentPosition(targetNode);
    if (rel & Node.DOCUMENT_POSITION_FOLLOWING) {
      matched = headingEl;
    } else {
      break;
    }
  }

  if (!matched && headings.length > 0) {
    matched = headings[0];
  }

  return {
    heading: matched?.dataset.heading ?? "",
    startLine: Math.max(1, Number(matched?.dataset.startLine || 1)),
  };
}

function elementForNode(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}

export function extractSelectionAnchor(
  article: HTMLElement,
  selection: Selection
): ExtractedSelectionAnchor | null {
  if (selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!article.contains(range.commonAncestorContainer)) return null;

  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (
    startEl?.closest(EXCLUDED_ANNOTATION_SELECTOR) &&
    endEl?.closest(EXCLUDED_ANNOTATION_SELECTOR)
  ) {
    return null;
  }

  const index = collectPreviewTextIndex(article);
  let rawStart: number | null = null;
  let rawEnd: number | null = null;

  for (const piece of index.pieces) {
    if (piece.length === 0) continue;
    let cmp0: number;
    let cmpL: number;
    try {
      cmp0 = range.comparePoint(piece.node, 0);
      cmpL = range.comparePoint(piece.node, piece.length);
    } catch {
      continue;
    }
    if (cmpL === -1) continue;
    if (cmp0 === 1) break;

    const localStart =
      piece.node === range.startContainer
        ? Math.max(0, Math.min(piece.length, range.startOffset))
        : 0;
    const localEnd =
      piece.node === range.endContainer
        ? Math.max(0, Math.min(piece.length, range.endOffset))
        : piece.length;

    if (localEnd > localStart) {
      if (rawStart === null) {
        rawStart = piece.offset + localStart;
      }
      rawEnd = piece.offset + localEnd;
    }
  }

  if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;

  const rawSlice = index.text.slice(rawStart, rawEnd);
  const leadingWs = rawSlice.length - rawSlice.trimStart().length;
  const trailingWs = rawSlice.length - rawSlice.trimEnd().length;
  const startOffset = rawStart + leadingWs;
  const endOffset = rawEnd - trailingWs;
  if (endOffset <= startOffset) return null;

  const quote = index.text.slice(startOffset, endOffset);
  if (!quote.trim()) return null;

  const prefix = index.text.slice(Math.max(0, startOffset - 48), startOffset);
  const suffix = index.text.slice(endOffset, Math.min(index.text.length, endOffset + 48));
  const { heading, startLine } = findPrecedingHeading(article, range.startContainer);

  let rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const rects = range.getClientRects();
    if (rects.length > 0) rect = rects[0];
  }

  return {
    quote,
    prefix,
    suffix,
    start_offset: startOffset,
    end_offset: endOffset,
    heading,
    start_line: startLine,
    rect,
  };
}

export function offsetsToDomRange(
  index: PreviewTextIndex,
  start: number,
  end: number
): Range | null {
  if (start >= end || index.pieces.length === 0) return null;

  let startPiece: PreviewTextPiece | null = null;
  let endPiece: PreviewTextPiece | null = null;

  for (const piece of index.pieces) {
    if (piece.length === 0) continue;
    const pieceEnd = piece.offset + piece.length;
    if (!startPiece && pieceEnd > start) {
      if (piece.offset >= end) return null;
      startPiece = piece;
    }
    if (piece.offset < end) {
      endPiece = piece;
    } else {
      break;
    }
  }

  if (!startPiece || !endPiece) return null;

  const startOff = Math.max(0, Math.min(startPiece.length, start - startPiece.offset));
  const endOff = Math.max(0, Math.min(endPiece.length, end - endPiece.offset));
  if (startPiece === endPiece && endOff <= startOff) return null;

  const range = document.createRange();
  range.setStart(startPiece.node, startOff);
  range.setEnd(endPiece.node, endOff);
  return range;
}

export function clearAnnotationHighlights(overlayHost?: HTMLElement | null) {
  if (typeof CSS !== "undefined" && CSS.highlights) {
    for (const name of ANNOTATION_HIGHLIGHT_NAMES) {
      CSS.highlights.delete(name);
    }
  }
  overlayHost?.querySelectorAll(".annotation-fallback-overlay").forEach((el) => el.remove());
}

export function applyAnnotationHighlights(
  resolved: ResolvedAnnotationItem[],
  activeAnnotationId: string | null,
  overlayHost: HTMLElement | null,
  viewport: HTMLElement | null
): (() => void) | undefined {
  clearAnnotationHighlights(overlayHost);
  if (resolved.length === 0) return undefined;

  if (typeof Highlight !== "undefined" && typeof CSS !== "undefined" && CSS.highlights) {
    const groups: Record<string, Range[]> = {
      "annotation-important": [],
      "annotation-question": [],
      "annotation-insight": [],
      "annotation-reference": [],
      "annotation-resolved": [],
    };
    const activeRanges: Range[] = [];

    for (const item of resolved) {
      if (item.annotation.id === activeAnnotationId) {
        activeRanges.push(item.range);
      }
      if (item.annotation.resolved) {
        groups["annotation-resolved"].push(item.range);
      } else {
        const key = `annotation-${item.annotation.kind}`;
        if (key in groups) {
          groups[key].push(item.range);
        } else {
          groups["annotation-important"].push(item.range);
        }
      }
    }

    for (const [name, ranges] of Object.entries(groups)) {
      if (ranges.length === 0) continue;
      const highlight = new Highlight(...ranges);
      highlight.priority = name === "annotation-question" ? 2 : 1;
      CSS.highlights.set(name, highlight);
    }
    if (activeRanges.length > 0) {
      const activeHighlight = new Highlight(...activeRanges);
      activeHighlight.priority = 4;
      CSS.highlights.set("annotation-active", activeHighlight);
    }

    return () => {
      for (const name of ANNOTATION_HIGHLIGHT_NAMES) {
        CSS.highlights.delete(name);
      }
    };
  }

  // Fallback for older WebViews without CSS Custom Highlight API
  if (!overlayHost || !viewport) return undefined;
  const overlay = document.createElement("div");
  overlay.className = "annotation-fallback-overlay";
  overlay.setAttribute("aria-hidden", "true");
  overlayHost.append(overlay);

  const paint = () => {
    const hostRect = overlayHost.getBoundingClientRect();
    const nodes: HTMLSpanElement[] = [];
    for (const item of resolved) {
      const cls = item.annotation.resolved
        ? "annotation-fallback-box kind-resolved"
        : `annotation-fallback-box kind-${item.annotation.kind}`;
      const isActive = item.annotation.id === activeAnnotationId;
      for (const rect of item.range.getClientRects()) {
        const box = document.createElement("span");
        box.className = isActive ? `${cls} is-active` : cls;
        box.style.left = `${rect.left - hostRect.left}px`;
        box.style.top = `${rect.top - hostRect.top}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
        nodes.push(box);
      }
    }
    overlay.replaceChildren(...nodes);
  };

  paint();
  viewport.addEventListener("scroll", paint, true);
  const resizeObserver = new ResizeObserver(paint);
  resizeObserver.observe(overlayHost);

  return () => {
    viewport.removeEventListener("scroll", paint, true);
    resizeObserver.disconnect();
    overlay.remove();
  };
}

export function findAnnotationAtPoint(
  resolved: ResolvedAnnotationItem[],
  clientX: number,
  clientY: number
): string | null {
  let bestId: string | null = null;
  let bestLen = Infinity;

  for (const item of resolved) {
    const rects = item.range.getClientRects();
    for (const rect of rects) {
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        const len = item.end - item.start;
        if (len < bestLen) {
          bestLen = len;
          bestId = item.annotation.id;
        }
        break;
      }
    }
  }

  return bestId;
}
