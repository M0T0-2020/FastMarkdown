import React from "react";
import { emit, listen } from "@tauri-apps/api/event";
import ReactDOM from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { collectChildDrafts } from "../src/windowClose";
import { App } from "../src/App";
import { api } from "../src/api";
import { useAppStore } from "../src/store";
import "../src/styles.css";
import type {
  CategoryInfo,
  NoteAnnotation,
  NoteDetail,
  NoteReadingState,
  NoteSummary,
  ReadingStatus,
  RootFolder,
  SearchHit,
  SearchResponse,
} from "../src/types";

let openedExternal = "";
let copiedMarkdown = "";
const openMainWindowCalls: Array<{ rootId: string | null; chooseFolder: boolean }> = [];
const setWindowRootCalls: Array<{ rootId: string | null; title: string | null }> = [];
let listNotesCallCount = 0;
let mockMainWindowCount = 1;
Object.defineProperty(navigator, "clipboard", {configurable:true, value:{writeText:async (text:string) => {copiedMarkdown = text;}}});
const uiStateStore = new Map<string, string>();
let mockAnnotations: NoteAnnotation[] = [];
const mockReadingStates = new Map<string, NoteReadingState>();
let mockAnnotationSeq = 0;

const mockRoots: RootFolder[] = [
  {
    id: "root-research",
    display_name: "Sample Research Notes",
    canonical_path: "/workspace/sample-notes",
    enabled: true,
    read_only: false,
    mcp_exposed: true,
    exclude_globs: [],
    created_at: 1762730000,
    last_synced_at: 1762736400,
    note_count: 3,
  },
  {
    id: "root-docs",
    display_name: "Architecture Docs",
    canonical_path: "/workspace/arch-docs",
    enabled: true,
    read_only: false,
    mcp_exposed: false,
    exclude_globs: [],
    created_at: 1762730000,
    last_synced_at: 1762736400,
    note_count: 1,
  },
];

const noteFlowContent = `---
title: Flow Matchingによる低遅延ボコーダ実験メモ
tags: [音声AI, FlowMatching, ボコーダ]
---

# 1. アーキテクチャ概要

本実験では、Flow Matching を用いた CPU 推論向けボコーダを検証する。

[公開リソース](https://example.com/research)

[DeepSeek詳細](./deepseek.md#DeepSeek-V4.1-Flash%20CEDアーキテクチャ)

![構造図](./assets/diagram.svg)

\`\`\`mermaid
flowchart LR
  Mel["Mel Spectrogram"] --> Conv["ConvNeXt Backbone"]
  Conv --> CFM["Conditional Flow Matching (4 steps)"]
  CFM --> ISTFT["iSTFT"]
\`\`\`

# 2. PyTorch 実装スニペット

\`\`\`python
import torch

def cfm_loss(model, x0: torch.Tensor, x1: torch.Tensor, sigma_min: float = 1e-4) -> torch.Tensor:
    t = torch.rand(x0.size(0), 1, 1, device=x0.device)
    x_t = (1 - (1 - sigma_min) * t) * x0 + t * x1
    u_t = x1 - (1 - sigma_min) * x0
    loss = ((model(x_t, t.squeeze(-1)) - u_t) ** 2).mean()
    return loss
\`\`\`

\`\`\`mermaid
flowchart LR
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
  broken[
\`\`\`
`;

const noteDeepSeekContent = `# DeepSeek-V4.1-Flash CEDアーキテクチャ

DeepSeek の CED は、エンコーダ側にも厳格な因果マスクを適用する。
長大コンテキストを実用的なメモリで保持するため、Flow 推論キャッシュを併用する。
`;

const noteDraftContent = `# 設計ドラフト ロードマップ

階層ツリーとメタデータの検証用ノート。
`;

const noteRoadmapContent = `# 2026 Q2 ロードマップ

次期リリースでは検索UIとコードブロック視認性を改善する。
`;

const mockNotes: NoteSummary[] = [
  {
    id: "note-flow",
    root_id: "root-research",
    root_name: "Sample Research Notes",
    relative_path: "06-audio-speech-music-ai/flow-matching-vocoder-notes.md",
    absolute_path: "/workspace/sample-notes/06-audio-speech-music-ai/flow-matching-vocoder-notes.md",
    title: "Flow Matchingによる低遅延ボコーダ実験メモ",
    mtime: 1762736400,
    size: noteFlowContent.length,
    content_hash: "hash-flow",
    read_only: false,
    categories: [
      { id: "cat-1", name: "音声AI", kind: "frontmatter" },
      { id: "cat-2", name: "FlowMatching", kind: "frontmatter" },
      { id: "cat-3", name: "ボコーダ", kind: "frontmatter" },
      { id: "cat-7", name: "実験ログ", kind: "virtual" },
    ],
    warnings: [],
  },
  {
    id: "note-deepseek",
    root_id: "root-research",
    root_name: "Sample Research Notes",
    relative_path: "01-foundation-models/deepseek-ced-architecture.md",
    absolute_path: "/workspace/sample-notes/01-foundation-models/deepseek-ced-architecture.md",
    title: "DeepSeek-V4.1-Flash CEDアーキテクチャ",
    mtime: 1762736000,
    size: noteDeepSeekContent.length,
    content_hash: "hash-deepseek",
    read_only: false,
    categories: [
      { id: "cat-4", name: "LLM", kind: "frontmatter" },
      { id: "cat-5", name: "DeepSeek", kind: "frontmatter" },
      { id: "cat-8", name: "論文要約", kind: "virtual" },
    ],
    warnings: [],
  },
  {
    id: "note-draft",
    root_id: "root-research",
    root_name: "Sample Research Notes",
    relative_path: "docs/architecture/roadmap-draft.md",
    absolute_path: "/workspace/sample-notes/docs/architecture/roadmap-draft.md",
    title: "設計ドラフト ロードマップ",
    mtime: 1762735000,
    size: noteDraftContent.length,
    content_hash: "hash-draft",
    read_only: false,
    categories: [
      { id: "cat-6", name: "設計", kind: "frontmatter" },
    ],
    warnings: [],
  },
  {
    id: "note-roadmap",
    root_id: "root-docs",
    root_name: "Architecture Docs",
    relative_path: "roadmap/2026-q2.md",
    absolute_path: "/workspace/arch-docs/roadmap/2026-q2.md",
    title: "2026 Q2 ロードマップ",
    mtime: 1762735500,
    size: noteRoadmapContent.length,
    content_hash: "hash-roadmap",
    read_only: false,
    categories: [
      { id: "cat-6", name: "設計", kind: "frontmatter" },
    ],
    warnings: [],
  },
];

const noteDetails: Record<string, NoteDetail> = {
  "note-flow": {
    note: mockNotes[0],
    content: noteFlowContent,
    frontmatter: {
      title: "Flow Matchingによる低遅延ボコーダ実験メモ",
      tags: ["音声AI", "FlowMatching", "ボコーダ"],
    },
    sections: [
      { id: "sec-1", section_index: 0, heading: "1. アーキテクチャ概要", heading_level: 1, start_line: 6, end_line: 16 },
      { id: "sec-2", section_index: 1, heading: "2. PyTorch 実装スニペット", heading_level: 1, start_line: 17, end_line: 28 },
    ],
    read_only: false,
  },
  "note-deepseek": {
    note: mockNotes[1],
    content: noteDeepSeekContent,
    frontmatter: {},
    sections: [
      { id: "sec-ds-1", section_index: 0, heading: "DeepSeek-V4.1-Flash CEDアーキテクチャ", heading_level: 1, start_line: 1, end_line: 5 },
    ],
    read_only: false,
  },
  "note-draft": {
    note: mockNotes[2],
    content: noteDraftContent,
    frontmatter: {},
    sections: [
      { id: "sec-dr-1", section_index: 0, heading: "設計ドラフト ロードマップ", heading_level: 1, start_line: 1, end_line: 3 },
    ],
    read_only: false,
  },
  "note-roadmap": {
    note: mockNotes[3],
    content: noteRoadmapContent,
    frontmatter: {},
    sections: [
      { id: "sec-rm-1", section_index: 0, heading: "2026 Q2 ロードマップ", heading_level: 1, start_line: 1, end_line: 5 },
    ],
    read_only: false,
  },
};

const mockCategories: CategoryInfo[] = [
  { id: "cat-1", name: "音声AI", kind: "frontmatter", note_count: 1 },
  { id: "cat-2", name: "FlowMatching", kind: "frontmatter", note_count: 1 },
  { id: "cat-3", name: "ボコーダ", kind: "frontmatter", note_count: 1 },
  { id: "cat-4", name: "LLM", kind: "frontmatter", note_count: 1 },
  { id: "cat-5", name: "DeepSeek", kind: "frontmatter", note_count: 1 },
  { id: "cat-6", name: "設計", kind: "frontmatter", note_count: 1 },
  { id: "cat-7", name: "実験ログ", kind: "virtual", note_count: 1 },
  { id: "cat-8", name: "論文要約", kind: "virtual", note_count: 1 },
];

