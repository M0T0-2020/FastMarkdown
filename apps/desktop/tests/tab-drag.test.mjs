import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTabReorderSlot, isDetachDrop } from "../src/tabDragGeometry.ts";

const strip = { left: 300, right: 1200, top: 68, bottom: 112 };
test("reordering and small pointer drift keep the tab in the window", () => {
  for (const point of [[350, 90], [1100, 90], [299, 110], [400, 135]]) {
    assert.equal(isDetachDrop(...point, strip), false);
  }
});
test("dropping into the document or beyond any window edge detaches", () => {
  for (const point of [[500, 180], [-20, 90], [1500, 90], [500, -10], [500, 950]]) {
    assert.equal(isDetachDrop(...point, strip), true);
  }
});
test("leaving any viewport edge in a detached child window immediately triggers cross-window drag", () => {
  const childStrip = { left: 0, right: 1050, top: 0, bottom: 32 };
  const viewport = { width: 1100, height: 800 };
  assert.equal(isDetachDrop(120, 16, childStrip, viewport), false);
  assert.equal(isDetachDrop(120, 50, childStrip, viewport), false);
  assert.equal(isDetachDrop(-5, 16, childStrip, viewport), true);
  assert.equal(isDetachDrop(120, -10, childStrip, viewport), true);
  assert.equal(isDetachDrop(1105, 16, childStrip, viewport), true);
});
test("close handler has the destroy permission required by Tauri", async () => {
  const { readFile } = await import("node:fs/promises");
  const caps = JSON.parse(await readFile(new URL("../src-tauri/capabilities/default.json", import.meta.url), "utf8"));
  assert(caps.windows.includes("main"));
  assert(caps.windows.includes("main-*"));
  assert(caps.windows.includes("note-*"));
  assert(caps.windows.includes("tab-drag-ghost"));
  assert(caps.permissions.includes("core:window:allow-destroy"));
  assert(caps.permissions.includes("core:window:allow-set-title"));
});

const threeTabs = [
  { id: "a", left: 0, right: 200, midpoint: 100 },
  { id: "b", left: 200, right: 400, midpoint: 300 },
  { id: "c", left: 400, right: 600, midpoint: 500 },
];

test("computeTabReorderSlot skips no-op boundaries around the dragged tab", () => {
  assert.equal(computeTabReorderSlot(50, "a", threeTabs), null);
  assert.equal(computeTabReorderSlot(150, "a", threeTabs), null);
  assert.equal(computeTabReorderSlot(250, "a", threeTabs), null);
  assert.equal(computeTabReorderSlot(150, "b", threeTabs), null);
  assert.equal(computeTabReorderSlot(450, "b", threeTabs), null);
  assert.equal(computeTabReorderSlot(350, "c", threeTabs), null);
  assert.equal(computeTabReorderSlot(550, "c", threeTabs), null);
});

test("computeTabReorderSlot illuminates left/right edges and supports appending after last tab", () => {
  assert.deepEqual(computeTabReorderSlot(340, "a", threeTabs), {
    insertBeforeId: "c",
    indicatorTabId: "b",
    indicatorSide: "right",
    insertionIndex: 2,
  });
  assert.deepEqual(computeTabReorderSlot(440, "a", threeTabs), {
    insertBeforeId: "c",
    indicatorTabId: "c",
    indicatorSide: "left",
    insertionIndex: 2,
  });
  assert.deepEqual(computeTabReorderSlot(550, "a", threeTabs), {
    insertBeforeId: null,
    indicatorTabId: "c",
    indicatorSide: "right",
    insertionIndex: 3,
  });
  assert.deepEqual(computeTabReorderSlot(750, "a", threeTabs), {
    insertBeforeId: null,
    indicatorTabId: "c",
    indicatorSide: "right",
    insertionIndex: 3,
  });
});

test("computeTabReorderSlot illuminates left/right edges when dragging left", () => {
  assert.deepEqual(computeTabReorderSlot(240, "c", threeTabs), {
    insertBeforeId: "b",
    indicatorTabId: "b",
    indicatorSide: "left",
    insertionIndex: 1,
  });
  assert.deepEqual(computeTabReorderSlot(160, "c", threeTabs), {
    insertBeforeId: "b",
    indicatorTabId: "a",
    indicatorSide: "right",
    insertionIndex: 1,
  });
  assert.deepEqual(computeTabReorderSlot(40, "c", threeTabs), {
    insertBeforeId: "a",
    indicatorTabId: "a",
    indicatorSide: "left",
    insertionIndex: 0,
  });
});

test("computeTabReorderSlot handles single tab, missing id, and RTL rows", () => {
  assert.equal(computeTabReorderSlot(50, "a", [threeTabs[0]]), null);
  assert.equal(computeTabReorderSlot(50, "missing", threeTabs), null);
  const rtlTabs = [
    { id: "a", left: 400, right: 600, midpoint: 500 },
    { id: "b", left: 200, right: 400, midpoint: 300 },
    { id: "c", left: 0, right: 200, midpoint: 100 },
  ];
  assert.equal(computeTabReorderSlot(350, "a", rtlTabs, true), null);
  assert.deepEqual(computeTabReorderSlot(50, "a", rtlTabs, true), {
    insertBeforeId: null,
    indicatorTabId: "c",
    indicatorSide: "left",
    insertionIndex: 3,
  });
  assert.deepEqual(computeTabReorderSlot(560, "c", rtlTabs, true), {
    insertBeforeId: "a",
    indicatorTabId: "a",
    indicatorSide: "right",
    insertionIndex: 0,
  });
});
