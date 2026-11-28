import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildFileTree,
  collectAllFolderPaths,
  collectSubtreeFolderPaths,
  flattenVisibleTree,
  getAncestorDirPaths,
  getFileNameFromPath,
  mapSortByToExplorerSort,
  pruneExpandedDirs,
} from "../src/fileTree.ts";

function makeNote(id, relativePath, title, mtime = 100) {
  return {
    id,
    root_id: "root-1",
    root_name: "Workspace",
    relative_path: relativePath,
    absolute_path: `/workspace/${relativePath}`,
    title,
    mtime,
    size: 100,
    content_hash: `hash-${id}`,
    read_only: false,
    categories: [],
    warnings: [],
  };
}

test("buildFileTree organizes nested folders, dot-folders, root files, and backslashes with folders first", () => {
  const notes = [
    makeNote("n-root", "README.md", "Read Me", 50),
    makeNote("n-10", "docs/10-appendix.md", "Appendix", 80),
    makeNote("n-2", "docs/2-guide.md", "Guide", 120),
    makeNote("n-deep", "docs/architecture/overview.md", "Overview", 300),
    makeNote("n-dot", ".agents\\skills\\design\\SKILL.md", "Design Skill", 200),
  ];

  const tree = buildFileTree(notes, "name");
  assert.equal(tree.totalNotes, 5);
  assert.deepEqual(
    tree.rootFolders.map((f) => f.name),
    [".agents", "docs"]
  );
  assert.deepEqual(
    tree.rootFiles.map((f) => f.name),
    ["README.md"]
  );

  const docsFolder = tree.folderMap.get("docs");
  assert(docsFolder);
  assert.equal(docsFolder.noteCount, 3);
  assert.equal(docsFolder.latestMtime, 300);
  assert.deepEqual(
    docsFolder.sortedFolders.map((f) => f.name),
    ["architecture"]
  );
  assert.deepEqual(
    docsFolder.files.map((f) => f.name),
    ["2-guide.md", "10-appendix.md"]
  );

  const skillFolder = tree.folderMap.get(".agents/skills/design");
  assert(skillFolder);
  assert.equal(skillFolder.depth, 2);
  assert.equal(skillFolder.files[0].depth, 3);
});

test("buildFileTree supports mtime and title sorting", () => {
  const notes = [
    makeNote("n-a", "alpha/z-file.md", "AAA First Title", 10),
    makeNote("n-b", "alpha/a-file.md", "ZZZ Last Title", 200),
    makeNote("n-c", "beta/newest.md", "Beta Doc", 500),
  ];

  const byMtime = buildFileTree(notes, "mtime");
  assert.deepEqual(
    byMtime.rootFolders.map((f) => f.name),
    ["beta", "alpha"]
  );
  assert.deepEqual(
    byMtime.folderMap.get("alpha").files.map((f) => f.name),
    ["a-file.md", "z-file.md"]
  );

  const byTitle = buildFileTree(notes, "title");
  assert.deepEqual(
    byTitle.folderMap.get("alpha").files.map((f) => f.name),
    ["z-file.md", "a-file.md"]
  );
});

test("flattenVisibleTree respects expandedDirs, forceExpandAll, depths, and parentPath", () => {
  const notes = [
    makeNote("n-root", "AGENTS.md", "Agents"),
    makeNote("n-sub", "docs/intro.md", "Intro"),
    makeNote("n-deep", "docs/api/ref.md", "API Ref"),
  ];
  const tree = buildFileTree(notes, "name");

  // Collapsed by default: only top-level folder and root file visible
  const collapsed = flattenVisibleTree(tree, new Set());
  assert.deepEqual(
    collapsed.map((r) => [r.kind, r.path, r.depth, r.parentPath]),
    [
      ["folder", "docs", 0, null],
      ["file", "AGENTS.md", 0, null],
    ]
  );

  // Expanding 'docs' reveals 'docs/api' folder and 'docs/intro.md'
  const expandedDocs = flattenVisibleTree(tree, new Set(["docs"]));
  assert.deepEqual(
    expandedDocs.map((r) => [r.kind, r.path, r.depth, r.parentPath]),
    [
      ["folder", "docs", 0, null],
      ["folder", "docs/api", 1, "docs"],
      ["file", "docs/intro.md", 1, "docs"],
      ["file", "AGENTS.md", 0, null],
    ]
  );

  // forceExpandAll shows entire hierarchy regardless of expandedDirs
  const allRows = flattenVisibleTree(tree, new Set(), true);
  assert.deepEqual(
    allRows.map((r) => [r.kind, r.path, r.depth, r.parentPath]),
    [
      ["folder", "docs", 0, null],
      ["folder", "docs/api", 1, "docs"],
      ["file", "docs/api/ref.md", 2, "docs/api"],
      ["file", "docs/intro.md", 1, "docs"],
      ["file", "AGENTS.md", 0, null],
    ]
  );
});

test("path, subtree, and prune helpers handle edge cases", () => {
  assert.equal(getFileNameFromPath("docs\\sub/note.md"), "note.md");
  assert.equal(getFileNameFromPath("AGENTS.md"), "AGENTS.md");
  assert.deepEqual(getAncestorDirPaths("a/b/c/file.md"), ["a", "a/b", "a/b/c"]);
  assert.deepEqual(getAncestorDirPaths("top.md"), []);
  assert.equal(mapSortByToExplorerSort("path"), "name");
  assert.equal(mapSortByToExplorerSort("mtime"), "mtime");
  assert.equal(mapSortByToExplorerSort("title"), "title");

  const notes = [
    makeNote("1", "a/b/c.md", "C"),
    makeNote("2", "x/y.md", "Y"),
  ];
  const tree = buildFileTree(notes, "name");
  assert.deepEqual(collectAllFolderPaths(tree).sort(), ["a", "a/b", "x"]);
  assert.deepEqual(collectSubtreeFolderPaths(tree, "a"), ["a", "a/b"]);
  assert.deepEqual(collectSubtreeFolderPaths(tree, "missing"), []);

  const pruned = pruneExpandedDirs(
    new Set(["a", "a/b", "deleted-folder"]),
    new Set(tree.folderMap.keys())
  );
  assert.deepEqual(Array.from(pruned).sort(), ["a", "a/b"]);
});

test("buildFileTree + flattenVisibleTree handles 5000 nested notes quickly", () => {
  const notes = [];
  for (let i = 0; i < 5000; i++) {
    const d1 = `group-${i % 20}`;
    const d2 = `sub-${Math.floor(i / 20) % 5}`;
    notes.push(makeNote(`n-${i}`, `${d1}/${d2}/note-${i}.md`, `Note ${i}`, i));
  }
  const t0 = performance.now();
  const tree = buildFileTree(notes, "name");
  const allExpanded = new Set(collectAllFolderPaths(tree));
  const rows = flattenVisibleTree(tree, allExpanded);
  const elapsed = performance.now() - t0;

  assert.equal(rows.length, 5000 + 20 + 100);
  assert(elapsed < 250, `Expected < 250ms for 5000 notes, took ${elapsed.toFixed(1)}ms`);
});
