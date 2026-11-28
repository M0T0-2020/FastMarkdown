import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRelativeMarkdownLink } from "../src/markdownLinks.ts";

test("parses relative markdown paths, percent-encoded names, queries, and heading fragments", () => {
  assert.deepEqual(parseRelativeMarkdownLink("./ノート一覧.md"), {
    path: "./ノート一覧.md",
    heading: null,
  });
  assert.deepEqual(
    parseRelativeMarkdownLink("./%E3%83%8E%E3%83%BC%E3%83%88%E4%B8%80%E8%A6%A7.md"),
    {
      path: "./%E3%83%8E%E3%83%BC%E3%83%88%E4%B8%80%E8%A6%A7.md",
      heading: null,
    }
  );
  assert.deepEqual(
    parseRelativeMarkdownLink("../dir/note.markdown#1-%E6%A6%82%E8%A6%81"),
    {
      path: "../dir/note.markdown",
      heading: "1-概要",
    }
  );
  assert.deepEqual(parseRelativeMarkdownLink("guide.md?v=1#intro"), {
    path: "guide.md",
    heading: "intro",
  });
  assert.deepEqual(parseRelativeMarkdownLink("/docs/readme.md"), {
    path: "/docs/readme.md",
    heading: null,
  });
});

test("ignores anchors, external schemes, protocol-relative URLs, non-markdown paths, and empty links", () => {
  assert.equal(parseRelativeMarkdownLink("#same-page"), null);
  assert.equal(parseRelativeMarkdownLink("https://example.com/a.md"), null);
  assert.equal(parseRelativeMarkdownLink("http://example.com/a.md"), null);
  assert.equal(parseRelativeMarkdownLink("mailto:a@b.com"), null);
  assert.equal(parseRelativeMarkdownLink("./image.svg"), null);
  assert.equal(parseRelativeMarkdownLink("//cdn.example.com/a.md"), null);
  assert.equal(parseRelativeMarkdownLink(""), null);
  assert.equal(parseRelativeMarkdownLink("   "), null);
});
