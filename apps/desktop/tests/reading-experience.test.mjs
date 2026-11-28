import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LINE_HEIGHT,
  MAX_LINE_HEIGHT,
  MIN_LINE_HEIGHT,
  clampLineHeight,
  computeFoldedBlockIndices,
  computeOutlineFoldTargets,
  estimateReadingStats,
  findAncestorFoldedHeadings,
  normalizeFontFamily,
  normalizeProseWidth,
  normalizeThemeMode,
} from "../src/readingPreferences.ts";
import {
  getViewerActiveOutlineHeading,
  getViewerFoldSummary,
  getViewerReadingProgress,
  getViewerReadingProgressPercent,
  resetViewerUiState,
  setViewerActiveOutlineHeading,
  setViewerFoldSummary,
  setViewerReadingProgress,
  subscribeViewerActiveOutlineHeading,
  subscribeViewerFoldSummary,
  subscribeViewerReadingProgressFrame,
  subscribeViewerReadingProgressPercent,
} from "../src/viewerUiState.ts";

test("preference normalizers return valid values or safe defaults", () => {
  assert.equal(normalizeThemeMode("dark"), "dark");
  assert.equal(normalizeThemeMode("light"), "light");
  assert.equal(normalizeThemeMode("sepia"), "sepia");
  assert.equal(normalizeThemeMode("unknown"), "dark");
  assert.equal(normalizeThemeMode(null), "dark");

  assert.equal(normalizeProseWidth("narrow"), "narrow");
  assert.equal(normalizeProseWidth("wide"), "wide");
  assert.equal(normalizeProseWidth("full"), "full");
  assert.equal(normalizeProseWidth("bogus"), "standard");
  assert.equal(normalizeProseWidth(undefined), "standard");

  assert.equal(normalizeFontFamily("sans"), "sans");
  assert.equal(normalizeFontFamily("serif"), "serif");
  assert.equal(normalizeFontFamily("mono"), "sans");

  assert.equal(clampLineHeight(undefined), DEFAULT_LINE_HEIGHT);
  assert.equal(clampLineHeight("not-a-number"), DEFAULT_LINE_HEIGHT);
  assert.equal(clampLineHeight(1.0), MIN_LINE_HEIGHT);
  assert.equal(clampLineHeight(3.5), MAX_LINE_HEIGHT);
  assert.equal(clampLineHeight("2.05"), 2.05);
});

test("estimateReadingStats strips frontmatter and estimates mixed JA/EN reading time", () => {
  assert.deepEqual(estimateReadingStats(""), {
    minutes: 0,
    cjkChars: 0,
    latinWords: 0,
    label: "0 分",
  });

  const frontmatterOnly = `---
title: Metadata Only Note
tags: [a, b, c]
---
`;
  assert.equal(estimateReadingStats(frontmatterOnly).label, "0 分");

  const shortNote = "# Title\n短いメモ。[リンク](https://example.com) と ![alt](./img.png)";
  const shortStats = estimateReadingStats(shortNote);
  assert.equal(shortStats.label, "1 分未満");
  assert.equal(shortStats.minutes, 1);

  const longNote = [
    "---",
    "title: Long Paper",
    "---",
    "# Section",
    "あ".repeat(900),
    Array.from({ length: 400 }, () => "token").join(" "),
  ].join("\n");
  const longStats = estimateReadingStats(longNote);
  assert.equal(longStats.minutes, 4);
  assert.equal(longStats.label, "約 4 分");
});

