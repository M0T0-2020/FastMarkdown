import type {
  FoldCommandType,
  FontFamilyPreset,
  ProseWidth,
  ThemeMode,
} from "./types.ts";

export const THEME_MODES: readonly ThemeMode[] = ["dark", "light", "sepia"];

export const THEME_MODE_LABELS: Record<ThemeMode, string> = {
  dark: "ダーク",
  light: "ライト",
  sepia: "セピア（紙面風）",
};

export const PROSE_WIDTH_KEYS: readonly ProseWidth[] = [
  "narrow",
  "standard",
  "wide",
  "full",
];

export const PROSE_WIDTH_OPTIONS: Record<
  ProseWidth,
  { label: string; cssValue: string; description: string }
> = {
  narrow: {
    label: "狭め",
    cssValue: "680px",
    description: "1行約40文字の集中幅",
  },
  standard: {
    label: "標準",
    cssValue: "860px",
    description: "バランス重視の標準幅",
  },
  wide: {
    label: "広め",
    cssValue: "1080px",
    description: "表や数式向け",
  },
  full: {
    label: "全幅",
    cssValue: "100%",
    description: "画面幅いっぱいに表示",
  },
};

export const FONT_FAMILY_KEYS: readonly FontFamilyPreset[] = ["sans", "serif"];

export const FONT_FAMILY_OPTIONS: Record<
  FontFamilyPreset,
  { label: string; cssValue: string }
> = {
  sans: {
    label: "ゴシック",
    cssValue:
      '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Inter", "Noto Sans JP", sans-serif',
  },
  serif: {
    label: "明朝・セリフ",
    cssValue:
      '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", Georgia, "Times New Roman", serif',
  },
};

export const DEFAULT_LINE_HEIGHT = 1.9;
export const MIN_LINE_HEIGHT = 1.5;
export const MAX_LINE_HEIGHT = 2.2;

export function normalizeThemeMode(raw: string | null | undefined): ThemeMode {
  if (raw === "light" || raw === "sepia" || raw === "dark") {
    return raw;
  }
  return "dark";
}

export function normalizeProseWidth(raw: string | null | undefined): ProseWidth {
  if (raw === "narrow" || raw === "standard" || raw === "wide" || raw === "full") {
    return raw;
  }
  return "standard";
}

export function normalizeFontFamily(
  raw: string | null | undefined
): FontFamilyPreset {
  if (raw === "sans" || raw === "serif") {
    return raw;
  }
  return "sans";
}

export function clampLineHeight(raw: number | string | null | undefined): number {
  const num = typeof raw === "number" ? raw : raw != null ? Number(raw) : NaN;
  if (!Number.isFinite(num)) return DEFAULT_LINE_HEIGHT;
  const clamped = Math.max(MIN_LINE_HEIGHT, Math.min(MAX_LINE_HEIGHT, num));
  return Math.round(clamped * 100) / 100;
}

export interface ReadingStats {
  minutes: number;
  cjkChars: number;
  latinWords: number;
  label: string;
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/;
const CJK_CHAR_RE =
  /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\u3000-\u303f\uff01-\uff60]/gu;
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

/**
 * Estimate reading time for mixed Japanese/English Markdown documents after stripping YAML frontmatter.
 */
