import type { AnnotationKind, NoteAnnotation, ReadingStatus } from "./types.ts";

export const ANNOTATION_KINDS: readonly AnnotationKind[] = [
  "important",
  "question",
  "insight",
  "reference",
];

export const ANNOTATION_KIND_META: Record<
  AnnotationKind,
  { label: string; shortLabel: string; description: string }
> = {
  important: {
    label: "重要",
    shortLabel: "重要",
    description: "要チェックの主張・定義・結論",
  },
  question: {
    label: "疑問",
    shortLabel: "疑問",
    description: "後で確認・深掘りしたい箇所",
  },
  insight: {
    label: "気づき",
    shortLabel: "気づき",
    description: "自分の解釈・応用アイデア",
  },
  reference: {
    label: "根拠",
    shortLabel: "根拠",
    description: "数値・式・引用などの裏付け",
  },
};

export const READING_STATUSES: readonly ReadingStatus[] = [
  "unread",
  "reading",
  "review",
  "understood",
];

export const READING_STATUS_META: Record<
  ReadingStatus,
  { label: string; shortLabel: string }
> = {
  unread: { label: "未整理", shortLabel: "未整理" },
  reading: { label: "精読中", shortLabel: "精読中" },
  review: { label: "要再確認", shortLabel: "要再確認" },
  understood: { label: "理解済", shortLabel: "理解済" },
};

export type QuoteAnchor = Pick<
  NoteAnnotation,
  "quote" | "prefix" | "suffix" | "start_offset" | "end_offset"
>;

export interface ResolvedQuoteRange {
  start: number;
  end: number;
  matchQuality: "exact" | "context" | "normalized";
}

function countSuffixMatch(text: string, endPos: number, expectedPrefix: string): number {
  const max = Math.min(endPos, expectedPrefix.length);
  let matched = 0;
  for (let i = 1; i <= max; i++) {
    if (text[endPos - i] !== expectedPrefix[expectedPrefix.length - i]) break;
    matched++;
  }
  return matched;
}

function countPrefixMatch(text: string, startPos: number, expectedSuffix: string): number {
  const max = Math.min(text.length - startPos, expectedSuffix.length);
  let matched = 0;
  for (let i = 0; i < max; i++) {
    if (text[startPos + i] !== expectedSuffix[i]) break;
    matched++;
  }
  return matched;
}

function findBestCandidate(
  haystack: string,
  needle: string,
  prefix: string,
  suffix: string,
  expectedStart: number
): number | null {
  if (!needle) return null;
  const maxCandidates = 500;
  const normLen = Math.max(haystack.length, 1);
  let bestPos: number | null = null;
  let bestScore = -Infinity;
  let from = 0;
  let count = 0;

  while (count < maxCandidates) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    count++;
    const prefixScore = prefix ? countSuffixMatch(haystack, idx, prefix) * 2 : 0;
    const suffixScore = suffix
      ? countPrefixMatch(haystack, idx + needle.length, suffix) * 2
      : 0;
    const distancePenalty = Math.abs(idx - expectedStart) / normLen;
    const score = prefixScore + suffixScore - distancePenalty;
    if (score > bestScore) {
      bestScore = score;
      bestPos = idx;
    }
    from = idx + 1;
  }

  return bestPos;
}

function buildNormalizedTextMap(fullText: string, expectedOffset: number): {
  text: string;
  origStarts: number[];
  origEnds: number[];
  expectedNormOffset: number;
} {
  const chars: string[] = [];
  const origStarts: number[] = [];
  const origEnds: number[] = [];
  let expectedNormOffset = 0;
  let mappedExpected = false;
  let i = 0;

  while (i < fullText.length) {
    if (!mappedExpected && i >= expectedOffset) {
      expectedNormOffset = chars.length;
      mappedExpected = true;
    }
    if (/\s/.test(fullText[i])) {
      const start = i;
      while (i < fullText.length && /\s/.test(fullText[i])) {
        i++;
      }
      chars.push(" ");
      origStarts.push(start);
      origEnds.push(i);
    } else {
      chars.push(fullText[i]);
      origStarts.push(i);
      origEnds.push(i + 1);
      i++;
    }
  }
  if (!mappedExpected) {
    expectedNormOffset = chars.length;
  }

  return {
    text: chars.join(""),
    origStarts,
    origEnds,
    expectedNormOffset,
  };
}

