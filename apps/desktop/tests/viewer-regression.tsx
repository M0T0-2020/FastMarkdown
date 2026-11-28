import React from "react";
import "../src/styles.css";
import { createRoot } from "react-dom/client";
import { MarkdownViewer } from "../src/components/MarkdownViewer";
import { clearKatexCache, getKatexCacheStats } from "../src/katexRenderer";
import {
  applyAnnotationHighlights,
  collectPreviewTextIndex,
  offsetsToDomRange,
} from "../src/components/annotationDom";
import { resolveQuoteOffsets } from "../src/annotations";
import { findPreviewMatches } from "../src/components/documentFindMatches";

// Run with Vite at /tests/viewer-regression.html. Uses the real Mermaid renderer.
const host = document.getElementById("test")!;
const output = document.getElementById("result")!;
const root = createRoot(host);
const frontmatter = {};
const sections = [];
let scrollTop = 0;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const sampleSvgDataUri =
  "data:image/svg+xml;base64," +
  btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200"><rect width="400" height="200" fill="#0d9488"/></svg>');

const content = String.raw`# Diagram

## 内的分析 $y_a$ + 応答 \(y_r\)

本文中の $r_{\mathrm{res}}$ は行内に表示する。

\[r_{\mathrm{emp}} = \frac{3}{\frac{1}{r_{\mathrm{res}}} + \frac{1}{r_{\mathrm{exp}}} + \frac{1}{r_{\mathrm{rec}}}}\]

$$
\sum_{i=1}^{n} x_i
$$

![Small SVG Diagram](${sampleSvgDataUri})

[Child Note](./child.md#section-1)

~~~mermaid
flowchart LR
 A["$$x_i^2 + \frac{1}{2}$$"] --> B["$$\sum_{i=1}^{n} x_i$$"]
~~~
`;

let currentContent = content;

