import { test } from "node:test";
import assert from "node:assert/strict";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import {
  clearKatexCache,
  createLruCache,
  getKatexCacheStats,
  hasMathSyntax,
  preloadKatexFonts,
  renderKatexToHtml,
} from "../src/katexRenderer.ts";

test("createLruCache refreshes recency on get and evicts oldest entry at capacity", () => {
  const cache = createLruCache(2);
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1); // "a" becomes most-recent; "b" is oldest
  cache.set("c", 3); // evicts "b"
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("c"), 3);
  assert.equal(cache.size(), 2);
  cache.clear();
  assert.equal(cache.size(), 0);
});

test("renderKatexToHtml uses output:html, caches per displayMode, and handles errors safely", () => {
  clearKatexCache();

  const inlineRes = renderKatexToHtml(String.raw`r_{\mathrm{res}}`, false);
  assert.equal(inlineRes.wrapperKind, "inline");
  assert.match(inlineRes.innerHtml, /class="katex-html"/);
  assert.ok(!inlineRes.innerHtml.includes("katex-mathml"));
  assert.ok(!inlineRes.innerHtml.includes("<math"));

  // Same latex in displayMode must be cached separately
  const displayRes = renderKatexToHtml(String.raw`r_{\mathrm{res}}`, true);
  assert.equal(displayRes.wrapperKind, "display");
  assert.match(displayRes.innerHtml, /class="katex"/);
  assert.ok(!displayRes.innerHtml.includes("katex-mathml"));
  assert.ok(!displayRes.innerHtml.includes("<math"));

  const statsAfterMisses = getKatexCacheStats();
  assert.equal(statsAfterMisses.misses, 2);
  assert.equal(statsAfterMisses.hits, 0);
  assert.equal(statsAfterMisses.size, 2);

  // Cache hits
  const inlineHit = renderKatexToHtml(String.raw`r_{\mathrm{res}}`, false);
  const displayHit = renderKatexToHtml(String.raw`r_{\mathrm{res}}`, true);
  assert.equal(inlineHit, inlineRes);
  assert.equal(displayHit, displayRes);
  const statsAfterHits = getKatexCacheStats();
  assert.equal(statsAfterHits.hits, 2);
  assert.equal(statsAfterHits.misses, 2);

  // Syntax error returns error variant without throwing
  const errRes = renderKatexToHtml(String.raw`\frac{1}{`, true);
  assert.equal(errRes.wrapperKind, "error");
  assert.match(errRes.errorTitle, /ParseError|Expected/i);

  // Edge cases: partial error, \tag, aligned, Japanese \text
  const partialErr = renderKatexToHtml(String.raw`a + \unknowncmd + b`, false);
  assert.equal(partialErr.wrapperKind, "inline");
  assert.ok(!partialErr.innerHtml.includes("katex-mathml"));

  const tagged = renderKatexToHtml(String.raw`a = b \tag{1}`, true);
  assert.equal(tagged.wrapperKind, "display");
  assert.ok(!tagged.innerHtml.includes("katex-mathml"));

  const aligned = renderKatexToHtml(
    String.raw`\begin{aligned} a &= b \\ c &= d \end{aligned}`,
    true
  );
  assert.equal(aligned.wrapperKind, "display");

  const jp = renderKatexToHtml(String.raw`\text{日本語} + x_i`, false);
  assert.equal(jp.wrapperKind, "inline");
});

test("hasMathSyntax and preloadKatexFonts handle math detection and non-DOM environment", async () => {
  assert.equal(hasMathSyntax("通常の文章のみ"), false);
  assert.equal(hasMathSyntax("Inline $x^2$ math"), true);
  assert.equal(hasMathSyntax(String.raw`Delim \(x\)`), true);
  assert.equal(hasMathSyntax(String.raw`Delim \[x\]`), true);
  assert.equal(hasMathSyntax("```math\nx+1\n```"), true);
  assert.equal(hasMathSyntax("~~~math\nx+1\n~~~"), true);
  await preloadKatexFonts();
});

function countReactElements(node) {
  if (!node || typeof node !== "object") return 0;
  if (Array.isArray(node)) {
    let total = 0;
    for (const item of node) total += countReactElements(item);
    return total;
  }
  let count = 1;
  if (node.props?.children) {
    count += countReactElements(node.props.children);
  }
  return count;
}

function renderNewPipeline(markdown) {
  const tree = ReactMarkdown({
    children: markdown,
    remarkPlugins: [remarkGfm, remarkMath],
  });
  let mathCount = 0;
  function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const cls = typeof node.props?.className === "string" ? node.props.className : "";
    if (
      node.type === "code" &&
      (cls.includes("math-inline") || cls.includes("math-display") || cls.includes("language-math"))
    ) {
      const displayMode =
        cls.includes("math-display") || (cls.includes("language-math") && !cls.includes("math-inline"));
      const latex = String(node.props.children ?? "").replace(/\n$/, "");
      renderKatexToHtml(latex, displayMode);
      mathCount++;
    }
    if (node.props?.children) walk(node.props.children);
  }
  walk(tree);
  return { elementCount: countReactElements(tree), mathCount };
}