/**
 * Resolve a stored text quote + prefix/suffix anchor back to character offsets in the current document text.
 */
export function resolveQuoteOffsets(
  fullText: string,
  anchor: QuoteAnchor
): ResolvedQuoteRange | null {
  const quote = anchor.quote;
  if (!quote) return null;

  if (
    anchor.start_offset >= 0 &&
    anchor.end_offset <= fullText.length &&
    anchor.end_offset - anchor.start_offset === quote.length &&
    fullText.slice(anchor.start_offset, anchor.end_offset) === quote
  ) {
    return {
      start: anchor.start_offset,
      end: anchor.end_offset,
      matchQuality: "exact",
    };
  }

  const contextPos = findBestCandidate(
    fullText,
    quote,
    anchor.prefix,
    anchor.suffix,
    anchor.start_offset
  );
  if (contextPos !== null) {
    return {
      start: contextPos,
      end: contextPos + quote.length,
      matchQuality: "context",
    };
  }

  const normQuote = quote.replace(/\s+/g, " ").trim();
  if (!normQuote) return null;
  const normPrefix = anchor.prefix.replace(/\s+/g, " ");
  const normSuffix = anchor.suffix.replace(/\s+/g, " ");
  const normMap = buildNormalizedTextMap(fullText, anchor.start_offset);

  const normPos = findBestCandidate(
    normMap.text,
    normQuote,
    normPrefix,
    normSuffix,
    normMap.expectedNormOffset
  );
  if (normPos === null) return null;

  const start = normMap.origStarts[normPos];
  const end = normMap.origEnds[normPos + normQuote.length - 1];
  if (start === undefined || end === undefined || end <= start) return null;

  return {
    start,
    end,
    matchQuality: "normalized",
  };
}

/**
 * Format a note's reading status and study annotations as structured Markdown for clipboard export.
 */
export function formatStudyNotesMarkdown(params: {
  title: string;
  relativePath: string;
  readingStatus: ReadingStatus;
  annotations: NoteAnnotation[];
}): string {
  const { title, relativePath, readingStatus, annotations } = params;
  const counts: Record<AnnotationKind, number> = {
    important: 0,
    question: 0,
    insight: 0,
    reference: 0,
  };
  for (const item of annotations) {
    if (item.kind in counts) counts[item.kind]++;
  }

  const summaryParts = ANNOTATION_KINDS.filter((k) => counts[k] > 0).map(
    (k) => `${ANNOTATION_KIND_META[k].label}: ${counts[k]}`
  );
  const lines: string[] = [
    `# ${title} — 精読メモ`,
    "",
    `- ファイル: \`${relativePath}\``,
    `- 理解ステータス: ${READING_STATUS_META[readingStatus].label}`,
    `- メモ件数: ${annotations.length}件${summaryParts.length ? ` (${summaryParts.join(" / ")})` : ""}`,
  ];

  if (annotations.length === 0) {
    lines.push("", "_まだ精読メモはありません。_");
    return lines.join("\n");
  }

  const sorted = [...annotations].sort(
    (a, b) => a.start_offset - b.start_offset || a.created_at - b.created_at
  );
  const groups = new Map<string, NoteAnnotation[]>();
  for (const item of sorted) {
    const key = item.heading.trim() || "(冒頭)";
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }

  for (const [heading, items] of groups) {
    lines.push("", `## ${heading}`);
    for (const item of items) {
      const check = item.resolved ? "[x]" : "[ ]";
      const kindLabel = ANNOTATION_KIND_META[item.kind]?.label ?? item.kind;
      lines.push("", `- ${check} **[${kindLabel}]** (L${item.start_line})`);
      const quoteLines = item.quote
        .split(/\r?\n/)
        .map((line) => `  > ${line}`);
      lines.push(...quoteLines);
      if (item.comment.trim()) {
        const commentLines = item.comment.trim().split(/\r?\n/);
        lines.push(`  - メモ: ${commentLines[0]}`);
        for (let i = 1; i < commentLines.length; i++) {
          lines.push(`    ${commentLines[i]}`);
        }
      }
    }
  }

  return lines.join("\n");
}