function render() {
  root.render(<React.StrictMode><MarkdownViewer
    noteId="regression" content={currentContent} frontmatter={frontmatter} sections={sections}
    scrollTop={scrollTop} targetLine={null} targetHeading={null}
    onScrollChange={(value) => { scrollTop = value; render(); }}
    onTargetReached={() => {}}
    onOpenNote={() => {}}
  /></React.StrictMode>);
}
function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}
async function run() {
  render();
  const deadline = performance.now() + 15000;
  while (!host.querySelector(".mermaid-svg-container svg") && performance.now() < deadline) await frame();
  const svg = host.querySelector(".mermaid-svg-container svg");
  assert(svg, "Mermaid failed to render");
  const headingText = host.querySelector<HTMLElement>("h2 .heading-text")!;
  assert(headingText?.querySelectorAll(".katex:not(.katex-display .katex)").length === 2, "Heading math must remain inline");
  assert(getComputedStyle(headingText).display === "block", "Heading text and math must share a single flex item");
  const inlineMath = host.querySelector<HTMLElement>("p > .katex")!;
  assert(inlineMath, "Body math must remain inline");
  assert(inlineMath.getAttribute("role") === "math" && inlineMath.getAttribute("aria-label"), "Inline math must expose accessible math label");
  const displayMath = host.querySelectorAll<HTMLElement>(".katex-display:not(.mermaid-svg-container *)");
  assert(displayMath.length === 2, "Single-line and multiline equations must render in display mode");
  for (const equation of displayMath) {
    assert(!equation.querySelector(".katex-error"), "Display math must parse without errors");
    assert(equation.getAttribute("role") === "math" && equation.getAttribute("aria-label"), "Display math must expose accessible math label");
    assert(getComputedStyle(equation).textAlign === "center", "Display math must be centered");
    assert(parseFloat(getComputedStyle(equation.firstElementChild!).fontSize) > parseFloat(getComputedStyle(inlineMath).fontSize), "Display math must be larger than inline math");
  }
  const article = host.querySelector<HTMLElement>(".markdown-article")!;
  const nonMermaidMathml = Array.from(article.querySelectorAll(".katex-mathml")).filter(
    (el) => !el.closest(".mermaid-svg-container")
  );
  assert(nonMermaidMathml.length === 0, "Markdown KaTeX output:html must omit hidden .katex-mathml DOM");
  assert(svg!.querySelectorAll(".katex-html").length === 2, "Both math labels must use KaTeX HTML");
  assert(!svg!.querySelector(".katex-error"), "Math must parse without errors");
  assert(!svg!.textContent?.includes("$$"), "Math delimiters must not appear as literal text");
  let loadingCount = 0;
  const observer = new MutationObserver(() => {
    if (host.querySelector(".mermaid-loading")) loadingCount++;
  });
  observer.observe(host, { subtree: true, childList: true });
  for (let i = 0; i < 30; i++) {
    scrollTop = i * 20;
    render();
    await frame();
    assert(host.querySelector(".mermaid-svg-container svg") === svg, "SVG remounted on scroll update");
    assert(host.querySelector("p > .katex") === inlineMath, "Inline KaTeX DOM node remounted on scroll update");
    assert(host.querySelector(".katex-display:not(.mermaid-svg-container *)") === displayMath[0], "Display KaTeX DOM node remounted on scroll update");
  }
  assert(loadingCount === 0, "Loading indicator reappeared");
  const viewer = svg!.closest<HTMLElement>(".mermaid-viewer")!;
  const viewport = viewer.querySelector<HTMLElement>(".mermaid-svg-container")!;
  const fittedWidth = svg!.getBoundingClientRect().width;
  const fittedHeight = viewer.getBoundingClientRect().height;
  assert(fittedWidth > 0 && viewport.scrollWidth <= viewport.clientWidth + 1 &&
    viewport.scrollHeight <= viewport.clientHeight + 1, "The diagram must fit at opening");
  const zoomIn = viewer.querySelector<HTMLButtonElement>('[aria-label="拡大"]')!;
  for (let i = 0; i < 4; i++) {
    zoomIn.click();
    await frame();
  }
  assert(svg!.getBoundingClientRect().width > fittedWidth * 1.9, "Zoom must enlarge the actual SVG");
  assert(viewer.getBoundingClientRect().height === fittedHeight, "Zoom must keep the inline frame the same size");
  assert(viewer.querySelector(".mermaid-viewer-canvas > svg") === svg, "Zoom must preserve the original SVG");
  const beforePan = viewport.scrollLeft;
  viewer.querySelector<HTMLButtonElement>('[aria-label="右に移動"]')!.click();
  assert(viewport.scrollLeft > beforePan, "Direction buttons must pan inside the frame");
  viewer.querySelector<HTMLButtonElement>('[aria-label="縮小"]')!.click();
  await frame();
  assert(svg!.getBoundingClientRect().width < fittedWidth * 1.9, "Zoom out must shrink the SVG");
  viewer.querySelector<HTMLButtonElement>('[aria-label="全体表示"]')!.click();
  await frame();
  assert(svg!.getBoundingClientRect().width === fittedWidth && viewport.scrollLeft === 0 &&
    viewport.scrollTop === 0, "Fit must restore the original size and position");

  // Verify inline SVG image lightbox open, zoom, reset, and close without remounting Mermaid
  const imageTrigger = host.querySelector<HTMLButtonElement>(".markdown-image-trigger")!;
  assert(imageTrigger, "Inline SVG image must render inside a lightbox trigger button");
  imageTrigger.click();
  await frame();
  const lightbox = document.querySelector<HTMLDialogElement>("dialog.image-lightbox[open]")!;
  assert(lightbox, "Clicking an image must open the native lightbox modal");
  const lightboxImg = lightbox.querySelector<HTMLImageElement>(".image-lightbox-canvas > img")!;
  if (!lightboxImg.complete) {
    await new Promise<void>((resolve) => lightboxImg.addEventListener("load", () => resolve(), { once: true }));
    await frame();
  }
  const fittedImgWidth = lightboxImg.getBoundingClientRect().width;
  assert(fittedImgWidth > 0, "Lightbox image must render with non-zero width");
  const imgZoomIn = lightbox.querySelector<HTMLButtonElement>('[aria-label="拡大"]')!;
  for (let i = 0; i < 4; i++) {
    imgZoomIn.click();
    await frame();
  }
  assert(lightboxImg.getBoundingClientRect().width > fittedImgWidth * 1.9, "Lightbox zoom must enlarge the image");
  lightbox.querySelector<HTMLButtonElement>('[aria-label="全体表示"]')!.click();
  await frame();
  assert(Math.abs(lightboxImg.getBoundingClientRect().width - fittedImgWidth) < 1, "Lightbox fit must restore original width");
  lightbox.querySelector<HTMLButtonElement>('[aria-label="閉じる"]')!.click();
  await frame();
  assert(!document.querySelector("dialog.image-lightbox[open]"), "Close button must dismiss the lightbox");
  assert(host.querySelector(".mermaid-svg-container svg") === svg, "Lightbox open/zoom/close must never remount Mermaid SVG");
  assert(loadingCount === 0, "Lightbox interaction must not trigger Mermaid loading");

  const sourceButton = host.querySelector<HTMLButtonElement>(".mermaid-block-wrapper button")!;
  sourceButton.click();
  await frame();
  render();
  await frame();
  assert(host.querySelector(".mermaid-block-wrapper .fallback-pre"), "Source toggle state lost on parent update");
  observer.disconnect();

  // Verify fenced ```math block and invalid LaTeX error fallback
  currentContent = [
    "# Fenced & Error",
    "",
    "```math",
    String.raw`\int_{0}^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`,
    "```",
    "",
    String.raw`Broken math: $\invalidcmd{$`,
  ].join("\n");
  scrollTop = 0;
  render();
  await frame();
  const fencedDisplay = host.querySelectorAll<HTMLElement>(".katex-display:not(.mermaid-svg-container *)");
  assert(fencedDisplay.length === 1 && !fencedDisplay[0].querySelector(".katex-error"), "Fenced ```math block must render as display math without error");
  const katexErr = host.querySelector<HTMLElement>(".katex-error");
  assert(katexErr && katexErr.getAttribute("title"), "Invalid LaTeX must render .katex-error with title");

  // Verify heavy 240-formula document cold vs warm cached remount & scroll stability
  const heavyFormulas = [
    String.raw`\mathrm{Attention}(Q, K, V) = \mathrm{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V`,
    String.raw`\mathcal{L}_{\mathrm{CFM}}(\theta) = \mathbb{E}_{t, x_0, x_1}\left[\|v_\theta(x_t, t) - (x_1 - x_0)\|^2\right]`,
    String.raw`r_{\mathrm{emp}} = \frac{3}{\frac{1}{r_{\mathrm{res}}} + \frac{1}{r_{\mathrm{exp}}} + \frac{1}{r_{\mathrm{rec}}}}`,
    String.raw`Q \in \mathbb{R}^{N \times d_k}`,
  ];
  const heavyLines: string[] = [];
  for (let i = 0; i < 240; i++) {
    if (i % 40 === 0) heavyLines.push(`## Section ${i / 40 + 1}`);
    const f = heavyFormulas[i % heavyFormulas.length] + ` + x_{${i % 60}}`;
    heavyLines.push(i % 4 === 0 ? `$$\n${f}\n$$` : `式 $${f}$ の解説。`);
  }
  const heavyMd = heavyLines.join("\n\n");

  clearKatexCache();
  currentContent = heavyMd;
  const coldStart = performance.now();
  render();
  await frame();
  const coldMs = performance.now() - coldStart;

  const heavyDisplays = host.querySelectorAll<HTMLElement>(".markdown-article .katex-display");
  const heavyKatexAll = host.querySelectorAll<HTMLElement>(".markdown-article .katex");
  assert(heavyDisplays.length === 60, `Expected 60 display blocks, got ${heavyDisplays.length}`);
  assert(heavyKatexAll.length === 240, `Expected 240 katex formulas, got ${heavyKatexAll.length}`);
  assert(host.querySelectorAll(".markdown-article .katex-mathml").length === 0, "Heavy doc must have zero .katex-mathml nodes");

  // Simulate unmount (tab eviction / edit toggle) then warm remount
  currentContent = "";
  render();
  await frame();
  assert(host.querySelectorAll(".markdown-article .katex").length === 0, "Unmounted empty doc must clear katex nodes");

  currentContent = heavyMd;
  const warmStart = performance.now();
  render();
  await frame();
  const warmMs = performance.now() - warmStart;

  const statsAfterWarm = getKatexCacheStats();
  assert(statsAfterWarm.hits >= 240, `Expected >= 240 cache hits on warm remount, got ${statsAfterWarm.hits}`);
  const firstHeavyDisplay = host.querySelector(".markdown-article .katex-display");
  const firstHeavyInline = host.querySelector(".markdown-article p > .katex");
  const heavyScrollEl = host.querySelector<HTMLElement>(".markdown-viewer-scroll")!;
  for (let i = 1; i <= 10; i++) {
    heavyScrollEl.scrollTop = i * 180;
    scrollTop = heavyScrollEl.scrollTop;
    render();
    await frame();
    assert(host.querySelector(".markdown-article .katex-display") === firstHeavyDisplay, "Heavy display math remounted during scroll");
    assert(host.querySelector(".markdown-article p > .katex") === firstHeavyInline, "Heavy inline math remounted during scroll");
  }

  // Verify tight list with mixed bold, inline math, display math, and nested list wraps bare text nodes for WebKit ::highlight()
  currentContent = String.raw`
2. **3 連 層間混合 Residual Block（式 13, $b = 0, 1, 2$）**：3つのブロックは空間ストライド $(1, 2, 2)$ を持ち、**層間の情報を混合** し、加算する：
   $$
   \tilde{u}_b = \sigma(\mathrm{GN}_{b,1}(\mathrm{Conv}_{b,1}(u_b)))
   $$
   - サブ項目テキスト
`;
  scrollTop = 0;
  render();
  await frame();
  const tightArticle = host.querySelector<HTMLElement>(".markdown-article")!;
  const tightLis = tightArticle.querySelectorAll("li");
  assert(tightLis.length === 2, `Expected 2 tight list items, got ${tightLis.length}`);
  for (const li of tightLis) {
    for (const child of Array.from(li.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const val = child.textContent ?? "";
        assert(val.includes("\n") && val.trim() === "", `Unexpected bare text node inside <li>: ${JSON.stringify(val)}`);
      }
    }
  }
  const textIndex = collectPreviewTextIndex(tightArticle);
  const expectedQuote = "3 連 層間混合 Residual Block（式 13, b=0,1,2）：3つのブロックは空間ストライド (1,2,2) を持ち、層間の情報を混合 し、加算する：";
  const resolvedOffsets = resolveQuoteOffsets(textIndex.text, {
    quote: expectedQuote,
    prefix: "",
    suffix: "",
    start_offset: 0,
    end_offset: expectedQuote.length,
  });
  assert(resolvedOffsets, "Must resolve quote spanning bold, bare prose, and inline math in tight <li>");
  const highlightRange = offsetsToDomRange(textIndex, resolvedOffsets!.start, resolvedOffsets!.end);
  assert(highlightRange && highlightRange.getClientRects().length > 0, "Resolved highlight range must have client rects");
  const cleanupHighlight = applyAnnotationHighlights(
    [
      {
        annotation: {
          id: "mixed-li-test",
          note_id: "regression",
          kind: "important",
          quote: expectedQuote,
          prefix: "",
          suffix: "",
          start_offset: resolvedOffsets!.start,
          end_offset: resolvedOffsets!.end,
          heading: "",
          start_line: 1,
          comment: "",
          resolved: false,
          created_at: 1,
          updated_at: 1,
        },
        range: highlightRange!,
        start: resolvedOffsets!.start,
        end: resolvedOffsets!.end,
      },
    ],
    null,
    host.querySelector<HTMLElement>(".markdown-viewer-inner"),
    host.querySelector<HTMLElement>(".markdown-viewer-scroll")
  );
  if (typeof CSS !== "undefined" && CSS.highlights) {
    assert(CSS.highlights.has("annotation-important"), "CSS.highlights must register annotation-important");
  }
  const findMatches = findPreviewMatches(tightArticle, "空間ストライド", false);
  assert(findMatches.length === 1 && findMatches[0].getClientRects().length > 0, "DocumentFind must match bare prose inside tight <li>");
  cleanupHighlight?.();

  output.textContent = [
    "PASS: Mermaid fractions, subscripts and sums render with KaTeX HTML",
    "PASS: 30 scroll-state updates retain the same SVG and KaTeX DOM",
    "PASS: no repeated Mermaid loading",
    "PASS: Mermaid zoom and pan stay inside the inline viewer",
    "PASS: Image lightbox opens, zooms, resets, and preserves Mermaid state",
    "PASS: source toggle survives parent render",
    `PASS: KaTeX output:html + LRU cache verified (240 formulas: cold=${coldMs.toFixed(1)}ms, warm=${warmMs.toFixed(1)}ms, hits=${statsAfterWarm.hits})`,
    "PASS: tight mixed-content list wraps bare text nodes for WebKit ::highlight()",
  ].join("\n");
}
run().catch((error) => { output.textContent = "FAIL: " + String(error); });