export function estimateReadingStats(markdown: string): ReadingStats {
  if (!markdown) {
    return { minutes: 0, cjkChars: 0, latinWords: 0, label: "0 分" };
  }

  const withoutFrontmatter = markdown
    .replace(/^\ufeff/, "")
    .replace(FRONTMATTER_BLOCK_RE, "");

  const plain = withoutFrontmatter
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*/g, ""))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*`~|_$-]+/g, " ");

  const cjkMatches = plain.match(CJK_CHAR_RE);
  const cjkChars = cjkMatches ? cjkMatches.length : 0;

  const withoutCjk = plain.replace(CJK_CHAR_RE, " ");
  const latinMatches = withoutCjk.match(LATIN_WORD_RE);
  const latinWords = latinMatches ? latinMatches.length : 0;

  if (cjkChars === 0 && latinWords === 0) {
    return { minutes: 0, cjkChars: 0, latinWords: 0, label: "0 分" };
  }

  const rawMinutes = cjkChars / 450 + latinWords / 200;
  if (rawMinutes < 0.75) {
    return { minutes: 1, cjkChars, latinWords, label: "1 分未満" };
  }

  const minutes = Math.max(1, Math.round(rawMinutes));
  return {
    minutes,
    cjkChars,
    latinWords,
    label: `約 ${minutes} 分`,
  };
}

export interface ArticleBlockDescriptor {
  index: number;
  headingLevel: number; // 0 for non-heading blocks, 1..6 for h1..h6
}

/**
 * Compute which top-level article block indices are hidden by folded headings.
 */
export function computeFoldedBlockIndices(
  blocks: readonly ArticleBlockDescriptor[],
  foldedHeadingIndices: ReadonlySet<number>
): {
  hiddenIndices: Set<number>;
  hiddenCountByHeading: Map<number, number>;
} {
  const hiddenIndices = new Set<number>();
  const hiddenCountByHeading = new Map<number, number>();

  let activeFoldLevel: number | null = null;
  let activeFoldOwner: number | null = null;

  for (const block of blocks) {
    if (block.headingLevel > 0) {
      if (activeFoldLevel !== null && block.headingLevel <= activeFoldLevel) {
        activeFoldLevel = null;
        activeFoldOwner = null;
      }

      if (activeFoldLevel !== null && activeFoldOwner !== null) {
        hiddenIndices.add(block.index);
        hiddenCountByHeading.set(
          activeFoldOwner,
          (hiddenCountByHeading.get(activeFoldOwner) ?? 0) + 1
        );
      } else if (foldedHeadingIndices.has(block.index)) {
        activeFoldLevel = block.headingLevel;
        activeFoldOwner = block.index;
      }
    } else if (activeFoldLevel !== null && activeFoldOwner !== null) {
      hiddenIndices.add(block.index);
      hiddenCountByHeading.set(
        activeFoldOwner,
        (hiddenCountByHeading.get(activeFoldOwner) ?? 0) + 1
      );
    }
  }

  return { hiddenIndices, hiddenCountByHeading };
}

function hasSectionChildren(
  blocks: readonly ArticleBlockDescriptor[],
  arrayPos: number
): boolean {
  const heading = blocks[arrayPos];
  if (!heading || heading.headingLevel <= 0) return false;
  const next = blocks[arrayPos + 1];
  if (!next) return false;
  return next.headingLevel === 0 || next.headingLevel > heading.headingLevel;
}

/**
 * Compute target heading indices to fold for bulk outline actions.
 */
export function computeOutlineFoldTargets(
  blocks: readonly ArticleBlockDescriptor[],
  mode: FoldCommandType
): Set<number> {
  if (mode === "expand-all") {
    return new Set<number>();
  }

  const foldablePositions: number[] = [];
  let hasH2 = false;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.headingLevel > 0 && hasSectionChildren(blocks, i)) {
      foldablePositions.push(i);
      if (b.headingLevel === 2) hasH2 = true;
    }
  }

  if (mode === "collapse-all") {
    return new Set(foldablePositions.map((pos) => blocks[pos].index));
  }

  // "outline-h2": fold H2 (and deeper) sections so H1 and H2 skeleton remain visible
  const minLevel = hasH2 ? 2 : 1;
  const targets = new Set<number>();
  for (const pos of foldablePositions) {
    if (blocks[pos].headingLevel >= minLevel) {
      targets.add(blocks[pos].index);
    }
  }
  return targets;
}

/**
 * Return folded ancestor heading indices that currently hide `targetBlockIndex`.
 */
export function findAncestorFoldedHeadings(
  blocks: readonly ArticleBlockDescriptor[],
  targetBlockIndex: number,
  foldedHeadingIndices: ReadonlySet<number>
): number[] {
  const stack: ArticleBlockDescriptor[] = [];

  for (const block of blocks) {
    if (block.index > targetBlockIndex) break;

    if (block.index === targetBlockIndex) {
      if (block.headingLevel > 0) {
        while (
          stack.length > 0 &&
          stack[stack.length - 1].headingLevel >= block.headingLevel
        ) {
          stack.pop();
        }
      }
      break;
    }

    if (block.headingLevel > 0) {
      while (
        stack.length > 0 &&
        stack[stack.length - 1].headingLevel >= block.headingLevel
      ) {
        stack.pop();
      }
      stack.push(block);
    }
  }

  return stack
    .map((h) => h.index)
    .filter((idx) => foldedHeadingIndices.has(idx));
}