test("computeFoldedBlockIndices hides subtree up to same-or-higher heading level", () => {
  const blocks = [
    { index: 0, headingLevel: 1 },
    { index: 1, headingLevel: 0 },
    { index: 2, headingLevel: 2 },
    { index: 3, headingLevel: 0 },
    { index: 4, headingLevel: 3 },
    { index: 5, headingLevel: 0 },
    { index: 6, headingLevel: 2 },
    { index: 7, headingLevel: 0 },
    { index: 8, headingLevel: 1 },
  ];

  // Fold H2 at index 2: hides paragraph 3, H3 at 4, paragraph 5; stops before H2 at 6
  const foldedH2 = computeFoldedBlockIndices(blocks, new Set([2]));
  assert.deepEqual([...foldedH2.hiddenIndices], [3, 4, 5]);
  assert.equal(foldedH2.hiddenCountByHeading.get(2), 3);

  // Fold H1 at index 0: hides everything until next H1 at index 8
  const foldedH1 = computeFoldedBlockIndices(blocks, new Set([0]));
  assert.deepEqual([...foldedH1.hiddenIndices], [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(foldedH1.hiddenCountByHeading.get(0), 7);
});

test("computeOutlineFoldTargets supports expand-all, outline-h2 (with H1 fallback), and collapse-all", () => {
  const mixedBlocks = [
    { index: 0, headingLevel: 1 },
    { index: 1, headingLevel: 2 },
    { index: 2, headingLevel: 0 },
    { index: 3, headingLevel: 3 },
    { index: 4, headingLevel: 0 },
    { index: 5, headingLevel: 2 }, // empty trailing H2 has no children
  ];

  assert.deepEqual([...computeOutlineFoldTargets(mixedBlocks, "expand-all")], []);
  assert.deepEqual([...computeOutlineFoldTargets(mixedBlocks, "outline-h2")], [1, 3]);
  assert.deepEqual([...computeOutlineFoldTargets(mixedBlocks, "collapse-all")], [0, 1, 3]);

  const h1OnlyBlocks = [
    { index: 0, headingLevel: 1 },
    { index: 1, headingLevel: 0 },
    { index: 2, headingLevel: 1 },
    { index: 3, headingLevel: 0 },
  ];
  assert.deepEqual([...computeOutlineFoldTargets(h1OnlyBlocks, "outline-h2")], [0, 2]);
});

test("findAncestorFoldedHeadings returns folded enclosing headings for nested targets", () => {
  const blocks = [
    { index: 0, headingLevel: 1 },
    { index: 1, headingLevel: 0 },
    { index: 2, headingLevel: 2 },
    { index: 3, headingLevel: 3 },
    { index: 4, headingLevel: 0 },
    { index: 5, headingLevel: 2 },
    { index: 6, headingLevel: 0 },
  ];

  const folded = new Set([0, 2]);
  assert.deepEqual(findAncestorFoldedHeadings(blocks, 4, folded), [0, 2]);
  assert.deepEqual(findAncestorFoldedHeadings(blocks, 6, folded), [0]);
  assert.deepEqual(findAncestorFoldedHeadings(blocks, 2, folded), [0]);
  assert.deepEqual(findAncestorFoldedHeadings(blocks, 0, folded), []);
});

test("viewerUiState separates frame updates from integer percentage updates and deduplicates snapshots", () => {
  resetViewerUiState();
  setViewerActiveOutlineHeading(null);

  let frameCalls = 0;
  let percentCalls = 0;
  let headingCalls = 0;
  let foldCalls = 0;

  const unsubFrame = subscribeViewerReadingProgressFrame(() => { frameCalls++; });
  const unsubPercent = subscribeViewerReadingProgressPercent(() => { percentCalls++; });
  const unsubHeading = subscribeViewerActiveOutlineHeading(() => { headingCalls++; });
  const unsubFold = subscribeViewerFoldSummary(() => { foldCalls++; });

  try {
    setViewerReadingProgress({ ratio: 0.421, scrollable: true });
    assert.equal(frameCalls, 1);
    assert.equal(percentCalls, 1);
    const snap1 = getViewerReadingProgressPercent();
    assert.deepEqual(snap1, { percent: 42, scrollable: true });

    // Sub-percent fractional change updates frame listeners only, keeps percent snapshot identity
    setViewerReadingProgress({ ratio: 0.424, scrollable: true });
    assert.equal(frameCalls, 2);
    assert.equal(percentCalls, 1);
    assert.equal(getViewerReadingProgressPercent(), snap1);
    assert.equal(getViewerReadingProgress().ratio, 0.424);

    // Exact duplicate update fires neither listener
    setViewerReadingProgress({ ratio: 0.424, scrollable: true });
    assert.equal(frameCalls, 2);
    assert.equal(percentCalls, 1);

    // Crossing integer boundary notifies percent listener with a new snapshot
    setViewerReadingProgress({ ratio: 0.431, scrollable: true });
    assert.equal(frameCalls, 3);
    assert.equal(percentCalls, 2);
    assert.equal(getViewerReadingProgressPercent().percent, 43);

    // Heading deduplication
    setViewerActiveOutlineHeading("Section 1");
    setViewerActiveOutlineHeading("Section 1");
    assert.equal(headingCalls, 1);
    assert.equal(getViewerActiveOutlineHeading(), "Section 1");

    // Fold summary structural deduplication
    setViewerFoldSummary({ foldedCount: 1, foldableCount: 3, foldedHeadings: ["Sec A"] });
    const foldSnap = getViewerFoldSummary();
    setViewerFoldSummary({ foldedCount: 1, foldableCount: 3, foldedHeadings: ["Sec A"] });
    assert.equal(foldCalls, 1);
    assert.equal(getViewerFoldSummary(), foldSnap);

    // Reset clears progress and fold summary cleanly
    resetViewerUiState();
    assert.deepEqual(getViewerReadingProgress(), { ratio: 0, percent: 0, scrollable: false });
    assert.deepEqual(getViewerFoldSummary(), { foldedCount: 0, foldableCount: 0, foldedHeadings: [] });
  } finally {
    unsubFrame();
    unsubPercent();
    unsubHeading();
    unsubFold();
  }
});
