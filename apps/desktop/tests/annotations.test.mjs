import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatStudyNotesMarkdown,
  resolveQuoteOffsets,
} from "../src/annotations.ts";

test("resolveQuoteOffsets matches exact offsets when unchanged", () => {
  const text = "Flow Matching は連続時間モデルであり、少ステップ推論が可能。";
  const quote = "少ステップ推論";
  const start = text.indexOf(quote);
  const resolved = resolveQuoteOffsets(text, {
    quote,
    prefix: text.slice(Math.max(0, start - 10), start),
    suffix: text.slice(start + quote.length, start + quote.length + 10),
    start_offset: start,
    end_offset: start + quote.length,
  });

  assert.deepEqual(resolved, {
    start,
    end: start + quote.length,
    matchQuality: "exact",
  });
});

test("resolveQuoteOffsets disambiguates repeated quotes using prefix/suffix context after edits", () => {
  const original =
    "前半のODEソルバは速度が遅い。\n後半では、少ステップのODEソルバで高速化する。";
  const quote = "ODEソルバ";
  const secondIdx = original.lastIndexOf(quote);
  const anchor = {
    quote,
    prefix: "後半では、少ステップの",
    suffix: "で高速化する。",
    start_offset: secondIdx,
    end_offset: secondIdx + quote.length,
  };

  // Prepend new paragraph so original start_offset shifts significantly
  const edited =
    "# 追記セクション\n新しい導入文をここに追加しました。\n\n" + original;
  const resolved = resolveQuoteOffsets(edited, anchor);
  assert.ok(resolved);
  assert.equal(resolved.matchQuality, "context");
  assert.equal(resolved.start, edited.lastIndexOf(quote));
  assert.equal(edited.slice(resolved.start, resolved.end), quote);
});

test("resolveQuoteOffsets falls back to whitespace-normalized matching", () => {
  const edited =
    "線形補間   x_t  =  (1 - t) x_0 + t x_1\nを用いる。";
  const resolved = resolveQuoteOffsets(edited, {
    quote: "x_t = (1 - t) x_0 + t x_1",
    prefix: "線形補間 ",
    suffix: " を用いる。",
    start_offset: 0,
    end_offset: 10,
  });

  assert.ok(resolved);
  assert.equal(resolved.matchQuality, "normalized");
  assert.equal(
    edited.slice(resolved.start, resolved.end),
    "x_t  =  (1 - t) x_0 + t x_1"
  );
});

test("resolveQuoteOffsets returns null when quoted text was deleted", () => {
  const resolved = resolveQuoteOffsets("まったく別の文章になりました。", {
    quote: "存在しないフレーズ",
    prefix: "",
    suffix: "",
    start_offset: 0,
    end_offset: 9,
  });
  assert.equal(resolved, null);
});

test("formatStudyNotesMarkdown groups annotations by heading and renders status", () => {
  const md = formatStudyNotesMarkdown({
    title: "Matcha-TTS 調査ノート",
    relativePath: "research/TTS/Matcha-TTS.md",
    readingStatus: "review",
    annotations: [
      {
        id: "a2",
        note_id: "n1",
        note_title: "Matcha-TTS 調査ノート",
        relative_path: "research/TTS/Matcha-TTS.md",
        root_name: "Research",
        kind: "insight",
        quote: "RTF=0.048",
        prefix: "",
        suffix: "",
        start_offset: 80,
        end_offset: 89,
        heading: "推論速度",
        start_line: 30,
        comment: "CPUでも十分実用的",
        resolved: true,
        created_at: 200,
        updated_at: 200,
      },
      {
        id: "a1",
        note_id: "n1",
        note_title: "Matcha-TTS 調査ノート",
        relative_path: "research/TTS/Matcha-TTS.md",
        root_name: "Research",
        kind: "question",
        quote: "OT-CFM Decoder",
        prefix: "",
        suffix: "",
        start_offset: 12,
        end_offset: 26,
        heading: "定式化",
        start_line: 10,
        comment: "Midpoint法との差を確認する",
        resolved: false,
        created_at: 100,
        updated_at: 100,
      },
    ],
  });

  assert.ok(md.includes("# Matcha-TTS 調査ノート — 精読メモ"));
  assert.ok(md.includes("- 理解ステータス: 要再確認"));
  assert.ok(md.includes("疑問: 1 / 気づき: 1"));
  assert.ok(md.indexOf("## 定式化") < md.indexOf("## 推論速度"));
  assert.ok(md.includes("- [ ] **[疑問]** (L10)"));
  assert.ok(md.includes("  > OT-CFM Decoder"));
  assert.ok(md.includes("  - メモ: Midpoint法との差を確認する"));
  assert.ok(md.includes("- [x] **[気づき]** (L30)"));
});