mockWindows(new URLSearchParams(location.search).get("workspaceWindow") || "main");
mockIPC((cmd, args: any) => {
  if (cmd.startsWith("plugin:event|")) {
    return 1;
  }
  switch (cmd) {
    case "open_external_url": openedExternal = args.url; return null;
    case "open_main_window": {
      openMainWindowCalls.push({
        rootId: args?.rootId ?? null,
        chooseFolder: Boolean(args?.chooseFolder),
      });
      return `main-${openMainWindowCalls.length + 1}`;
    }
    case "set_window_root": {
      setWindowRootCalls.push({
        rootId: args?.rootId ?? null,
        title: args?.title ?? null,
      });
      return null;
    }
    case "count_main_windows":
      return mockMainWindowCount;
    case "toggle_bookmark": {
      const raw = uiStateStore.get("bookmarks_v1");
      const list: string[] = raw ? JSON.parse(raw) : [];
      const nid = String(args?.noteId ?? "");
      if (args?.onlyIfUninitialized && raw !== undefined) return list;
      const idx = list.indexOf(nid);
      if (idx >= 0) list.splice(idx, 1);
      else list.push(nid);
      uiStateStore.set("bookmarks_v1", JSON.stringify(list));
      return list;
    }
    case "list_metadata": {
      const allMeta = [
        {id: "note-flow", fields: {publish_date: "2026-11-07", maturity_score: 1.4, category: "audio"}},
        {id: "note-deepseek", fields: {publish_date: "2026-11-08", maturity_score: 10, category: "reasoning_looped_transformers"}},
        {id: "note-draft", fields: {maturity_score: 2}},
        {id: "note-roadmap", fields: {maturity_score: 5, publish_date: "2026-11-01"}},
      ];
      if (!args?.rootId) return allMeta;
      const allowed = new Set(mockNotes.filter((n) => n.root_id === args.rootId).map((n) => n.id));
      return allMeta.filter((m) => allowed.has(m.id));
    }
    case "list_note_windows": return [{label: "note-test", title: "別のドキュメント"}];
    case "get_window_transfer":
      return null;
    case "complete_window_transfer":
      return null;
    case "list_roots":
      return mockRoots;
    case "list_notes": {
      listNotesCallCount++;
      const filter = args?.filter ?? {};
      return mockNotes.filter((n) => {
        if (filter.root_id && n.root_id !== filter.root_id) return false;
        if (filter.category) {
          const allTags = n.categories.map((c) => c.name);
          if (!allTags.includes(filter.category)) return false;
        }
        return true;
      });
    }
    case "list_categories": {
      const rootId = args?.rootId;
      if (!rootId) return mockCategories;
      const rootNotes = mockNotes.filter((n) => n.root_id === rootId);
      const map = new Map<string, CategoryInfo>();
      for (const note of rootNotes) {
        for (const cat of note.categories) {
          const existing = map.get(cat.id);
          if (existing) existing.note_count++;
          else map.set(cat.id, { ...cat, note_count: 1 });
        }
      }
      return Array.from(map.values());
    }
    case "get_system_info":
      return {
        db_path: "/tmp/fastmarkdown.sqlite3",
        cli_binary: "mdnotes",
        mcp_config_snippet: {},
      };
    case "get_ui_state":
      return uiStateStore.get(args?.key) ?? null;
    case "set_ui_state":
      uiStateStore.set(args?.key, String(args?.value ?? ""));
      return null;
    case "list_annotations": {
      const f = args?.filter ?? {};
      return mockAnnotations.filter((item) => {
        if (f.note_id && item.note_id !== f.note_id) return false;
        if (f.root_id) {
          const note = mockNotes.find((n) => n.id === item.note_id);
          if (!note || note.root_id !== f.root_id) return false;
        }
        if (f.kind && item.kind !== f.kind) return false;
        if (f.unresolved_only && item.resolved) return false;
        return true;
      });
    }
    case "create_annotation": {
      const input = args?.input ?? {};
      const note = mockNotes.find((n) => n.id === input.note_id) ?? mockNotes[0];
      const now = Date.now() + mockAnnotationSeq;
      const created: NoteAnnotation = {
        id: `ann-${++mockAnnotationSeq}`,
        note_id: input.note_id,
        note_title: note.title,
        relative_path: note.relative_path,
        root_name: note.root_name,
        kind: input.kind,
        quote: input.quote,
        prefix: input.prefix ?? "",
        suffix: input.suffix ?? "",
        start_offset: input.start_offset ?? 0,
        end_offset: input.end_offset ?? 0,
        heading: input.heading ?? "",
        start_line: input.start_line ?? 1,
        comment: input.comment ?? "",
        resolved: false,
        created_at: now,
        updated_at: now,
      };
      mockAnnotations = [...mockAnnotations, created];
      return created;
    }
    case "update_annotation": {
      const input = args?.input ?? {};
      let updated: NoteAnnotation | null = null;
      mockAnnotations = mockAnnotations.map((item) => {
        if (item.id !== input.id) return item;
        updated = {
          ...item,
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(input.comment !== undefined ? { comment: input.comment } : {}),
          ...(input.resolved !== undefined ? { resolved: input.resolved } : {}),
          updated_at: Date.now(),
        };
        return updated;
      });
      return updated;
    }
    case "delete_annotation":
      mockAnnotations = mockAnnotations.filter((item) => item.id !== args?.annotationId);
      return null;
    case "list_reading_states": {
      const rootId = args?.rootId;
      const items = Array.from(mockReadingStates.values());
      if (!rootId) return items;
      const allowed = new Set(mockNotes.filter((n) => n.root_id === rootId).map((n) => n.id));
      return items.filter((item) => allowed.has(item.note_id));
    }
    case "set_reading_state": {
      const state: NoteReadingState = {
        note_id: args?.noteId,
        status: args?.status as ReadingStatus,
        updated_at: Date.now(),
      };
      mockReadingStates.set(state.note_id, state);
      return state;
    }
    case "read_note":
      return noteDetails[args?.noteId] ?? noteDetails["note-flow"];
    case "resolve_relative_asset":
      if (args?.assetRelPath === "./assets/diagram.svg") {
        return (
          "data:image/svg+xml;base64," +
          btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200"><rect width="400" height="200" fill="#4a5ca8"/></svg>')
        );
      }
      throw { code: "NOT_FOUND", message: `Asset not found: ${args?.assetRelPath}` };
    case "resolve_relative_note":
      if (
        args?.noteRelPath === "./deepseek.md" ||
        args?.noteRelPath === "./%E3%83%8E%E3%83%BC%E3%83%88.md"
      ) {
        return "note-deepseek";
      }
      throw { code: "NOT_FOUND", message: `リンク先のノートが見つかりません: ${args?.noteRelPath}` };
    case "get_related_notes": {
      const target = mockNotes.find((n) => n.id === args?.noteId);
      return mockNotes.filter(
        (n) => n.id !== args?.noteId && (!args?.sameRootOnly || !target || n.root_id === target.root_id)
      );
    }
    case "search_notes": {
      const q = args?.query ?? {};
      const text = String(q.query ?? "").trim();
      const rootIds: string[] | undefined = q.root_ids;
      const results: SearchHit[] = [];

      for (const note of mockNotes) {
        if (rootIds && rootIds.length > 0 && !rootIds.includes(note.root_id)) continue;
        if (q.category) {
          const allTags = note.categories.map((c) => c.name);
          if (!allTags.includes(q.category)) continue;
        }
        const detail = noteDetails[note.id];
        const lines = detail.content.split("\n");
        if (!text) {
          const firstNonEmpty = lines.find((l) => l.trim().length > 0 && !l.startsWith("---")) ?? note.title;
          results.push({
            id: `hit-${note.id}-1`,
            section_id: `sec-${note.id}-1`,
            note_id: note.id,
            root_id: note.root_id,
            path: note.relative_path,
            relative_path: note.relative_path,
            absolute_path: note.absolute_path,
            title: note.title,
            category: note.categories[0]?.name ?? "",
            categories: note.categories.map((c) => c.name),
            heading: note.title,
            heading_level: 1,
            line: 1,
            line_range: [1, lines.length],
            snippet: firstNonEmpty.trim(),
            score: 1.0,
            mtime: note.mtime,
          });
          continue;
        }
        lines.forEach((line, idx) => {
          if (line.toLowerCase().includes(text.toLowerCase())) {
            results.push({
              id: `hit-${note.id}-${idx + 1}`,
              section_id: `sec-${note.id}-${idx + 1}`,
              note_id: note.id,
              root_id: note.root_id,
              path: note.relative_path,
              relative_path: note.relative_path,
              absolute_path: note.absolute_path,
              title: note.title,
              category: note.categories[0]?.name ?? "",
              categories: note.categories.map((c) => c.name),
              heading: note.title,
              heading_level: 1,
              line: idx + 1,
              line_range: [idx + 1, idx + 1],
              snippet: line.trim(),
              score: 2.0,
              mtime: note.mtime,
            });
          }
        });
      }
      const response: SearchResponse = {
        results,
        total_matches: results.length,
        elapsed_ms: 2,
        strategy: text ? "fts5_trigram" : "recent_scan",
      };
      return response;
    }
    default:
      return null;
  }
}, {shouldMockEvents: true});
// Tauri's built-in event mock handles emit but not emit_to. Forward targeted
// events through the same mock event bus for the single-page window harness.
const internals = (window as any).__TAURI_INTERNALS__;
const mockInvoke = internals.invoke;
internals.invoke = (command: string, args: unknown, options: unknown) =>
  mockInvoke(command === "plugin:event|emit_to" ? "plugin:event|emit" : command, args, options);


const rootEl = document.getElementById("root")!;
const resultEl = document.getElementById("e2e-result")!;
function mountApp() {
  const root = ReactDOM.createRoot(rootEl);
  root.render(<React.StrictMode><App /></React.StrictMode>);
  return root;
}

let appRoot = mountApp();

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function setNativeInputValue(
  input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string
): void {
  const proto =
    input instanceof HTMLSelectElement
      ? window.HTMLSelectElement.prototype
      : input instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function waitFor<T>(fn: () => T | null | undefined | false, label: string, timeoutMs = 12000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const val = fn();
    if (val) return val;
    await frame();
  }
  throw new Error(`Timeout waiting for: ${label}`);
}