test("benchmark: custom KatexMath + LRU cache + output:html outperforms rehype-katex", () => {
  const templates = [
    String.raw`\mathrm{Attention}(Q, K, V) = \mathrm{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V`,
    String.raw`\mathcal{L}_{\mathrm{CFM}}(\theta) = \mathbb{E}_{t, x_0, x_1}\left[\|v_\theta(x_t, t) - (x_1 - x_0)\|^2\right]`,
    String.raw`r_{\mathrm{emp}} = \frac{3}{\frac{1}{r_{\mathrm{res}}} + \frac{1}{r_{\mathrm{exp}}} + \frac{1}{r_{\mathrm{rec}}}}`,
    String.raw`Q \in \mathbb{R}^{N \times d_k}`,
    String.raw`x_t`,
    String.raw`\theta`,
  ];

  // (a) Realistic 300-formula note (69 unique expressions)
  const realisticLines = [];
  for (let i = 0; i < 300; i++) {
    const f = templates[i % templates.length] + (i % 5 === 0 ? ` + a_{${i}}` : "");
    realisticLines.push(i % 4 === 0 ? `$$\n${f}\n$$` : `テキスト中の数式 $${f}$ の説明。`);
  }
  const realisticMd = realisticLines.join("\n\n");

  // (b) Worst-case 300 all-unique formulas
  const uniqueMd = Array.from({ length: 300 }, (_, i) => {
    const f = String.raw`\mathrm{Attn}_{${i}}(Q, K, V) = \mathrm{softmax}\left(\frac{Q_{${i}} K_{${i}}^\top}{\sqrt{d_k}}\right)V_{${i}}`;
    return i % 3 === 0 ? `$$\n${f}\n$$` : `式 $${f}$ の解説。`;
  }).join("\n\n");

  // JIT warmup
  ReactMarkdown({
    children: "$x$",
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [[rehypeKatex, { throwOnError: false, strict: false }]],
  });
  renderNewPipeline("$x$");

  // Old pipeline on realistic 300
  const oldT0 = performance.now();
  const oldRealisticTree = ReactMarkdown({
    children: realisticMd,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [[rehypeKatex, { throwOnError: false, strict: false }]],
  });
  const oldRealisticMs = performance.now() - oldT0;
  const oldRealisticElements = countReactElements(oldRealisticTree);

  // New pipeline cold + warm on realistic 300
  clearKatexCache();
  const newColdT0 = performance.now();
  const newRealisticCold = renderNewPipeline(realisticMd);
  const newRealisticColdMs = performance.now() - newColdT0;

  const newWarmT0 = performance.now();
  const newRealisticWarm = renderNewPipeline(realisticMd);
  const newRealisticWarmMs = performance.now() - newWarmT0;

  assert.equal(newRealisticCold.mathCount, 300);
  assert.equal(newRealisticWarm.mathCount, 300);
  assert.equal(getKatexCacheStats().size, 69);

  // Old vs New cold on 300 all-unique
  const oldUniqT0 = performance.now();
  ReactMarkdown({
    children: uniqueMd,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [[rehypeKatex, { throwOnError: false, strict: false }]],
  });
  const oldUniqueMs = performance.now() - oldUniqT0;

  clearKatexCache();
  const newUniqT0 = performance.now();
  const newUniqueCold = renderNewPipeline(uniqueMd);
  const newUniqueColdMs = performance.now() - newUniqT0;

  assert.equal(newUniqueCold.mathCount, 300);
  assert.equal(getKatexCacheStats().size, 300);

  console.log(
    `[KaTeX Benchmark] realistic(300, 69 unique): old=${oldRealisticMs.toFixed(1)}ms (${oldRealisticElements} elements) | newCold=${newRealisticColdMs.toFixed(1)}ms | newWarm=${newRealisticWarmMs.toFixed(1)}ms (${newRealisticCold.elementCount} elements)`
  );
  console.log(
    `[KaTeX Benchmark] all-unique(300): old=${oldUniqueMs.toFixed(1)}ms | newCold=${newUniqueColdMs.toFixed(1)}ms`
  );

  assert.ok(
    newRealisticCold.elementCount * 10 < oldRealisticElements,
    `Expected React elements < 1/10 of old (${newRealisticCold.elementCount} vs ${oldRealisticElements})`
  );
  assert.ok(
    newRealisticColdMs * 2 < oldRealisticMs,
    `Expected realistic cold pass >= 2x faster (${newRealisticColdMs.toFixed(1)}ms vs ${oldRealisticMs.toFixed(1)}ms)`
  );
  assert.ok(
    newRealisticWarmMs * 5 < oldRealisticMs,
    `Expected realistic cached pass >= 5x faster (${newRealisticWarmMs.toFixed(1)}ms vs ${oldRealisticMs.toFixed(1)}ms)`
  );
  assert.ok(
    newUniqueColdMs * 2 < oldUniqueMs,
    `Expected all-unique cold pass >= 2x faster (${newUniqueColdMs.toFixed(1)}ms vs ${oldUniqueMs.toFixed(1)}ms)`
  );
});
