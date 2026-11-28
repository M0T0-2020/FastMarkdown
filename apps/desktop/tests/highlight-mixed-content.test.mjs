import { test } from "node:test";
import assert from "node:assert/strict";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { rehypeWrapMixedInlineText } from "../src/rehypeWrapMixedInlineText.ts";

function collectAllNodes(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectAllNodes(item, out);
    return out;
  }
  out.push(node);
  if (node.props?.children) collectAllNodes(node.props.children, out);
  return out;
}

function flattenChildren(children) {
  if (children === undefined || children === null || typeof children === "boolean") return [];
  return Array.isArray(children) ? children.flatMap(flattenChildren) : [children];
}

function collectVisibleText(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectVisibleText).join("");
  if (!node || typeof node !== "object") return "";
  return collectVisibleText(node.props?.children);
}

test("wraps bare text nodes inside tight list items mixing inline and display math", () => {
  const md = String.raw`
2. **3 連 層間混合 Residual Block（式 13, $b = 0, 1, 2$）**：3つのブロックは空間ストライド $(1, 2, 2)$ を持ち、**層間の情報を混合** し、加算する：
   $$
   \tilde{u}_b = \sigma(\mathrm{GN}_{b,1}(\mathrm{Conv}_{b,1}(u_b)))
   $$
`;

  const tree = ReactMarkdown({
    children: md,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [rehypeWrapMixedInlineText],
  });

  const nodes = collectAllNodes(tree);
  const li = nodes.find((n) => n.type === "li");
  assert.ok(li, "Expected <li> element");

  const directChildren = flattenChildren(li.props?.children);
  const bareNonFormattingText = directChildren.filter(
    (c) => typeof c === "string" && !(c.includes("\n") && c.trim() === "")
  );
  assert.deepEqual(
    bareNonFormattingText,
    [],
    `<li> must not contain bare non-formatting text nodes, found: ${JSON.stringify(bareNonFormattingText)}`
  );

  const textRuns = directChildren.filter(
    (c) => c && typeof c === "object" && c.type === "span" && c.props?.className === "md-text-run"
  );
  assert.ok(textRuns.length >= 3, "Expected wrapped .md-text-run spans for prose and spaces");
  assert.ok(
    textRuns.some((span) => String(span.props.children).includes("空間ストライド")),
    "Expected prose text inside .md-text-run"
  );

  const formattingNewlines = directChildren.filter(
    (c) => typeof c === "string" && c.includes("\n") && c.trim() === ""
  );
  assert.ok(formattingNewlines.length >= 1, "Formatting newlines should remain unwrapped");

  const strongs = directChildren.filter((c) => c && typeof c === "object" && c.type === "strong");
  assert.equal(strongs.length, 2, "<strong> elements must remain direct children of <li>");

  const inlineMath = directChildren.find(
    (c) =>
      c &&
      typeof c === "object" &&
      c.type === "code" &&
      typeof c.props?.className === "string" &&
      c.props.className.includes("math-inline")
  );
  assert.ok(inlineMath, "Inline math must remain a direct child of <li>");
});

test("wraps bare text in tight nested lists, code blocks inside li, and paragraphs with images", () => {
  const md = [
    "- 親アイテム前半",
    "  - 子アイテム",
    "- コード付き項目",
    "  ```ts",
    "  const x = 1;",
    "  ```",
    "  コード後テキスト",
    "",
    "画像前テキスト ![alt](./img.png) 画像後テキスト",
  ].join("\n");

  const tree = ReactMarkdown({
    children: md,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [rehypeWrapMixedInlineText],
  });

  const nodes = collectAllNodes(tree);
  const lis = nodes.filter((n) => n.type === "li");
  assert.equal(lis.length, 3);
  for (const li of lis) {
    const bare = flattenChildren(li.props?.children).filter(
      (c) => typeof c === "string" && !(c.includes("\n") && c.trim() === "")
    );
    assert.deepEqual(bare, []);
  }

  const paragraphs = nodes.filter((n) => n.type === "p");
  const imgPara = paragraphs.find((p) =>
    flattenChildren(p.props?.children).some((c) => c && typeof c === "object" && c.type === "img")
  );
  assert.ok(imgPara, "Expected paragraph containing image");
  const bareInImgPara = flattenChildren(imgPara.props?.children).filter(
    (c) => typeof c === "string" && !(c.includes("\n") && c.trim() === "")
  );
  assert.deepEqual(bareInImgPara, []);
});

test("does not add .md-text-run wrappers to plain paragraphs without block children", () => {
  const md = "普通の段落 $x$ テキストと **太字** です。";
  const tree = ReactMarkdown({
    children: md,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [rehypeWrapMixedInlineText],
  });

  const nodes = collectAllNodes(tree);
  const textRuns = nodes.filter(
    (n) => n.type === "span" && n.props?.className === "md-text-run"
  );
  assert.equal(textRuns.length, 0);
});

test("preserves character-for-character visible text for annotation offset compatibility", () => {
  const md = String.raw`
1. 最初の項目 **強調** と $a + b$
   - サブ項目 1
   - サブ項目 2
2. **3 連 層間混合 Residual Block（式 13, $b = 0, 1, 2$）**：3つのブロックは空間ストライド $(1, 2, 2)$ を持ち、**層間の情報を混合** し、加算する：
   $$
   \tilde{u}_b = \sigma(\mathrm{GN}_{b,1}(\mathrm{Conv}_{b,1}(u_b)))
   $$

通常の段落も $x_i$ 含む。
`;

  const withoutPlugin = ReactMarkdown({
    children: md,
    remarkPlugins: [remarkGfm, remarkMath],
  });
  const withPlugin = ReactMarkdown({
    children: md,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [rehypeWrapMixedInlineText],
  });

  assert.equal(collectVisibleText(withPlugin), collectVisibleText(withoutPlugin));
});