async function runE2E() {
  const logs: string[] = [];
  const step = (msg: string) => {
    logs.push(`PASS: ${msg}`);
    resultEl.textContent = logs.join("\n");
  };

  if (new URLSearchParams(location.search).has("noteWindow")) {
    await waitFor(() => document.querySelector("[data-note-tab]"), "child document");
    assert(!document.querySelector("nav.rail"), "child must not show workspace navigation");
    assert(!document.querySelector("#searchInput"), "child must not show search");
    assert(!document.querySelector("#splitter"), "child must not reserve sidebar width");
    step("Detached window contains document tabs without folder/search/sidebar");
  
  document.querySelector<HTMLButtonElement>('.rail [aria-controls="sidebar"]')!.click();
  await frame();
  assert(getComputedStyle(document.querySelector("#sidebar")!).display === "none", "sidebar must fully collapse");
  assert(getComputedStyle(document.querySelector("#splitter")!).display === "none", "collapsed sidebar must not leave a splitter");
  document.querySelector<HTMLButtonElement>('.rail [data-panel="search"]')!.click();
  await frame();
  assert(getComputedStyle(document.querySelector("#sidebar")!).display !== "none", "rail must reopen sidebar");
  assert(!document.querySelector("#searchPanel")!.classList.contains("hidden"), "selected panel must be visible");
  step("Sidebar collapse and rail reopen verified");
  const stopCloseProbe = await listen<{requestId: string; requesterLabel?: string}>("close-draft-request", async ({payload}) => {
    assert(payload.requesterLabel === "main-2", "collectChildDrafts must forward requesterLabel");
    await emit("close-draft-response", {requestId: "stale", label: "note-test", dirty: 99});
    await emit("close-draft-response", {requestId: payload.requestId, label: "note-test", dirty: 2});
  });
  try {
    const checked = await collectChildDrafts("main-2");
    assert(checked.dirty === 2 && checked.labels.join() === "note-test", "parent must collect child drafts and ignore stale responses");
  } finally { stopCloseProbe(); }
  step("Parent close collects child drafts before closing");
  const tabMenu = document.querySelector<HTMLDetailsElement>(".tabs-menu")!;
  tabMenu.querySelector("summary")!.click(); await frame();
  assert(tabMenu.open, "tab actions must open");
  const closeAll = tabMenu.querySelector<HTMLButtonElement>("button")!;
  assert(closeAll.textContent === "すべてを閉じる", "only close-all action is offered");
  closeAll.click();
  await waitFor(() => document.querySelectorAll("#tabs .tab").length === 0, "close all tabs");
  assert(!tabMenu.open, "menu closes after action");
  assert(closeAll.disabled, "close-all must be disabled with no tabs");
  step("Top-right menu closes all tabs and disables empty action");
  logs.push("ALL E2E TESTS PASSED"); resultEl.textContent = logs.join("\n"); return;
  }
  if (new URLSearchParams(location.search).has("chooseFolder")) {
    await waitFor(
      () => document.querySelectorAll(".welcome-root-card").length === 2,
      "new window folder chooser cards"
    );
    assert(listNotesCallCount === 0, "New chooser window must not load notes until a folder is selected");
    assert(
      !document.body.textContent?.includes("すべてのフォルダ"),
      "'すべてのフォルダ' must be completely removed"
    );
    const docsCard = Array.from(document.querySelectorAll<HTMLButtonElement>(".welcome-root-card"))
      .find((el) => el.textContent?.includes("Architecture Docs"))!;
    docsCard.click();
    await waitFor(
      () => document.querySelector('#path')?.textContent?.includes("Architecture Docs / roadmap/2026-q2.md"),
      "selected root loads in new chooser window"
    );
    assert(listNotesCallCount === 1, "Selecting a folder loads only that folder's notes");
    assert(
      document.querySelectorAll("#filesPanel .tree-folder-row").length === 1 &&
        document.querySelector('#filesPanel [data-folder-path="roadmap"]') !== null,
      "New window explorer displays only the selected folder hierarchy"
    );
    step("New blank main window folder chooser verified");

    const state = useAppStore.getState;
    const listNotes = api.listNotes;
    const roadmap = mockNotes.find(n => n.id === "note-roadmap")!;
    const size = 20_001;
    try {
      const offsets: number[] = [];
      api.listNotes = async filter => {
        const offset = filter?.offset ?? 0;
        offsets.push(offset);
        return Array.from({ length: Math.min(filter?.limit ?? size, size - offset) }, (_, i) => {
          const n = offset + i;
          return n === 0 ? roadmap : { ...roadmap, id: `large-${n}`, relative_path: `file-${n}.md` };
        });
      };
      await state().refreshAll();
      await frame();
      assert(offsets.length > 1 && state().notes.length === size && state().notes.at(-1)?.id === "large-20000", "All pages beyond the former 20k cutoff must load");
      const rendered = document.querySelectorAll('#fileList [role="treeitem"]');
      assert(rendered.length > 0 && rendered.length < 100, "Large tree must render a bounded number of rows");
      const first = document.querySelector<HTMLElement>('#fileList [tabindex="0"]')!;
      first.focus();
      first.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
      await waitFor(() => (document.activeElement as HTMLElement)?.dataset.noteId === "large-20000", "End focuses last virtual row");
      const beforeSort = offsets.length;
      await state().setSortBy("title");
      await state().setSelectedCategory("missing");
      await state().setSelectedCategory(null);
      assert(offsets.length === beforeSort, "Explorer sorting and filtering must reuse loaded notes");

      let release!: (notes: NoteSummary[]) => void;
      api.listNotes = filter => filter?.root_id === "root-docs"
        ? new Promise(resolve => { release = resolve; }) : listNotes(filter);
      const oldRefresh = state().refreshAll();
      await state().setSelectedRootId("root-research");
      release([roadmap]);
      await oldRefresh;
      assert(state().notes.every(n => n.root_id === "root-research"), "Late refresh must not replace current workspace");
    } finally {
      api.listNotes = listNotes;
    }
    const draftTab = state().activeTabId!;
    const saveNote = api.saveNote;
    const active = state().tabs.find(t => t.id === draftTab)!;
    const detail = state().noteDetails[active.noteId];
    try {
      let finish!: () => void;
      api.saveNote = () => new Promise(resolve => {
        finish = () => resolve({note: detail.note, content_hash: detail.note.content_hash, mtime: detail.note.mtime});
      });
      state().updateTabDraft(draftTab, "保存する本文");
      const saving = state().saveTab(draftTab);
      state().updateTabDraft(draftTab, "下書きの本文");
      finish();
      assert(await saving && state().tabs.find(t => t.id === draftTab)?.isDirty, "Typing during save must stay dirty");
    } finally {
      api.saveNote = saveNote;
    }
    const removedIndex = mockRoots.findIndex(r => r.id === "root-research");
    mockRoots.splice(removedIndex, 1);
    await state().handleRootsChanged({action: "removed", root_id: "root-research"});
    assert(state().selectedRootId === null && state().tabs.some(t => t.id === draftTab && t.isDirty && t.draftContent === "下書きの本文"),
      "Another window removing the root must preserve dirty drafts for copying");
    step("20,001-note pagination, virtual keyboard focus, cached filtering, stale replies and draft recovery verified");

    logs.push("ALL E2E TESTS PASSED");
    resultEl.textContent = logs.join("\n");
    return;
  }

  // 1. Wait for initial load & active tab
  await waitFor(
    () => document.querySelectorAll("#results .match-group").length >= 3,
    "initial file-grouped search results"
  );
  step("Initial workspace UI & file-grouped search results rendered");
  assert(
    !document.body.textContent?.includes("すべてのフォルダ"),
    "'すべてのフォルダ' option must not exist anywhere in the workspace UI"
  );
  assert(
    document.querySelector("#searchScopeLabel")?.textContent?.includes("Sample Research Notes"),
    "Search scope indicator must display selected root folder"
  );
  const firstFile = await waitFor(
    () => document.querySelector<HTMLElement>('#filesPanel .tree-file-row[data-note-id="note-flow"]'),
    "auto-revealed active tree file row"
  );
  assert(firstFile.getBoundingClientRect().height === 28, "tree file rows must have a fixed compact 28px height");
  assert(getComputedStyle(firstFile.querySelector(".tree-label")!).whiteSpace === "nowrap", "tree labels must not wrap");
  assert(
    firstFile.querySelector(".tree-label")!.textContent === "flow-matching-vocoder-notes.md",
    "Tree file rows must display filename by default"
  );
  window.dispatchEvent(new KeyboardEvent("keydown", {key:"c", metaKey:true, bubbles:true, cancelable:true}));
  await frame();
  assert(copiedMarkdown === noteFlowContent, "Cmd+C copies Markdown source including frontmatter");
  copiedMarkdown = "";
  const editable = document.querySelector<HTMLInputElement>("#searchInput")!;
  editable.dispatchEvent(new KeyboardEvent("keydown", {key:"c", ctrlKey:true, bubbles:true, cancelable:true}));
  await frame();
  assert(copiedMarkdown === "", "copy in input must retain native behavior");
  const paragraph = document.querySelector(".markdown-article p")!;
  const range = document.createRange(); range.selectNodeContents(paragraph);
  window.getSelection()!.addRange(range);
  window.dispatchEvent(new KeyboardEvent("keydown", {key:"c", ctrlKey:true, bubbles:true, cancelable:true}));
  await frame();
  assert(copiedMarkdown === "", "selected text must retain native copy");
  window.getSelection()!.removeAllRanges();
  const external = document.querySelector<HTMLAnchorElement>('.markdown-article a[href="https://example.com/research"]')!;
  const click = new MouseEvent("click", {bubbles:true, cancelable:true});
  external.dispatchEvent(click); await frame();
  assert(click.defaultPrevented && openedExternal === "https://example.com/research", "external links must use OS opener without navigating webview");
  step("Compact tree files, Markdown copy and external browser handoff verified");


  const openFileMenu = async (target: HTMLElement) => {
    const event = new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2,
      clientX: window.innerWidth - 1, clientY: window.innerHeight - 1,
    });
    target.dispatchEvent(event);
    assert(event.defaultPrevented, "File context menu must suppress the webview menu");
    const menu = await waitFor(() => document.querySelector<HTMLElement>(".file-context-menu"), "file context menu");
    const bounds = menu.getBoundingClientRect();
    assert(bounds.right <= window.innerWidth && bounds.bottom <= window.innerHeight, "Menu must fit within the window");
    return menu;
  };
  const menuItem = (menu: Element, label: string) => Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find(item => item.textContent === label)!;
  const activeFileTab = document.querySelector<HTMLElement>('#tabs [aria-selected="true"]')!;
  const activeFile = mockNotes.find(note => activeFileTab.textContent!.includes(note.relative_path.split("/").pop()!))!;
  const tabMenuContents = await openFileMenu(activeFileTab);
  assert(menuItem(tabMenuContents, "タブを閉じる"), "Tab menu must offer tab actions");
  menuItem(tabMenuContents, "絶対パスをコピー").click();
  await frame();
  assert(copiedMarkdown === activeFile.absolute_path, "Tab menu must copy the active file's absolute path");

  const listFile = mockNotes.find(note => firstFile.dataset.noteId === note.id)!;
  const listMenu = await openFileMenu(firstFile);
  menuItem(listMenu, "相対パスをコピー").click();
  await frame();
  assert(copiedMarkdown === listFile.relative_path, "Tree file menu must copy the target's root-relative path");

  document.querySelector<HTMLButtonElement>('.rail [data-panel="search"]')!.click();
  await frame();
  const searchFile = document.querySelector<HTMLElement>('#results summary[title*="flow-matching-vocoder-notes.md"]')!;
  searchFile.focus();
  searchFile.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  const searchMenu = await waitFor(() => document.querySelector<HTMLElement>(".file-context-menu"), "keyboard file context menu");
  const focusedItem = document.activeElement!;
  focusedItem.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  assert(document.activeElement === menuItem(searchMenu, "絶対パスをコピー"), "ArrowDown must focus the next menu item");
  menuItem(searchMenu, "絶対パスをコピー").click();
  await frame();
  assert(copiedMarkdown === mockNotes[0].absolute_path, "Search group menu must copy its file's path");
  assert(!document.querySelector(".file-context-menu") && document.activeElement === searchFile, "Menu must dismiss and restore focus");
  step("Tab, file list and search menus copy paths and support keyboard navigation");

  // 2. Verify high-contrast Shiki code block & Mermaid SVG rendering in MarkdownViewer
  const shikiPre = await waitFor(
    () => document.querySelector<HTMLElement>(".document-stage pre.shiki"),
    "Shiki syntax-highlighted code block"
  );
  const shikiSpanColors = Array.from(shikiPre.querySelectorAll<HTMLElement>("span[style*='color']"))
    .map((el) => el.style.color)
    .filter(Boolean);
  assert(shikiSpanColors.length >= 5, `Expected Shiki token colors, found ${shikiSpanColors.length}`);
  const codeBlockBg = getComputedStyle(shikiPre.closest(".code-block-wrapper")!).backgroundColor;
  assert(
    codeBlockBg === "rgb(15, 20, 28)" || codeBlockBg === "rgb(13, 17, 23)",
    `Unexpected code block background: ${codeBlockBg}`
  );
  step(`High-contrast Shiki code block rendered (${shikiSpanColors.length} colored spans, bg ${codeBlockBg})`);

  const mermaidSvg = await waitFor(
    () => document.querySelector<SVGElement>(".document-stage .mermaid-svg-container svg"),
    "Mermaid diagram SVG"
  );
  assert(mermaidSvg !== null, "Mermaid diagram failed to render");
  step("Mermaid diagram SVG rendered inside workspace preview");

  const mermaidError = await waitFor(
    () => document.querySelector<HTMLElement>(".document-stage .mermaid-error-box"),
    "inline Mermaid error"
  );
  assert(!document.querySelector("body > [id^='dmermaid'], body > .mermaid-render-host"),
    "Mermaid must clean up temporary render nodes after an error");
  const tabBounds = document.querySelector("#tabs")!.getBoundingClientRect();
  assert(tabBounds.height > 0 && tabBounds.top >= 0 && tabBounds.bottom <= innerHeight,
    "The tab strip must remain visible after a Mermaid error");
  const errorDetails = mermaidError.querySelector("details")!;
  assert(!errorDetails.open && mermaidError.offsetHeight < 60,
    "Mermaid diagnostics and source must start collapsed");
  errorDetails.open = true;
  assert(errorDetails.querySelector("pre")!.clientHeight <= 160,
    "Expanded diagnostics must be height-limited");
  errorDetails.open = false;
  const sourceToggle = mermaidError.closest(".mermaid-block-wrapper")!.querySelector("button")!;
  sourceToggle.click();
  await frame();
  const errorSource = mermaidError.querySelector("pre code")!.parentElement!;
  assert(errorSource.clientHeight > 0 && errorSource.clientHeight < errorSource.scrollHeight,
    "Malformed source must remain available in a bounded scroll area");
  sourceToggle.click();
  await frame();
  step("Malformed Mermaid stays inside the document and leaves the tab strip visible");

  const flowViewer = mermaidSvg.closest<HTMLElement>(".markdown-viewer-scroll")!;
  const flowTabButton = document.querySelector<HTMLElement>('[data-note-tab="tab-note-flow"]')!;
  flowViewer.scrollTop = 120;
  await wait(80);
  const flowScrollTop = flowViewer.scrollTop;
  assert(flowScrollTop > 0, "Flow preview should be scrollable");

  // 3. Verify Search input & Case-sensitive toggle (Aa)
  const searchInput = document.querySelector<HTMLInputElement>("#searchInput")!;
  setNativeInputValue(searchInput, "Flow");
  await wait(250);
  await waitFor(
    () => document.querySelectorAll("#results .match-line mark").length >= 2,
    "highlighted <mark>Flow</mark> matches"
  );
  const flowFileGroups = document.querySelectorAll("#results .match-group").length;
  assert(flowFileGroups === 2, `Expected 2 files matching 'Flow', got ${flowFileGroups}`);
  step("Search query 'Flow' grouped matches into 2 collapsible files with <mark> highlights");

  const caseToggle = document.querySelector<HTMLButtonElement>("#caseToggle")!;
  setNativeInputValue(searchInput, "FLOW");
  await wait(250);
  caseToggle.click();
  await frame();
  assert(caseToggle.getAttribute("aria-pressed") === "true", "Case toggle should be pressed");
  assert(
    document.querySelectorAll("#results .match-group").length === 0,
    "Uppercase 'FLOW' with Aa enabled should match 0 lines"
  );
  caseToggle.click();
  await frame();
  assert(
    document.querySelectorAll("#results .match-group").length === 2,
    "Uppercase 'FLOW' with Aa disabled should match 2 files"
  );
  step("Case-sensitivity toggle (Aa) filters matches accurately");

  // 4. Verify searchable Tag Pulldown (#openTagPicker, #tagQuery, #tagFilters, #selectedTags)
  const clearSearch = document.querySelector<HTMLButtonElement>("#clearSearch")!;
  clearSearch.click();
  await wait(250);

  const openTagPicker = document.querySelector<HTMLButtonElement>("#openTagPicker")!;
  openTagPicker.click();
  await frame();
  const tagPicker = document.querySelector<HTMLElement>("#tagPicker")!;
  assert(!tagPicker.classList.contains("hidden"), "Tag picker dropdown should be visible after clicking #openTagPicker");

  const tagQuery = document.querySelector<HTMLInputElement>("#tagQuery")!;
  setNativeInputValue(tagQuery, "Deep");
  await frame();
  const visibleTagOptions = document.querySelectorAll<HTMLButtonElement>("#tagFilters .tag-option");
  assert(visibleTagOptions.length === 1, `Expected 1 filtered tag option for 'Deep', got ${visibleTagOptions.length}`);
  visibleTagOptions[0].click();
  await wait(250);

  const selectedChips = document.querySelectorAll<HTMLButtonElement>("#selectedTags .tag-filter.active");
  assert(selectedChips.length === 1, "Expected 1 selected tag chip in #selectedTags");
  assert(
    document.querySelectorAll("#results .match-group").length === 1,
    "Expected 1 file group when filtered by #DeepSeek tag"
  );
  // Remove chip by clicking it
  selectedChips[0].click();
  await wait(250);
  assert(
    document.querySelectorAll("#selectedTags .tag-filter.active").length === 0,
    "Expected selected tag chip to be removed"
  );
  setNativeInputValue(tagQuery, "");
  await frame();
  step("Searchable tag pulldown filters tag candidates, applies chip filter, and removes chip on click");

  // 5. Verify files to include / files to exclude & collapse all
  const includePath = document.querySelector<HTMLInputElement>("#includePath")!;
  const excludePath = document.querySelector<HTMLInputElement>("#excludePath")!;
  setNativeInputValue(includePath, "Sample Research");
  setNativeInputValue(excludePath, "deepseek, architecture");
  await frame();
  assert(
    document.querySelectorAll("#results .match-group").length === 1,
    "Expected 1 file group after includePath='Sample Research' and excludePath='deepseek, architecture'"
  );

  const collapseBtn = document.querySelector<HTMLButtonElement>("#collapseResults")!;
  collapseBtn.click();
  await frame();
  const firstDetails = document.querySelector<HTMLDetailsElement>("#results .match-group")!;
  assert(firstDetails.open === false, "Expected match-group details to collapse");
  collapseBtn.click();
  await frame();
  assert(firstDetails.open === true, "Expected match-group details to expand");

  clearSearch.click();
  await wait(250);
  step("files to include / exclude & collapse-all toggle work as expected");

  // 6. Clicking a match line opens that file in a tab
  const deepseekMatchBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("#results .match-line")).find((btn) =>
    btn.textContent?.includes("DeepSeek")
  );
  assert(deepseekMatchBtn !== undefined, "Expected a match line for DeepSeek");
  deepseekMatchBtn!.click();
  await waitFor(
    () => document.querySelector("#path")?.textContent?.includes("deepseek-ced-architecture.md"),
    "DeepSeek note opened in active tab"
  );
  step("Clicking a search match opens the target note in the tab bar and updates breadcrumbs");

  const deepseekTabButton = document.querySelector<HTMLElement>('[data-note-tab="tab-note-deepseek"]')!;
  const deepseekViewer = document.querySelector<HTMLElement>(".markdown-viewer-scroll:not([hidden])")!;
  assert(flowViewer.hidden && flowViewer.isConnected, "Inactive preview should stay mounted and hidden");
  flowTabButton.click();
  await frame();
  assert(!flowViewer.hidden && deepseekViewer.hidden, "Only the selected preview should be visible");
  assert(flowViewer.querySelector(".mermaid-svg-container svg") === mermaidSvg, "Tab activation must reuse the rendered diagram");
  assert(flowViewer.querySelector("pre.shiki") === shikiPre, "Tab activation must reuse the rendered code");
  assert(flowViewer.scrollTop === flowScrollTop, "Tab activation must restore the preview's scroll position");
  deepseekTabButton.click();
  await frame();
  assert(!deepseekViewer.hidden && flowViewer.hidden, "Switching back must reuse the second preview, too");
  step("Tab switching reuses rendered previews and restores scroll position");

  const findShortcut = (mac: boolean) => window.dispatchEvent(new KeyboardEvent("keydown", {
    key: "f", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true,
  }));
  const findInput = () => document.querySelector<HTMLInputElement>(".document-find input")!;
  const findCount = () => document.querySelector(".document-find output")?.textContent;
  const findKey = (key: string, shiftKey = false) => findInput().dispatchEvent(
    new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })
  );
  flowTabButton.focus();
  flowTabButton.click();
  await frame();
  assert(!findShortcut(true), "Cmd+F must suppress native Find");
  await waitFor(findInput, "document search");
  assert(document.activeElement === findInput(), "Find should focus the query");
  setNativeInputValue(findInput(), "公開リソース");
  await waitFor(() => findCount() === "1 / 1", "preview result");
  assert(CSS.highlights.get("document-find-current")?.size === 1, "Preview results must be highlighted");
  deepseekTabButton.click();
  await waitFor(() => findCount() === "一致なし", "other tab excludes the retained preview");
  setNativeInputValue(findInput(), "deepseek");
  await waitFor(() => findCount() === "1 / 2", "case-insensitive preview results");
  findKey("Enter");
  await waitFor(() => findCount() === "2 / 2", "next result");
  findKey("Enter");
  await waitFor(() => findCount() === "1 / 2", "next result wraps");
  findKey("Enter", true);
  await waitFor(() => findCount() === "2 / 2", "previous result wraps");
  document.querySelector<HTMLButtonElement>('.document-find [aria-pressed]')!.click();
  await waitFor(() => findCount() === "一致なし", "case-sensitive search");
  findKey("Escape");
  await waitFor(() => !findInput(), "find closed with Escape");
  assert(!CSS.highlights.has("document-find-current"), "Closing must clear preview highlights");
  step("Cmd+F searches only the active preview with highlights, navigation and case matching");

  // 7. Bookmark toggle & Bookmarks rail panel
  const bookmarkToggle = document.querySelector<HTMLButtonElement>("#bookmarkToggle")!;
  bookmarkToggle.click();
  await frame();
  assert(bookmarkToggle.getAttribute("aria-pressed") === "true", "Bookmark button should be pressed");

  const bookmarksRailBtn = document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="bookmarks"]')!;
  bookmarksRailBtn.click();
  await frame();
  const bookmarkItems = document.querySelectorAll("#bookmarkList .note-list-row");
  assert(bookmarkItems.length === 2, `Expected 2 bookmarked notes in #bookmarkList, got ${bookmarkItems.length}`);
  bookmarkToggle.click();
  await frame();
  assert(
    document.querySelectorAll("#bookmarkList .note-list-row").length === 1,
    "Expected 1 bookmarked note after unbookmarking current note"
  );
  step("Bookmark toggle & Bookmarks rail panel verified");

  // 8. Files rail panel (VS Code-style Hierarchical Explorer, Label toggle, Reveal, Collapse, Keyboard, Folder Switcher, Multi-window)
  const filesRailBtn = document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="files"]')!;
  filesRailBtn.click();
  await frame();
  assert(!document.querySelector<HTMLElement>("#filesPanel")!.classList.contains("hidden"), "Files panel should be visible");

  // Verify nested hierarchy expansion & indent guides (docs -> architecture -> roadmap-draft.md)
  const docsFolder = document.querySelector<HTMLElement>('#filesPanel [data-folder-path="docs"]')!;
  assert(docsFolder.getAttribute("aria-expanded") === "false", "Non-active top-level folder must start collapsed");
  docsFolder.click();
  await frame();
  const archFolder = await waitFor(
    () => document.querySelector<HTMLElement>('#filesPanel [data-folder-path="docs/architecture"]'),
    "nested docs/architecture subfolder"
  );
  archFolder.click();
  await frame();
  const draftFileRow = await waitFor(
    () => document.querySelector<HTMLElement>('#filesPanel .tree-file-row[data-note-id="note-draft"]'),
    "nested file row roadmap-draft.md"
  );
  assert(draftFileRow.getAttribute("aria-level") === "3", "Nested file must have aria-level=3");
  assert(draftFileRow.querySelectorAll(".tree-indent-guide").length === 2, "Depth-2 file must render 2 indent guides");

  const treeStore = useAppStore.getState();
  const filterTag = mockNotes.find(n => n.id === "note-flow")!.categories[0].name;
  await treeStore.setSelectedCategory(filterTag);
  await frame();
  const filteredFolder = document.querySelector<HTMLElement>('#filesPanel [data-folder-path="06-audio-speech-music-ai"]')!;
  filteredFolder.click();
  await frame();
  assert(filteredFolder.getAttribute("aria-expanded") === "false", "Filtered folders must collapse");
  await treeStore.setSelectedCategory(null);
  await frame();
  assert(document.querySelector('#filesPanel [data-note-id="note-draft"]'), "Clearing a filter must restore expanded branches");

  // Label toggle (filename <-> title)
  const labelToggle = document.querySelector<HTMLButtonElement>("#toggleTreeLabelMode")!;
  labelToggle.click();
  await frame();
  assert(labelToggle.getAttribute("aria-pressed") === "true", "Label mode toggle should switch to title");
  assert(
    document.querySelector('#filesPanel [data-note-id="note-draft"] .tree-label')!.textContent === "設計ドラフト ロードマップ",
    "Tree file row must show note title in title mode"
  );
  labelToggle.click();
  await frame();
  assert(
    document.querySelector('#filesPanel [data-note-id="note-draft"] .tree-label')!.textContent === "roadmap-draft.md",
    "Tree file row must restore filename"
  );

  // Collapse all & Reveal active file
  document.querySelector<HTMLButtonElement>("#collapseAllTreeFolders")!.click();
  await frame();
  assert(
    document.querySelectorAll('#filesPanel .tree-folder-row[aria-expanded="true"]').length === 0 &&
      document.querySelector('#filesPanel [data-note-id="note-draft"]') === null,
    "Collapse All must collapse every folder and keep them collapsed"
  );
  document.querySelector<HTMLButtonElement>("#revealActiveFile")!.click();
  await frame();
  assert(
    document.querySelector('#filesPanel [data-folder-path="01-foundation-models"]')?.getAttribute("aria-expanded") === "true" &&
      document.querySelector('#filesPanel .tree-file-row[data-note-id="note-deepseek"]') !== null,
    "Reveal Active File must expand ancestors of the active note"
  );

  // Keyboard navigation + Folder context menu (expand subtree)
  const docsForKey = document.querySelector<HTMLElement>('#filesPanel [data-folder-path="docs"]')!;
  docsForKey.focus();
  docsForKey.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  await frame();
  assert(docsForKey.getAttribute("aria-expanded") === "true", "ArrowRight must expand collapsed folder");
  docsForKey.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  await frame();
  assert(document.activeElement?.getAttribute("data-folder-path") === "docs/architecture", "ArrowDown must move focus to child folder");
  const archForKey = document.activeElement as HTMLElement;
  archForKey.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  await frame();
  assert(document.activeElement?.getAttribute("data-folder-path") === "docs", "ArrowLeft on collapsed child must move focus to parent folder");

  const folderMenu = await openFileMenu(docsForKey);
  menuItem(folderMenu, "このフォルダ配下を展開").click();
  await frame();
  assert(
    document.querySelector('#filesPanel .tree-file-row[data-note-id="note-draft"]') !== null,
    "Folder context menu expand-subtree must reveal nested files"
  );

  // Cross-window event isolation: unrelated root update causes 0 list_notes IPC calls
  const countBeforeUnrelated = listNotesCallCount;
  await emit("notes-updated", { affected_root_ids: ["root-docs"], changed_paths: [] });
  await wait(80);
  assert(listNotesCallCount === countBeforeUnrelated, "Updates to other roots must not trigger list_notes in this window");

  // Multi-main window launch actions
  const beforeNewWinCalls = openMainWindowCalls.length;
  document.querySelector<HTMLButtonElement>("#openNewWindow")!.click();
  await frame();
  assert(
    openMainWindowCalls.length === beforeNewWinCalls + 1 &&
      openMainWindowCalls[beforeNewWinCalls].rootId === null &&
      openMainWindowCalls[beforeNewWinCalls].chooseFolder === true,
    "Top-bar New Window button must request a blank chooser window"
  );

  const switcherBtn = document.querySelector<HTMLButtonElement>("#folderSwitcherTrigger")!;
  switcherBtn.click();
  await frame();
  const docsNewWinBtn = document.querySelector<HTMLButtonElement>('button[aria-label="「Architecture Docs」を別ウィンドウで開く"]')!;
  docsNewWinBtn.click();
  await frame();
  assert(
    openMainWindowCalls.length === beforeNewWinCalls + 2 &&
      openMainWindowCalls[beforeNewWinCalls + 1].rootId === "root-docs" &&
      openMainWindowCalls[beforeNewWinCalls + 1].chooseFolder === false,
    "Switcher per-folder button must open that folder in a new window"
  );

  // Switch folder in the same window -> strictly scoped tabs/tree/search, then switch back and restore tabs
  switcherBtn.click();
  await frame();
  const docsSwitchItem = Array.from(document.querySelectorAll<HTMLButtonElement>("#folderSwitcherMenu .folder-switcher-item"))
    .find((el) => el.textContent?.includes("Architecture Docs"))!;
  docsSwitchItem.click();
  await waitFor(
    () => document.querySelector("#path")?.textContent?.includes("Architecture Docs / roadmap/2026-q2.md"),
    "switched to Architecture Docs folder"
  );
  assert(
    document.querySelectorAll("#tabs [data-note-tab]").length === 1 &&
      document.querySelector('#tabs [data-note-tab="tab-note-roadmap"]') !== null,
    "Switching folders must swap open tabs to the target folder's tabs"
  );
  document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="search"]')!.click();
  await waitFor(
    () => document.querySelectorAll("#results .match-group").length === 1,
    "search results scoped to Architecture Docs"
  );
  filesRailBtn.click();
  await frame();
  document.querySelector<HTMLButtonElement>("#folderSwitcherTrigger")!.click();
  await frame();
  const researchSwitchItem = Array.from(document.querySelectorAll<HTMLButtonElement>("#folderSwitcherMenu .folder-switcher-item"))
    .find((el) => el.textContent?.includes("Sample Research Notes"))!;
  researchSwitchItem.click();
  await waitFor(
    () =>
      document.querySelectorAll("#tabs [data-note-tab]").length === 2 &&
      document.querySelector('#tabs [data-note-tab="tab-note-flow"]') !== null,
    "switching back restores previous folder's open tabs"
  );
  step("VS Code-style file tree, label toggle, keyboard nav, folder scoping, and multi-main-window controls verified");

  // 9. Settings rail panel (theme toggle, tabWidth, textSize, resetLayout)
  const settingsRailBtn = document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="settings"]')!;
  settingsRailBtn.click();
  await frame();
  const themeSelect = document.querySelector<HTMLSelectElement>("#theme")!;
  setNativeInputValue(themeSelect, "light");
  await frame();
  assert(document.documentElement.classList.contains("light"), "html element should have .light class");
  assert(
    document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") === "light",
    "meta[name=color-scheme] should update to light"
  );

  const tabWidthInput = document.querySelector<HTMLInputElement>("#tabWidth")!;
  setNativeInputValue(tabWidthInput, "240");
  await frame();
  assert(
    document.documentElement.style.getPropertyValue("--tab") === "240px",
    "Expected --tab to be 240px"
  );

  setNativeInputValue(document.querySelector<HTMLInputElement>("#textSize")!, "18");
  const splitter = document.querySelector("#splitter")!;
  splitter.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await frame();
  const style = document.documentElement.style;
  const side = style.getPropertyValue("--side");
  assert(side !== "360px", "Sidebar width should change before remount");
  appRoot.unmount();
  style.removeProperty("--tab");
  style.removeProperty("--side");
  style.removeProperty("--font");
  document.documentElement.classList.remove("light");
  appRoot = mountApp();
  await waitFor(() => document.documentElement.classList.contains("light"), "saved theme");
  assert(style.getPropertyValue("--tab") === "240px", "Tab width should survive remount");
  assert(style.getPropertyValue("--side") === side, "Sidebar width should survive remount");
  assert(style.getPropertyValue("--font") === "18px", "Text size should survive remount");

  const resetLayoutBtn = document.querySelector<HTMLButtonElement>("#resetLayout")!;
  resetLayoutBtn.click();
  await frame();
  assert(
    document.documentElement.style.getPropertyValue("--tab") === "210px",
    "Reset layout should restore --tab to 210px"
  );
  assert(style.getPropertyValue("--side") === "360px", "Reset should restore sidebar width");
  assert(style.getPropertyValue("--font") === "15px", "Reset should restore text size");
  setNativeInputValue(document.querySelector<HTMLSelectElement>("#theme")!, "dark");
  await frame();
  step("Settings panel (theme toggle, tab width slider, layout reset) verified");

  // 10. Quick Open modal (#openQuick)
  const openQuickBtn = document.querySelector<HTMLButtonElement>("#openQuick")!;
  openQuickBtn.click();
  await frame();
  const quickDialog = document.querySelector<HTMLElement>(".quick-open-panel");
  assert(quickDialog !== null, "Quick open dialog should open when clicking #openQuick");
  quickDialog!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await frame();
  assert(document.querySelector(".quick-open-panel") === null, "Quick open dialog should close on Escape");
  step("Quick Open modal (#openQuick) verified");

  // Switch back to search panel & Flow Matching tab for final visual inspection
  document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="search"]')!.click();
  setNativeInputValue(searchInput, "Flow");
  await wait(250);
  const flowTab = Array.from(document.querySelectorAll<HTMLElement>("#tabs .tab")).find((el) =>
    el.textContent?.includes("flow-matching")
  );
  flowTab?.click();
  await wait(250);

  const metadataButton = document.querySelector<HTMLButtonElement>(".rail [data-panel=metadata]")!;
  metadataButton.click();
  await waitFor(() => document.querySelectorAll(".metadata-scroll tbody tr").length === 3, "metadata rows");
  const titleResize = document.querySelector<HTMLElement>('.metadata-resize[aria-label="ノートの列幅"]')!;
  const beforeWidth = Number(titleResize.getAttribute("aria-valuenow"));
  titleResize.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowRight", bubbles:true}));
  await frame();
  assert(Number(titleResize.getAttribute("aria-valuenow")) === beforeWidth + 16, "column width responds to keyboard");
  assert(document.querySelector(".metadata-scroll tbody tr")!.getBoundingClientRect().height <= 34, "rows should be compact");
  const columnOptions = document.querySelector<HTMLDetailsElement>(".metadata-columns")!;
  columnOptions.open = true;
  const categoryOption = Array.from(columnOptions.querySelectorAll("label")).find(label => label.textContent?.trim() === "category")!.querySelector<HTMLInputElement>("input")!;
  categoryOption.click(); await frame();
  assert(!Array.from(document.querySelectorAll(".metadata-scroll thead button")).some(b => b.textContent?.startsWith("category ")), "unselected label must be hidden");
  assert(JSON.parse(localStorage.getItem("fastmarkdown-metadata-layout")!).hidden.includes("category"), "label choice must persist");
  categoryOption.click(); await frame();
  columnOptions.open = false;
  step("Compact rows, adjustable widths and saved column choices verified");
  const rowTitles = () => Array.from(document.querySelectorAll(".metadata-scroll tbody th button")).map(el => el.textContent);
  assert(rowTitles()[0]?.includes("DeepSeek"), "publish_date should default to newest first");
  const dateHeader = Array.from(document.querySelectorAll<HTMLButtonElement>(".metadata-scroll thead button")).find(b => b.textContent?.includes("publish_date"))!;
  dateHeader.click(); await frame();
  assert(rowTitles()[0]?.includes("Flow Matching"), "publish_date ascending should place Flow first");
  assert(rowTitles()[2]?.includes("ロードマップ"), "missing dates must remain last");
  const scoreHeader = Array.from(document.querySelectorAll<HTMLButtonElement>(".metadata-scroll thead button")).find(b => b.textContent?.includes("maturity_score"))!;
  scoreHeader.click(); await frame();
  assert(rowTitles()[1]?.includes("ロードマップ"), "score must sort numerically: 1.4, 2, 10");
  const modifiedHeader = Array.from(document.querySelectorAll<HTMLButtonElement>(".metadata-scroll thead button")).find(b => b.textContent?.includes("更新日時"))!;
  assert(modifiedHeader, "filesystem modified time column is present");
  assert(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/.test(document.querySelector(".metadata-scroll tbody")!.textContent!), "modified timestamps display date and time");
  modifiedHeader.click(); await frame();
  assert(rowTitles()[0]?.includes("ロードマップ"), "modified time ascending is chronological");
  modifiedHeader.click(); await frame();
  assert(rowTitles()[0]?.includes("Flow Matching"), "modified time descending shows newest first");
  step("Filesystem modified timestamps and sorting verified");
  step("Metadata date/numeric sorting and missing values verified");
  assert(!document.querySelector(".tab-actions, .tab-move-menu"), "obsolete tab move UI must be removed");
  metadataButton.click(); await frame();
  const article = document.querySelector<HTMLElement>(".markdown-viewer-scroll:not([hidden]) .markdown-article")!;
  assert(getComputedStyle(article).userSelect === "text", "Markdown must normally be selectable");
  assert(getComputedStyle(document.querySelector(".tab-title")!).userSelect === "none", "tab labels must not be selectable");

  await emit("tab-drop-preview", {title: "Research.md"});
  await frame();
  assert(document.querySelector(".tab-merge-overlay")?.textContent?.includes("ここにタブとして結合"), "receiver must show merge destination");
  assert(getComputedStyle(article).userSelect === "none", "incoming tab drag must disable Markdown selection");
  await emit("tab-drop-preview", null); await frame();
  assert(getComputedStyle(article).userSelect === "text", "cancel must restore Markdown selection");
  step("Rail metadata navigation and drag selection rules verified");
  assert(!document.querySelector(".tab-merge-overlay"), "cancel must clear destination overlay");
  step("Merge destination overlay and cancellation verified");
  if (new URLSearchParams(location.search).has("dropPreview")) setInterval(() => {void emit("tab-drop-preview", {title: "Research.md"});}, 400);

  document.querySelector<HTMLButtonElement>('.rail [aria-controls="sidebar"]')!.click();
  await frame();
  assert(getComputedStyle(document.querySelector("#sidebar")!).display === "none", "sidebar must fully collapse");
  assert(getComputedStyle(document.querySelector("#splitter")!).display === "none", "collapsed sidebar must not leave a splitter");
  document.querySelector<HTMLButtonElement>('.rail [data-panel="search"]')!.click();
  await frame();
  assert(getComputedStyle(document.querySelector("#sidebar")!).display !== "none", "rail must reopen sidebar");
  assert(!document.querySelector("#searchPanel")!.classList.contains("hidden"), "selected panel must be visible");
  step("Sidebar collapse and rail reopen verified");
  const stopCloseProbe = await listen<{requestId: string; requesterLabel?: string}>("close-draft-request", async ({payload}) => {
    assert(payload.requesterLabel === "main-2", "collectChildDrafts must forward requesterLabel");
    await emit("close-draft-response", {requestId: "stale", label: "note-test", dirty: 99});
    await emit("close-draft-response", {requestId: payload.requestId, label: "note-test", dirty: 2});
  });
  try {
    const checked = await collectChildDrafts("main-2");
    assert(checked.dirty === 2 && checked.labels.join() === "note-test", "parent must collect child drafts and ignore stale responses");
  } finally { stopCloseProbe(); }
  step("Parent close collects child drafts before closing");
  const editButton = Array.from(document.querySelectorAll<HTMLButtonElement>(".document-actions .mode"))
    .find((button) => button.textContent === "編集")!;
  const root = mockRoots.find((item) => document.querySelector("#path")?.textContent?.startsWith(item.display_name))!;
  editButton.click();
  await waitFor(() => document.querySelector(".cm-editor"), "editor for writable folder");
  const editorText = document.querySelector<HTMLElement>(".cm-content")!;
  editorText.focus();
  assert(!findShortcut(false), "Ctrl+F must suppress native Find in the editor");
  await waitFor(findInput, "editor find");
  setNativeInputValue(findInput(), "#");
  await waitFor(() => document.querySelector(".cm-content .document-find-current"), "source Markdown match");
  findKey("Escape");
  await waitFor(() => !findInput() && !document.querySelector(".cm-content .document-find-current"), "editor find cleanup");
  assert(document.activeElement === editorText, "Closing Find restores editor focus");
  step("Ctrl+F finds and highlights Markdown source in edit mode");
  await emit("root-settings-updated", { ...root, read_only: true });
  await frame();
  assert(editButton.disabled, "Edit button should be disabled after locking the folder");
  assert(document.querySelector(".markdown-viewer-scroll:not([hidden]) .markdown-article"), "Locking the folder should return the tab to view mode");
  editButton.click();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", ctrlKey: true, cancelable: true }));
  await frame();
  assert(!document.querySelector(".cm-editor"), "Neither click nor shortcut should open a read-only editor");
  await emit("root-settings-updated", root);
  await frame();
  assert(!editButton.disabled, "Unlocking the folder should enable editing again");
  step("Folder read-only updates exit edit mode and disable both edit entry points");

  // Verify glowing left/right edge indicators while dragging tabs to reorder (including append to end)
  const tabsStrip = document.querySelector<HTMLElement>("#tabs")!;
  const tabOrderIds = () =>
    Array.from(tabsStrip.querySelectorAll<HTMLElement>("[data-note-tab]")).map((el) => el.dataset.noteTab);
  const initialOrder = tabOrderIds();
  assert(initialOrder.length === 2, `Expected 2 open tabs before reorder test, got ${initialOrder.length}`);
  const firstTabEl = tabsStrip.querySelector<HTMLElement>(`[data-note-tab="${initialOrder[0]}"]`)!;
  const secondTabEl = tabsStrip.querySelector<HTMLElement>(`[data-note-tab="${initialOrder[1]}"]`)!;
  const firstRect = firstTabEl.getBoundingClientRect();
  const secondRect = secondTabEl.getBoundingClientRect();
  const midY = firstRect.top + firstRect.height / 2;

  firstTabEl.dispatchEvent(new PointerEvent("pointerdown", {
    pointerId: 1, button: 0, buttons: 1, clientX: firstRect.left + 30, clientY: midY, bubbles: true, cancelable: true,
  }));
  // Move onto left half of second tab (no-op slot for first tab): no drop marker should glow
  window.dispatchEvent(new PointerEvent("pointermove", {
    pointerId: 1, buttons: 1, clientX: secondRect.left + 20, clientY: midY, bubbles: true, cancelable: true,
  }));
  await waitFor(() => firstTabEl.classList.contains("tab-dragging-source"), "dragged source tab marker");
  assert(document.documentElement.classList.contains("tab-drag-active"), "Root should keep grabbing cursor during drag");
  assert(!tabsStrip.hasAttribute("data-drop"), "No-op slot must not illuminate drop marker");
  assert(!secondTabEl.classList.contains("tab-drop-before") && !secondTabEl.classList.contains("tab-drop-after"), "No-op slot must not glow tab edges");

  // Move past midpoint onto right half of second tab: right edge must glow!
  window.dispatchEvent(new PointerEvent("pointermove", {
    pointerId: 1, buttons: 1, clientX: secondRect.right - 20, clientY: midY, bubbles: true, cancelable: true,
  }));
  await waitFor(() => secondTabEl.classList.contains("tab-drop-after"), "target tab right edge glow");
  assert(tabsStrip.getAttribute("data-drop") === "right", "Strip must expose data-drop='right' glowing seam marker");
  assert(Boolean(tabsStrip.style.getPropertyValue("--drop-x")), "Strip must set --drop-x coordinate");
  assert(document.querySelector(".tab-drag-preview")?.textContent?.includes("の右に挿入"), "Drag preview must state right-edge insertion");

  // Drop after the last tab and verify order flipped & indicators cleaned up
  window.dispatchEvent(new PointerEvent("pointerup", {
    pointerId: 1, button: 0, buttons: 0, clientX: secondRect.right - 20, clientY: midY, bubbles: true, cancelable: true,
  }));
  await waitFor(() => tabOrderIds().join(",") === `${initialOrder[1]},${initialOrder[0]}`, "append tab to end");
  assert(!tabsStrip.hasAttribute("data-drop"), "Drop must clear strip drop marker");
  assert(!document.documentElement.classList.contains("tab-drag-active"), "Drop must clear root drag class");

  // Wait for the 180ms FLIP animation to settle, then drag back to the left edge and verify left-edge glow + reorder
  await wait(240);
  const movedTabEl = tabsStrip.querySelector<HTMLElement>(`[data-note-tab="${initialOrder[0]}"]`)!;
  const leadingTabEl = tabsStrip.querySelector<HTMLElement>(`[data-note-tab="${initialOrder[1]}"]`)!;
  const movedRect = movedTabEl.getBoundingClientRect();
  const leadingRect = leadingTabEl.getBoundingClientRect();
  movedTabEl.dispatchEvent(new PointerEvent("pointerdown", {
    pointerId: 2, button: 0, buttons: 1, clientX: movedRect.left + 30, clientY: midY, bubbles: true, cancelable: true,
  }));
  window.dispatchEvent(new PointerEvent("pointermove", {
    pointerId: 2, buttons: 1, clientX: leadingRect.left + 20, clientY: midY, bubbles: true, cancelable: true,
  }));
  await waitFor(() => leadingTabEl.classList.contains("tab-drop-before"), "target tab left edge glow");
  assert(tabsStrip.getAttribute("data-drop") === "left", "Strip must expose data-drop='left' glowing seam marker");
  assert(document.querySelector(".tab-drag-preview")?.textContent?.includes("の左に挿入"), "Drag preview must state left-edge insertion");
  window.dispatchEvent(new PointerEvent("pointerup", {
    pointerId: 2, button: 0, buttons: 0, clientX: leadingRect.left + 20, clientY: midY, bubbles: true, cancelable: true,
  }));
  await waitFor(() => tabOrderIds().join(",") === initialOrder.join(","), "restore original tab order");

  // Verify Escape cancels an active drag without reordering and clears glowing markers
  await wait(240);
  const escTabEl = tabsStrip.querySelector<HTMLElement>(`[data-note-tab="${initialOrder[0]}"]`)!;
  const escTargetEl = tabsStrip.querySelector<HTMLElement>(`[data-note-tab="${initialOrder[1]}"]`)!;
  const escRect = escTabEl.getBoundingClientRect();
  const escTargetRect = escTargetEl.getBoundingClientRect();
  escTabEl.dispatchEvent(new PointerEvent("pointerdown", {
    pointerId: 3, button: 0, buttons: 1, clientX: escRect.left + 30, clientY: midY, bubbles: true, cancelable: true,
  }));
  window.dispatchEvent(new PointerEvent("pointermove", {
    pointerId: 3, buttons: 1, clientX: escTargetRect.right - 20, clientY: midY, bubbles: true, cancelable: true,
  }));
  await waitFor(() => escTargetEl.classList.contains("tab-drop-after"), "marker before Escape cancel");
  assert(tabsStrip.getAttribute("data-drop") === "right", "Marker must appear before Escape cancel");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await waitFor(() => !escTargetEl.classList.contains("tab-drop-after"), "Escape clears tab edge glow");
  assert(!tabsStrip.hasAttribute("data-drop"), "Escape must clear glowing strip drop marker");
  assert(tabOrderIds().join(",") === initialOrder.join(","), "Escape cancel must leave tab order unchanged");
  step("Tab drag reorder illuminates left/right edge marks, skips no-op slots, supports end insertion & Escape cancel");

  const keepTab = document.querySelector<HTMLElement>("#tabs [data-note-tab]")!;
  const keepTabId = keepTab.dataset.noteTab;
  const bulkMenu = await openFileMenu(keepTab);
  const closeOthers = menuItem(bulkMenu, "他のタブを閉じる");
  assert(!closeOthers.disabled, "Close Others must be available with multiple tabs");
  closeOthers.click();
  await waitFor(() => document.querySelectorAll("#tabs [data-note-tab]").length === 1, "close other tabs");
  assert(document.querySelector<HTMLElement>("#tabs [data-note-tab]")?.dataset.noteTab === keepTabId, "Close Others must retain the clicked tab");
  step("Tab context menu closes other tabs and retains its target");

  const tabMenu = document.querySelector<HTMLDetailsElement>(".tabs-menu")!;
  tabMenu.querySelector("summary")!.click(); await frame();
  assert(tabMenu.open, "tab actions must open");
  const closeAll = tabMenu.querySelector<HTMLButtonElement>("button")!;
  assert(closeAll.textContent === "すべてを閉じる", "only close-all action is offered");
  closeAll.click();
  await waitFor(() => document.querySelectorAll("#tabs .tab").length === 0, "close all tabs");
  assert(!tabMenu.open, "menu closes after action");
  assert(closeAll.disabled, "close-all must be disabled with no tabs");
  step("Top-right menu closes all tabs and disables empty action");

  // Re-open Flow Matching note from Files panel and verify image lightbox + relative .md link navigation
  document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="files"]')!.click();
  await frame();
  const audioFolderRow = document.querySelector<HTMLElement>('#filesPanel [data-folder-path="06-audio-speech-music-ai"]');
  if (audioFolderRow && audioFolderRow.getAttribute("aria-expanded") !== "true") {
    audioFolderRow.click();
    await frame();
  }
  const flowFileRow = await waitFor(
    () => document.querySelector<HTMLElement>('#filesPanel .tree-file-row[data-note-id="note-flow"]'),
    "Flow Matching row in Explorer tree"
  );
  flowFileRow.click();
  const inlineImgTrigger = await waitFor(
    () => document.querySelector<HTMLButtonElement>(".markdown-viewer-scroll:not([hidden]) .markdown-image-trigger"),
    "resolved inline SVG image trigger"
  );
  inlineImgTrigger.click();
  const lightboxDialog = await waitFor(
    () => document.querySelector<HTMLDialogElement>("dialog.image-lightbox[open]"),
    "open image lightbox dialog"
  );
  const lightboxImg = lightboxDialog.querySelector<HTMLImageElement>(".image-lightbox-canvas > img")!;
  if (!lightboxImg.complete) {
    await new Promise<void>((resolve) => lightboxImg.addEventListener("load", () => resolve(), { once: true }));
    await frame();
  }
  const initialImgWidth = lightboxImg.getBoundingClientRect().width;
  lightboxDialog.querySelector<HTMLButtonElement>('[aria-label="拡大"]')!.click();
  await frame();
  assert(lightboxImg.getBoundingClientRect().width > initialImgWidth, "Lightbox zoom in must enlarge the image");
  lightboxDialog.querySelector<HTMLButtonElement>('[aria-label="閉じる"]')!.click();
  await waitFor(() => !document.querySelector("dialog.image-lightbox"), "lightbox close");
  step("Image/SVG lightbox zoom and dismissal verified");

  const prevExternal = openedExternal;
  const relativeMdLink = document.querySelector<HTMLAnchorElement>('.markdown-viewer-scroll:not([hidden]) a[href^="./deepseek.md"]')!;
  const relClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  relativeMdLink.dispatchEvent(relClick);
  assert(relClick.defaultPrevented, "Relative .md link must be handled inside FastMarkdown");
  await waitFor(
    () => document.querySelector<HTMLElement>('[data-note-tab="tab-note-deepseek"][aria-selected="true"]'),
    "linked Markdown note opened as active tab"
  );
  assert(openedExternal === prevExternal, "Relative .md link must not open external browser");
  step("Relative Markdown link opens target note in app tab");

  // 10. Study Annotations: selection highlight, margin memo, reading status, Cmd+F coexistence, cross-note jump, delete
  const flowTabAfterLink = document.querySelector<HTMLElement>('[data-note-tab="tab-note-flow"]')!;
  flowTabAfterLink.click();
  await waitFor(
    () => document.querySelector<HTMLElement>('[data-note-tab="tab-note-flow"][aria-selected="true"]'),
    "Flow Matching tab reactivated"
  );
  const flowViewerAgain = document.querySelector<HTMLElement>(".markdown-viewer-scroll:not([hidden])")!;
  const mermaidSvgBeforeAnn = flowViewerAgain.querySelector(".mermaid-svg-container svg");
  assert(mermaidSvgBeforeAnn, "Mermaid SVG must be present before annotation test");

  // Select text inside paragraph and trigger pointerup
  const targetPara = Array.from(flowViewerAgain.querySelectorAll<HTMLElement>(".markdown-article p"))
    .find((p) => p.textContent?.includes("Flow Matching"))!;
  const textWalker = document.createTreeWalker(targetPara, NodeFilter.SHOW_TEXT);
  let targetTextNode: Text | null = null;
  for (let n = textWalker.nextNode(); n; n = textWalker.nextNode()) {
    if (n instanceof Text && n.data.includes("Flow Matching")) {
      targetTextNode = n;
      break;
    }
  }
  assert(targetTextNode, "Target text node for selection must exist");
  const selStart = targetTextNode!.data.indexOf("Flow Matching");
  const selRange = document.createRange();
  selRange.setStart(targetTextNode!, selStart);
  selRange.setEnd(targetTextNode!, selStart + "Flow Matching".length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(selRange);
  flowViewerAgain.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));

  const selBar = await waitFor(
    () => document.querySelector<HTMLElement>(".selection-annotation-bar"),
    "selection annotation toolbar appears"
  );
  selBar.querySelector<HTMLButtonElement>(".selection-note-trigger")!.click();
  const composerTextarea = await waitFor(
    () => document.querySelector<HTMLTextAreaElement>(".annotation-composer-textarea"),
    "annotation composer textarea"
  );
  document.querySelector<HTMLButtonElement>('.annotation-composer-kinds button.kind-question')!.click();
  setNativeInputValue(composerTextarea, "4ステップ推論での品質劣化条件を確認する");
  await frame();
  document.querySelector<HTMLButtonElement>('.annotation-composer button[type="submit"]')!.click();

  await waitFor(
    () => CSS.highlights.get("annotation-question")?.size === 1,
    "question highlight applied via CSS Custom Highlight API"
  );
  assert(
    flowViewerAgain.querySelector(".mermaid-svg-container svg") === mermaidSvgBeforeAnn,
    "Creating study annotation must never remount Mermaid SVG"
  );

  // Right inspector automatically switches to Study Notes tab and shows the card
  const inspectorTabAnn = await waitFor(
    () => {
      const btn = document.querySelector<HTMLButtonElement>("#inspector-tab-annotations");
      return btn?.getAttribute("aria-selected") === "true" ? btn : null;
    },
    "Inspector should switch to study annotations tab"
  );
  assert(inspectorTabAnn.getAttribute("aria-selected") === "true", "Inspector should switch to study annotations tab");
  const card = await waitFor(
    () => document.querySelector<HTMLElement>(".annotation-card"),
    "annotation card in right inspector"
  );
  assert(card.textContent?.includes("4ステップ推論での品質劣化条件を確認する"), "Card must display comment");

  // Update reading status to "要再確認"
  const reviewStatusBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(".reading-status-btn"))
    .find((btn) => btn.textContent === "要再確認")!;
  reviewStatusBtn.click();
  await waitFor(() => reviewStatusBtn.getAttribute("aria-pressed") === "true", "reading status updated to review");

  // Edit comment inline
  card.querySelector<HTMLButtonElement>(".annotation-edit-inline-btn")!.click();
  const inlineTextarea = await waitFor(
    () => card.querySelector<HTMLTextAreaElement>(".annotation-edit-box textarea"),
    "inline edit textarea"
  );
  for (const tabBtn of Array.from(document.querySelectorAll<HTMLElement>(".inspector-tab"))) {
    assert(tabBtn.getBoundingClientRect().height <= 38, `Inspector tab should stay single-line: ${tabBtn.textContent}`);
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(".annotation-export-btn, .annotation-filter-chip, .annotation-kind-badge, .annotation-edit-box .mini"))) {
    assert(el.getBoundingClientRect().height <= 30, `Inspector pill/button should stay single-line: ${el.textContent}`);
  }
  setNativeInputValue(inlineTextarea, "Euler法とMidpoint法を比較済み");
  await frame();
  card.querySelector<HTMLButtonElement>(".annotation-edit-box .primary-btn")!.click();
  await waitFor(
    () =>
      !card.querySelector(".annotation-edit-box") &&
      card.querySelector(".annotation-comment-body")?.textContent === "Euler法とMidpoint法を比較済み",
    "inline comment edit saved"
  );

  // Copy study notes as Markdown
  copiedMarkdown = "";
  document.querySelector<HTMLButtonElement>(".annotation-export-btn")!.click();
  await waitFor(() => copiedMarkdown.includes("理解ステータス: 要再確認"), "study notes copied as Markdown");
  assert(copiedMarkdown.includes("Euler法とMidpoint法を比較済み"), "Copied Markdown must include annotation comment");

  // Coexistence with Cmd+F find highlights
  assert(!findShortcut(true), "Cmd+F opens document find alongside annotation highlights");
  await waitFor(findInput, "document find input");
  setNativeInputValue(findInput(), "Flow");
  await waitFor(() => CSS.highlights.get("document-find-current")?.size === 1, "document find highlight active");
  assert(CSS.highlights.get("annotation-question")?.size === 1, "Annotation highlight must coexist with document find");
  findKey("Escape");
  await waitFor(() => !findInput(), "document find closed");
  assert(CSS.highlights.get("annotation-question")?.size === 1, "Closing document find must preserve annotation highlights");

  // Toggle resolved state and filter unresolved
  card.querySelector<HTMLButtonElement>(".annotation-resolve-btn")!.click();
  await waitFor(() => CSS.highlights.get("annotation-resolved")?.size === 1, "resolved highlight style applied");
  const unresolvedFilterBtn = document.querySelector<HTMLButtonElement>("#inspector-panel-annotations .unresolved-chip")!;
  unresolvedFilterBtn.click();
  await waitFor(
    () => document.querySelectorAll("#inspector-panel-annotations .annotation-card").length === 0,
    "unresolved filter hides resolved card"
  );
  unresolvedFilterBtn.click();
  await waitFor(
    () => document.querySelectorAll("#inspector-panel-annotations .annotation-card").length === 1,
    "unchecking unresolved filter restores card"
  );

  // Cross-note sidebar panel jump from another tab
  document.querySelector<HTMLElement>('[data-note-tab="tab-note-deepseek"]')!.click();
  await waitFor(
    () => document.querySelector<HTMLElement>('[data-note-tab="tab-note-deepseek"][aria-selected="true"]'),
    "switched to DeepSeek tab"
  );
  document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="annotations"]')!.click();
  const crossJumpBtn = await waitFor(
    () => document.querySelector<HTMLButtonElement>("#annotationsPanel .cross-annotation-jump"),
    "cross-note annotation entry in sidebar"
  );
  crossJumpBtn.click();
  await waitFor(
    () => document.querySelector<HTMLElement>('[data-note-tab="tab-note-flow"][aria-selected="true"]'),
    "cross-note jump returns to Flow Matching tab"
  );
  await waitFor(
    () => CSS.highlights.get("annotation-active")?.size === 1,
    "active highlight applied after cross-note jump"
  );

  // Delete annotation and verify cleanup
  document.querySelector<HTMLButtonElement>("#inspector-panel-annotations .annotation-delete-btn")!.click();
  await waitFor(
    () => document.querySelectorAll("#inspector-panel-annotations .annotation-card").length === 0,
    "annotation deleted from inspector"
  );
  await waitFor(
    () => !CSS.highlights.has("annotation-resolved") && !CSS.highlights.has("annotation-active"),
    "annotation highlights removed after delete"
  );
  step("Study annotations (selection bar, CSS highlights, reading status, edit/resolve/export, Cmd+F coexistence, cross-note jump, delete) verified");

  // 11. Typography details, Sepia theme, Zen Mode, Section Folding, Frontmatter collapse, Reading Progress
  document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="settings"]')!.click();
  await waitFor(() => document.querySelector("#proseWidth") && document.querySelector("#lineHeight"), "typography settings controls");

  const themeSelect2 = document.querySelector<HTMLSelectElement>("#theme")!;
  setNativeInputValue(themeSelect2, "sepia");
  await waitFor(
    () =>
      document.documentElement.classList.contains("sepia") &&
      !document.documentElement.classList.contains("light") &&
      document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") === "light",
    "sepia theme applied"
  );
  assert(
    getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() === "#f4ecd8",
    "Sepia --bg token should equal #f4ecd8"
  );

  document.querySelector<HTMLButtonElement>('#proseWidth [data-prose-width="narrow"]')!.click();
  await waitFor(
    () => document.documentElement.style.getPropertyValue("--prose-max-width") === "680px",
    "narrow prose width applied"
  );

  const lineHeightInput = document.querySelector<HTMLInputElement>("#lineHeight")!;
  setNativeInputValue(lineHeightInput, "2.1");
  await waitFor(
    () =>
      document.documentElement.style.getPropertyValue("--prose-line-height") === "2.1" &&
      document.querySelector("#lineHeightValue")?.textContent?.trim() === "2.10",
    "line height slider updated"
  );

  document.querySelector<HTMLButtonElement>('#fontFamily [data-font-family="serif"]')!.click();
  await waitFor(
    () => document.documentElement.style.getPropertyValue("--prose-font-family").includes("serif"),
    "serif font family applied"
  );

  document.querySelector<HTMLButtonElement>("#resetLayout")!.click();
  await waitFor(
    () =>
      document.documentElement.style.getPropertyValue("--prose-max-width") === "860px" &&
      document.documentElement.style.getPropertyValue("--prose-line-height") === "1.9" &&
      document.documentElement.style.getPropertyValue("--prose-font-family").includes("Hiragino Sans"),
    "resetLayout restores typography defaults"
  );

  setNativeInputValue(themeSelect2, "dark");
  await waitFor(() => !document.documentElement.classList.contains("sepia"), "dark theme restored");

  // Zen Mode: Cmd+Shift+Enter -> Escape, toolbar #toggleZenMode -> #exitZenMode
  (document.activeElement as HTMLElement | null)?.blur?.();
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
  await waitFor(() => document.querySelector(".app-shell.zen-mode"), "Zen Mode activated by shortcut");
  assert(
    getComputedStyle(document.querySelector(".titlebar")!).display === "none" &&
      getComputedStyle(document.querySelector(".rail")!).display === "none" &&
      getComputedStyle(document.querySelector(".outline")!).display === "none" &&
      getComputedStyle(document.querySelector(".status")!).display === "none",
    "Zen Mode hides titlebar, rail, outline, and status bar"
  );
  assert(document.querySelector("#exitZenMode") !== null, "Zen exit pill is shown");

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await waitFor(() => !document.querySelector(".app-shell.zen-mode"), "Zen Mode exited on Escape");

  document.querySelector<HTMLButtonElement>("#toggleZenMode")!.click();
  await waitFor(() => document.querySelector(".app-shell.zen-mode"), "Zen Mode entered via toolbar button");
  document.querySelector<HTMLButtonElement>("#exitZenMode")!.click();
  await waitFor(() => !document.querySelector(".app-shell.zen-mode"), "Zen Mode exited via floating pill");

  // Frontmatter collapse & section folding without remounting Mermaid SVG
  const activeViewer = document.querySelector<HTMLElement>(".markdown-viewer-scroll:not([hidden])")!;
  assert(activeViewer !== null, "Active markdown viewer should be visible");

  const fmDetails = activeViewer.querySelector<HTMLDetailsElement>("details.frontmatter-card")!;
  assert(fmDetails !== null && fmDetails.open, "Frontmatter card starts open");
  fmDetails.querySelector<HTMLElement>("summary.frontmatter-card-title")!.click();
  await waitFor(() => !fmDetails.open, "Frontmatter collapses on summary click");
  fmDetails.querySelector<HTMLElement>("summary.frontmatter-card-title")!.click();
  await waitFor(() => fmDetails.open, "Frontmatter re-opens on summary click");

  const beforeSvg = await waitFor(
    () => activeViewer.querySelector(".mermaid-block-wrapper svg"),
    "Mermaid SVG rendered in active viewer"
  );
  const firstHeading = activeViewer.querySelector<HTMLElement>('[data-heading="1. アーキテクチャ概要"]')!;
  const firstFoldBtn = firstHeading.querySelector<HTMLButtonElement>("button[data-fold-trigger]")!;
  firstFoldBtn.click();
  await waitFor(
    () =>
      firstHeading.dataset.folded === "true" &&
      activeViewer.querySelectorAll('[data-section-folded="true"]').length > 0,
    "section folded on heading fold button click"
  );
  const supportsUntilFound = "onbeforematch" in HTMLElement.prototype;
  const firstFoldedBlock = activeViewer.querySelector<HTMLElement>('[data-section-folded="true"]')!;
  assert(
    supportsUntilFound
      ? firstFoldedBlock.getAttribute("hidden") === "until-found"
      : firstFoldedBlock.hidden,
    "folded block uses hidden=until-found when supported"
  );
  firstFoldBtn.click();
  await waitFor(
    () =>
      !firstHeading.dataset.folded &&
      activeViewer.querySelectorAll('[data-section-folded="true"]').length === 0,
    "section expanded on second fold click"
  );
  assert(
    beforeSvg.isConnected && activeViewer.querySelector(".mermaid-block-wrapper svg") === beforeSvg,
    "Folding and unfolding must preserve existing Mermaid SVG DOM node without remount"
  );

  // Outline bulk fold controls and auto-unfold on jump
  if (document.querySelector("#outline.hidden")) {
    document.querySelector<HTMLButtonElement>("#toggleOutline")!.click();
  }
  document.querySelector<HTMLButtonElement>("#inspector-tab-outline")!.click();
  const foldOutlineBtn = await waitFor(
    () => document.querySelector<HTMLButtonElement>("#foldOutlineH2"),
    "outline fold buttons rendered"
  );
  assert(
    document.querySelector(".outline-progress-meta")?.textContent?.includes("分"),
    "Outline meta displays reading time estimate"
  );
  foldOutlineBtn.click();
  await waitFor(
    () =>
      activeViewer.querySelectorAll("[data-heading][data-folded='true']").length > 0 &&
      document.querySelectorAll("#outline .outline-folded-badge").length > 0,
    "H2/outline fold folds foldable sections and marks outline items"
  );
  document.querySelector<HTMLButtonElement>("#foldCollapseAll")!.click();
  await waitFor(
    () => document.querySelector<HTMLButtonElement>("#foldCollapseAll")?.disabled === true,
    "collapse-all disables when all foldable sections are folded"
  );
  const foldedOutlineItem = document.querySelector<HTMLButtonElement>("#outline .outline-item.is-folded")!;
  foldedOutlineItem.click();
  await waitFor(
    () => activeViewer.querySelectorAll("[data-heading][data-folded='true']").length < 2,
    "clicking folded outline item auto-unfolds target section"
  );
  document.querySelector<HTMLButtonElement>("#foldExpandAll")!.click();
  await waitFor(
    () =>
      activeViewer.querySelectorAll("[data-heading][data-folded='true']").length === 0 &&
      document.querySelector<HTMLButtonElement>("#foldExpandAll")?.disabled === true,
    "expand-all unfolds all sections"
  );

  // Reading time & scroll completion percentage
  assert(
    document.querySelector(".status-stats")?.textContent?.includes("分"),
    "Status bar shows estimated reading time"
  );
  assert(
    activeViewer.scrollHeight - activeViewer.clientHeight > 24,
    "Active Flow Matching note should be scrollable for reading progress test"
  );
  activeViewer.scrollTop = activeViewer.scrollHeight;
  activeViewer.dispatchEvent(new Event("scroll"));
  const progressEl = await waitFor(
    () => {
      const el = document.querySelector<HTMLElement>("#readingProgressText");
      return el && el.textContent?.includes("100%") ? el : null;
    },
    "reading progress reaches 100% at bottom"
  );
  assert(progressEl.textContent?.includes("読了 100%"), "Status bar displays 読了 100%");
  assert(
    document.querySelector<HTMLElement>(".reading-progress-bar")?.hidden === false,
    "Top reading progress bar is visible for scrollable note"
  );
  activeViewer.scrollTop = 0;
  activeViewer.dispatchEvent(new Event("scroll"));
  await waitFor(
    () => document.querySelector("#readingProgressText")?.textContent?.includes("読了 0%"),
    "reading progress resets to 0% at top"
  );

  // 12. Responsive layout & FolderManagerModal table/chip wrapping assertions
  const originalRoots = useAppStore.getState().roots;
  const currentRootId = useAppStore.getState().selectedRootId ?? "root-research";
  const longPathRoots: RootFolder[] = [
    {
      id: currentRootId,
      display_name: "論文2026下期",
      canonical_path: "/Users/kanoumotoharu/Downloads/2026-paper/論文2026下期",
      enabled: true,
      read_only: true,
      mcp_exposed: true,
      exclude_globs: [],
      created_at: 1762730000,
      last_synced_at: 1762736400,
      note_count: 150,
    },
    {
      id: currentRootId === "root-docs" ? "root-research" : "root-docs",
      display_name: "news-swipe",
      canonical_path: "/Users/kanoumotoharu/Documents/applications/news-swipe",
      enabled: true,
      read_only: true,
      mcp_exposed: true,
      exclude_globs: [],
      created_at: 1762730000,
      last_synced_at: 1762736400,
      note_count: 2,
    },
  ];
  useAppStore.setState({ roots: longPathRoots, folderModalVisible: true });
  let folderDialog: HTMLDialogElement | null = null;
  try {
    folderDialog = await waitFor(
      () => document.querySelector<HTMLDialogElement>("dialog.wide-modal[open]"),
      "FolderManagerModal opens for layout verification"
    );
    await frame();

    const rootsTable = folderDialog.querySelector<HTMLTableElement>(".roots-table")!;
    const rootsWrapper = folderDialog.querySelector<HTMLElement>(".roots-table-wrapper")!;
    assert(rootsTable !== null && rootsWrapper !== null, "FolderManagerModal table and wrapper exist");
    assert(
      rootsWrapper.getBoundingClientRect().height >= 80 &&
        rootsTable.getBoundingClientRect().height >= 60,
      "FolderManagerModal table wrapper and table must not collapse in height"
    );
    const wideWrapperRect = rootsWrapper.getBoundingClientRect();
    const wideTrashBtns = Array.from(rootsTable.querySelectorAll<HTMLElement>(".danger-icon-btn"));
    assert(wideTrashBtns.length === 2, "FolderManagerModal renders remove buttons for all roots");
    for (const btn of wideTrashBtns) {
      const r = btn.getBoundingClientRect();
      assert(
        r.height >= 24 && r.bottom <= wideWrapperRect.bottom + 1,
        "FolderManagerModal remove button must be visible inside wrapper"
      );
    }

    for (const th of Array.from(rootsTable.querySelectorAll<HTMLElement>("thead th"))) {
      assert(
        th.getBoundingClientRect().height <= 46 && th.scrollWidth <= th.clientWidth + 1,
        `Roots table header must stay single-line without truncation: ${th.textContent}`
      );
    }
    for (const el of Array.from(rootsTable.querySelectorAll<HTMLElement>(".chip-toggle, .secondary-btn.mini"))) {
      assert(
        el.getBoundingClientRect().height <= 30 && el.scrollWidth <= el.clientWidth + 1,
        `Roots table chip/button must stay single-line: ${el.textContent}`
      );
    }
    const pathCells = Array.from(rootsTable.querySelectorAll<HTMLElement>(".roots-path-cell"));
    assert(
      pathCells.length === 2 &&
        pathCells[0].textContent === longPathRoots[0].canonical_path &&
        pathCells[1].textContent === longPathRoots[1].canonical_path,
      "Path truncation must preserve exact canonical_path verbatim in DOM textContent"
    );

    // Narrow modal width to trigger @container (width < 760px) stacked card layout
    folderDialog.style.width = "640px";
    await frame();
    await frame();
    const thead = rootsTable.querySelector<HTMLElement>("thead")!;
    assert(
      getComputedStyle(thead).display === "none",
      "Narrow FolderManagerModal container must hide thead in stacked card mode"
    );
    const narrowWrapperRect = rootsWrapper.getBoundingClientRect();
    assert(
      narrowWrapperRect.height >= 80 && rootsTable.getBoundingClientRect().height >= 60,
      "Narrow FolderManagerModal table wrapper must not collapse in height"
    );
    for (const btn of Array.from(rootsTable.querySelectorAll<HTMLElement>(".danger-icon-btn"))) {
      const r = btn.getBoundingClientRect();
      assert(
        r.height >= 24 && r.bottom <= narrowWrapperRect.bottom + 1,
        "Narrow FolderManagerModal remove button must remain visible inside wrapper"
      );
    }
    for (const el of Array.from(rootsTable.querySelectorAll<HTMLElement>(".chip-toggle, .secondary-btn.mini"))) {
      assert(
        el.getBoundingClientRect().height <= 30,
        `Stacked card chip/button must stay single-line: ${el.textContent}`
      );
    }
    assert(
      rootsWrapper.scrollWidth <= rootsWrapper.clientWidth + 1,
      "Narrow FolderManagerModal wrapper must not overflow horizontally"
    );
  } finally {
    if (folderDialog) folderDialog.style.width = "";
    useAppStore.setState({ folderModalVisible: false, roots: originalRoots });
    await frame();
  }

  // Narrow sidebar (--side: 240px) single-line checks
  document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="files"]')!.click();
  await frame();
  const prevSideProp = document.documentElement.style.getPropertyValue("--side");
  document.documentElement.style.setProperty("--side", "240px");
  try {
    await frame();
    const panelTitle = document.querySelector<HTMLElement>("#filesPanel .panel-head h2")!;
    const switcherBtn = document.querySelector<HTMLElement>("#folderSwitcherTrigger")!;
    const rootToggle = document.querySelector<HTMLElement>(".explorer-root-toggle")!;
    for (const el of [panelTitle, switcherBtn, rootToggle]) {
      assert(
        el.getBoundingClientRect().height <= 36,
        `Narrow sidebar element must stay single-line: ${el.textContent}`
      );
    }
  } finally {
    if (prevSideProp) {
      document.documentElement.style.setProperty("--side", prevSideProp);
    } else {
      document.documentElement.style.removeProperty("--side");
    }
    await frame();
  }

  // Breadcrumb mode buttons & status bar single-line checks
  for (const modeBtn of Array.from(document.querySelectorAll<HTMLElement>(".breadcrumb .mode"))) {
    assert(
      modeBtn.getBoundingClientRect().height <= 30,
      `Breadcrumb mode button must stay single-line: ${modeBtn.textContent}`
    );
  }
  const footer = document.querySelector<HTMLElement>("footer.status")!;
  for (const child of Array.from(footer.children) as HTMLElement[]) {
    if (getComputedStyle(child).display === "none") continue;
    assert(
      child.getBoundingClientRect().height <= 26,
      `Status bar item must stay single-line within 28px footer: ${child.textContent}`
    );
  }
  step("Responsive FolderManagerModal table/card layout, 240px sidebar, breadcrumb & status bar verified");

  // Switch to Files Explorer tree with expanded nested folders for final visual verification
  document.querySelector<HTMLButtonElement>('nav.rail button[data-panel="files"]')!.click();
  await frame();
  const finalDocs = document.querySelector<HTMLElement>('#filesPanel [data-folder-path="docs"]');
  if (finalDocs && finalDocs.getAttribute("aria-expanded") !== "true") {
    finalDocs.click();
    await frame();
  }
  const finalArch = document.querySelector<HTMLElement>('#filesPanel [data-folder-path="docs/architecture"]');
  if (finalArch && finalArch.getAttribute("aria-expanded") !== "true") {
    finalArch.click();
    await frame();
  }
  step("Typography (Sepia, width, line-height, serif), Zen Mode, Folding, Frontmatter toggle & Reading Progress verified");

  logs.push("ALL E2E TESTS PASSED");
  resultEl.textContent = logs.join("\n");
}

runE2E().catch((err) => {
  console.error(err);
  resultEl.style.color = "#ff7b72";
  resultEl.textContent += `\nFAIL: ${err instanceof Error ? err.message : String(err)}`;
});
