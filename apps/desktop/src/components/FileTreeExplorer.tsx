import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  AppWindow,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Folder,
  FolderOpen,
  FolderPlus,
  LocateFixed,
  Lock,
  Plus,
  RefreshCw,
  Sparkles,
  Tag,
} from "lucide-react";
import { READING_STATUS_META } from "../annotations";
import {
  buildFileTree,
  collectSubtreeFolderPaths,
  flattenVisibleTree,
  getAncestorDirPaths,
  getFileNameFromPath,
  mapSortByToExplorerSort,
  pruneExpandedDirs,
  type FileLabelMode,
  type VisibleTreeRow,
} from "../fileTree";
import type { FileMenuHandlers } from "./FileContextMenu";
import type { NoteSummary, ReadingStatus, RootFolder } from "../types";

const TREE_ROW_HEIGHT = 28;
const TREE_VIRTUALIZE_THRESHOLD = 80;
const LABEL_MODE_STORAGE_KEY = "fastmarkdown-tree-label-mode";

function readLabelMode(): FileLabelMode {
  try {
    return localStorage.getItem(LABEL_MODE_STORAGE_KEY) === "title"
      ? "title"
      : "filename";
  } catch {
    return "filename";
  }
}

function writeLabelMode(mode: FileLabelMode) {
  try {
    localStorage.setItem(LABEL_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage failures
  }
}

function readExpandedDirs(rootId: string | null): Set<string> {
  if (!rootId) return new Set();
  try {
    const raw = localStorage.getItem(`fastmarkdown-tree-expanded-${rootId}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string"));
  } catch {
    return new Set();
  }
}

function writeExpandedDirs(rootId: string | null, dirs: ReadonlySet<string>) {
  if (!rootId) return;
  try {
    localStorage.setItem(
      `fastmarkdown-tree-expanded-${rootId}`,
      JSON.stringify(Array.from(dirs))
    );
  } catch {
    // Ignore storage failures
  }
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export interface FileTreeExplorerHandle {
  expandSubtree: (folderPath: string) => void;
  collapseSubtree: (folderPath: string) => void;
}

interface FileTreeExplorerProps {
  roots: RootFolder[];
  selectedRootId: string | null;
  notes: NoteSummary[];
  activeNoteId: string | null;
  selectedCategory: string | null;
  sortBy: "mtime" | "title" | "path";
  isSyncing: boolean;
  readingStates: Record<string, ReadingStatus>;
  annotationCountsByNote: Map<string, number>;
  fileMenuHandlers: FileMenuHandlers;
  onFolderContextMenu: (
    folderPath: string,
    trigger: HTMLElement,
    x: number,
    y: number
  ) => void;
  onSelectRoot: (rootId: string) => Promise<boolean>;
  onOpenRootInNewWindow: (rootId: string) => void;
  onOpenNewChooserWindow: () => void;
  onOpenFolderManager: () => void;
  onAddSampleFixtures: () => void;
  onClearCategory: () => void;
  onChangeSort: (sort: "mtime" | "title" | "path") => void;
  onSyncRoot: (rootId: string) => void;
  onOpenNote: (noteId: string) => void;
}

interface TreeRowsHandle {
  scrollToRow: (index: number) => void;
}

interface TreeRowsListProps {
  focusIndex: number;
  visibleRows: VisibleTreeRow[];
  scrollElementRef: React.RefObject<HTMLDivElement | null>;
  renderRow: (row: VisibleTreeRow, index: number) => React.ReactNode;
}

const VirtualTreeRows = forwardRef<TreeRowsHandle, TreeRowsListProps>(
  ({ visibleRows, scrollElementRef, renderRow, focusIndex }, ref) => {
    const virtualizer = useVirtualizer({
      count: visibleRows.length,
      getScrollElement: () => scrollElementRef.current,
      estimateSize: () => TREE_ROW_HEIGHT,
      overscan: 16,
      rangeExtractor: (range) => {
        const indices = defaultRangeExtractor(range);
        if (focusIndex >= 0 && !indices.includes(focusIndex)) {
          indices.push(focusIndex);
          indices.sort((a, b) => a - b);
        }
        return indices;
      },
    });

    useImperativeHandle(
      ref,
      () => ({
        scrollToRow: (index: number) => {
          virtualizer.scrollToIndex(index, { align: "auto" });
        },
      }),
      [virtualizer]
    );

    const virtualItems = virtualizer.getVirtualItems();

    return (
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualItems.map((virtualRow) => {
          const row = visibleRows[virtualRow.index];
          return (
            <div
              key={row.id}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              {renderRow(row, virtualRow.index)}
            </div>
          );
        })}
      </div>
    );
  }
);
VirtualTreeRows.displayName = "VirtualTreeRows";

export const FileTreeExplorer = React.memo(
  forwardRef<FileTreeExplorerHandle, FileTreeExplorerProps>(
    (
      {
        roots,
        selectedRootId,
        notes,
        activeNoteId,
        selectedCategory,
        sortBy,
        isSyncing,
        readingStates,
        annotationCountsByNote,
        fileMenuHandlers,
        onFolderContextMenu,
        onSelectRoot,
        onOpenRootInNewWindow,
        onOpenNewChooserWindow,
        onOpenFolderManager,
        onAddSampleFixtures,
        onClearCategory,
        onChangeSort,
        onSyncRoot,
        onOpenNote,
      },
      ref
    ) => {
      const selectedRoot = useMemo(
        () => roots.find((r) => r.id === selectedRootId) ?? null,
        [roots, selectedRootId]
      );

      const [switcherOpen, setSwitcherOpen] = useState(false);
      const switcherWrapRef = useRef<HTMLDivElement | null>(null);
      const switcherTriggerRef = useRef<HTMLButtonElement | null>(null);
      const switcherPopoverRef = useRef<HTMLDivElement | null>(null);


      const [rootExpanded, setRootExpanded] = useState(true);
      const [labelMode, setLabelMode] = useState<FileLabelMode>(() => readLabelMode());
      const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() =>
        readExpandedDirs(selectedRootId)
      );
      const [focusedRowId, setFocusedRowId] = useState<string | null>(null);

      const treeScrollRef = useRef<HTMLDivElement | null>(null);
      const virtualRowsRef = useRef<TreeRowsHandle | null>(null);
      const prevActiveNoteIdRef = useRef<string | null>(null);

      const explorerSort = mapSortByToExplorerSort(sortBy);
      const tree = useMemo(
        () => buildFileTree(notes, explorerSort),
        [notes, explorerSort]
      );

      // Prune stale folder paths when files/directories are deleted or renamed
      useEffect(() => {
        if (!selectedRootId || selectedCategory || notes.length === 0) return;
        setExpandedDirs((prev) => {
          const pruned = pruneExpandedDirs(prev, tree.folderMap);
          if (setsEqual(prev, pruned)) return prev;
          writeExpandedDirs(selectedRootId, pruned);
          return pruned;
        });
      }, [selectedRootId, selectedCategory, notes.length, tree.folderMap]);

      // Filter matches start expanded; their disclosure controls never change saved folder state.
      const [filterView, setFilterView] = useState<{tag: string | null; dirs: Set<string>} | null>(null);
      const allMatchingDirs = useMemo(() => selectedCategory ? new Set(tree.folderMap.keys()) : null, [tree, selectedCategory]);
      const displayedDirs = (selectedCategory && filterView?.tag === selectedCategory ? filterView.dirs : allMatchingDirs) ?? expandedDirs;
      useEffect(() => setFilterView(null), [selectedCategory]);
      const visibleRows = useMemo(() => {
        if (!selectedRoot || !rootExpanded) return [];
        return flattenVisibleTree(tree, displayedDirs);
      }, [selectedRoot, rootExpanded, tree, displayedDirs]);

      const visibleIndexById = useMemo(() => {
        const map = new Map<string, number>();
        visibleRows.forEach((row, idx) => map.set(row.id, idx));
        return map;
      }, [visibleRows]);

      const focusRowByIndex = useCallback(
        (index: number) => {
          const row = visibleRows[index];
          if (!row) return;
          setFocusedRowId(row.id);
          if (visibleRows.length > TREE_VIRTUALIZE_THRESHOLD) {
            virtualRowsRef.current?.scrollToRow(index);
          }
          requestAnimationFrame(() => {
            const container = treeScrollRef.current;
            if (!container) return;
            const el = container.querySelector<HTMLElement>(
              `[data-tree-id="${CSS.escape(row.id)}"]`
            );
            if (el) {
              el.focus({ preventScroll: visibleRows.length > TREE_VIRTUALIZE_THRESHOLD });
              if (visibleRows.length <= TREE_VIRTUALIZE_THRESHOLD) {
                el.scrollIntoView({ block: "nearest" });
              }
            }
          });
        },
        [visibleRows]
      );

      const updateExpandedDirs = useCallback(
        (updater: (prev: Set<string>) => Set<string>) => {
          if (selectedCategory && allMatchingDirs) {
            setFilterView(prev => ({
              tag: selectedCategory,
              dirs: updater(prev?.tag === selectedCategory ? prev.dirs : allMatchingDirs),
            }));
            return;
          }
          setExpandedDirs((prev) => {
            const next = updater(prev);
            if (setsEqual(prev, next)) return prev;
            writeExpandedDirs(selectedRootId, next);
            return next;
          });
        },
        [selectedRootId, selectedCategory, allMatchingDirs]
      );

      const activeNote = useMemo(() => notes.find(note => note.id === activeNoteId), [notes, activeNoteId]);
      useEffect(() => {
        if (!activeNote) {
          prevActiveNoteIdRef.current = null;
          return;
        }
        if (prevActiveNoteIdRef.current === activeNote.id) return;
        prevActiveNoteIdRef.current = activeNote.id;
        setRootExpanded(true);
        const ancestors = getAncestorDirPaths(activeNote.relative_path);
        if (ancestors.length) updateExpandedDirs(prev => new Set([...prev, ...ancestors]));
        setFocusedRowId(activeNote.id);
      }, [activeNote, updateExpandedDirs]);

      const toggleFolder = useCallback(
        (folderPath: string, forceState?: boolean) => {
          updateExpandedDirs((prev) => {
            const next = new Set(prev);
            const shouldExpand =
              forceState !== undefined ? forceState : !next.has(folderPath);
            if (shouldExpand) next.add(folderPath);
            else next.delete(folderPath);
            return next;
          });
        },
        [updateExpandedDirs]
      );

      const expandSubtree = useCallback(
        (folderPath: string) => {
          const paths = collectSubtreeFolderPaths(tree, folderPath);
          if (paths.length === 0) return;
          setRootExpanded(true);
          updateExpandedDirs((prev) => {
            const next = new Set(prev);
            for (const p of paths) next.add(p);
            return next;
          });
        },
        [tree, updateExpandedDirs]
      );

      const collapseSubtree = useCallback(
        (folderPath: string) => {
          const paths = new Set(collectSubtreeFolderPaths(tree, folderPath));
          if (paths.size === 0) return;
          updateExpandedDirs((prev) => {
            const next = new Set(prev);
            for (const p of paths) next.delete(p);
            return next;
          });
        },
        [tree, updateExpandedDirs]
      );

      useImperativeHandle(
        ref,
        () => ({
          expandSubtree,
          collapseSubtree,
        }),
        [expandSubtree, collapseSubtree]
      );

      const handleCollapseAll = useCallback(() => {
        updateExpandedDirs(() => new Set());
      }, [updateExpandedDirs]);

      const handleRevealActive = useCallback(() => {
        if (!activeNote) return;
        setRootExpanded(true);
        const ancestors = getAncestorDirPaths(activeNote.relative_path);
        const nextExpanded = new Set(displayedDirs);
        let changed = false;
        for (const dir of ancestors) {
          if (!nextExpanded.has(dir)) {
            nextExpanded.add(dir);
            changed = true;
          }
        }
        if (changed) {
          updateExpandedDirs(() => nextExpanded);
        }
        const nextVisible = flattenVisibleTree(tree, nextExpanded);
        const idx = nextVisible.findIndex((r) => r.id === activeNote.id);
        setFocusedRowId(activeNote.id);
        if (idx >= 0) {
          requestAnimationFrame(() => {
            if (nextVisible.length > TREE_VIRTUALIZE_THRESHOLD) {
              virtualRowsRef.current?.scrollToRow(idx);
            }
            const el = treeScrollRef.current?.querySelector<HTMLElement>(
              `[data-tree-id="${CSS.escape(activeNote.id)}"]`
            );
            el?.scrollIntoView({ block: "nearest" });
          });
        }
      }, [activeNote, displayedDirs, tree, updateExpandedDirs]);

      const toggleLabelMode = useCallback(() => {
        setLabelMode((prev) => {
          const next: FileLabelMode = prev === "filename" ? "title" : "filename";
          writeLabelMode(next);
          return next;
        });
      }, []);

      // Close folder switcher popover on outside pointerdown or Escape
      useEffect(() => {
        if (!switcherOpen) return;
        const focusFrame = requestAnimationFrame(() => {
          switcherPopoverRef.current
              ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
              ?.focus({ preventScroll: true });
        });
        const onPointerDown = (e: PointerEvent) => {
          if (
            switcherWrapRef.current &&
            !switcherWrapRef.current.contains(e.target as Node)
          ) {
            setSwitcherOpen(false);
          }
        };
        const onKeyDown = (e: KeyboardEvent) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setSwitcherOpen(false);
            switcherTriggerRef.current?.focus({ preventScroll: true });
          }
        };
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
          cancelAnimationFrame(focusFrame);
          document.removeEventListener("pointerdown", onPointerDown);
          document.removeEventListener("keydown", onKeyDown);
        };
      }, [switcherOpen]);

      const handleTreeRowActivate = useCallback(
        (row: VisibleTreeRow) => {
          setFocusedRowId(row.id);
          if (row.kind === "folder") {
            toggleFolder(row.path);
          } else {
            onOpenNote(row.note.id);
          }
        },
        [toggleFolder, onOpenNote]
      );

      const handleTreeKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLElement>, row: VisibleTreeRow, index: number) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            e.stopPropagation();
            const { left, bottom } = e.currentTarget.getBoundingClientRect();
            if (row.kind === "folder") {
              onFolderContextMenu(row.path, e.currentTarget, left, bottom);
            } else {
              fileMenuHandlers(row.note, row.note.id).onKeyDown(e);
            }
            return;
          }

          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (index + 1 < visibleRows.length) {
              focusRowByIndex(index + 1);
            }
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (index > 0) {
              focusRowByIndex(index - 1);
            }
          } else if (e.key === "Home") {
            e.preventDefault();
            focusRowByIndex(0);
          } else if (e.key === "End") {
            e.preventDefault();
            if (visibleRows.length > 0) {
              focusRowByIndex(visibleRows.length - 1);
            }
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            if (row.kind === "folder") {
              if (!row.expanded) {
                toggleFolder(row.path, true);
              } else if (
                index + 1 < visibleRows.length &&
                visibleRows[index + 1].parentPath === row.path
              ) {
                focusRowByIndex(index + 1);
              }
            }
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            if (row.kind === "folder" && row.expanded) {
              toggleFolder(row.path, false);
            } else if (row.parentPath) {
              const parentIdx = visibleIndexById.get(`folder:${row.parentPath}`);
              if (parentIdx !== undefined) {
                focusRowByIndex(parentIdx);
              }
            }
          } else if (e.key === "Enter") {
            e.preventDefault();
            handleTreeRowActivate(row);
          } else if (e.key === " ") {
            e.preventDefault();
          }
        },
        [
          visibleRows,
          visibleIndexById,
          focusRowByIndex,
          toggleFolder,
          handleTreeRowActivate,
          onFolderContextMenu,
          fileMenuHandlers,
        ]
      );

      const handleTreeKeyUp = useCallback(
        (e: React.KeyboardEvent<HTMLElement>, row: VisibleTreeRow) => {
          if (e.key === " ") {
            e.preventDefault();
            handleTreeRowActivate(row);
          }
        },
        [handleTreeRowActivate]
      );

      const rovingFocusId = useMemo(() => {
        if (focusedRowId && visibleIndexById.has(focusedRowId)) {
          return focusedRowId;
        }
        if (activeNoteId && visibleIndexById.has(activeNoteId)) {
          return activeNoteId;
        }
        return visibleRows[0]?.id ?? null;
      }, [focusedRowId, activeNoteId, visibleIndexById, visibleRows]);

      const renderRow = useCallback(
        (row: VisibleTreeRow, index: number) => {
          const isFocusTarget = row.id === rovingFocusId;
          const indentGuides = Array.from({ length: row.depth }, (_, idx) => (
            <span
              key={idx}
              className="tree-indent-guide"
              aria-hidden="true"
            />
          ));

          if (row.kind === "folder") {
            return (
              <div
                key={row.id}
                role="treeitem"
                tabIndex={isFocusTarget ? 0 : -1}
                data-tree-id={row.id}
                data-folder-path={row.path}
                aria-expanded={row.expanded}
                aria-level={row.depth + 1}
                title={row.path}
                className="tree-row tree-folder-row"
                onClick={() => handleTreeRowActivate(row)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onFolderContextMenu(row.path, e.currentTarget, e.clientX, e.clientY);
                }}
                onKeyDown={(e) => handleTreeKeyDown(e, row, index)}
                onKeyUp={(e) => handleTreeKeyUp(e, row)}
              >
                <span className="tree-indent-guides">{indentGuides}</span>
                <span className="tree-chevron" aria-hidden="true">
                  {row.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
                <span className="tree-folder-icon" aria-hidden="true">
                  {row.expanded ? <FolderOpen size={14} /> : <Folder size={14} />}
                </span>
                <span className="tree-label truncate">{row.name}</span>
                <span className="tree-folder-count">{row.noteCount}</span>
              </div>
            );
          }

          const note = row.note;
          const isOpened = activeNoteId === note.id;
          const noteStatus = readingStates[note.id];
          const annCount = annotationCountsByNote.get(note.id) ?? 0;
          const fileName = row.name || getFileNameFromPath(note.relative_path);
          const displayLabel = labelMode === "title" ? note.title : fileName;
          const menuProps = fileMenuHandlers(note, note.id);

          return (
            <div
              key={row.id}
              role="treeitem"
              tabIndex={isFocusTarget ? 0 : -1}
              data-tree-id={row.id}
              data-note-id={note.id}
              aria-selected={isOpened}
              aria-level={row.depth + 1}
              title={`${fileName}\n${note.title}\n${note.root_name}/${note.relative_path}${
                note.categories.length > 0
                  ? `\n${note.categories.map((c) => `#${c.name}`).join(" ")}`
                  : ""
              }`}
              className={`tree-row tree-file-row ${isOpened ? "selected active" : ""}`}
              onClick={() => handleTreeRowActivate(row)}
              onContextMenu={menuProps.onContextMenu}
              onKeyDown={(e) => handleTreeKeyDown(e, row, index)}
              onKeyUp={(e) => handleTreeKeyUp(e, row)}
            >
              <span className="tree-indent-guides">{indentGuides}</span>
              <span className="tree-chevron-spacer" aria-hidden="true" />
              <span className="md-badge tree-md-icon" aria-hidden="true">
                M↓
              </span>
              <span className="tree-label truncate">{displayLabel}</span>
              {((noteStatus && noteStatus !== "unread") || annCount > 0) && (
                <span className="note-row-study-badges">
                  {noteStatus && noteStatus !== "unread" && (
                    <span className={`note-status-mini status-${noteStatus}`}>
                      {READING_STATUS_META[noteStatus].shortLabel}
                    </span>
                  )}
                  {annCount > 0 && (
                    <span className="note-ann-count-mini" title={`精読メモ ${annCount}件`}>
                      {annCount}
                    </span>
                  )}
                </span>
              )}
            </div>
          );
        },
        [
          rovingFocusId,
          activeNoteId,
          readingStates,
          annotationCountsByNote,
          labelMode,
          fileMenuHandlers,
          handleTreeRowActivate,
          onFolderContextMenu,
          handleTreeKeyDown,
          handleTreeKeyUp,
        ]
      );

      return (
        <div className="explorer-root">
          <div className="panel-head">
            <h2>エクスプローラー</h2>
            <div className="panel-head-actions">
              {selectedRoot && (
                <button
                  type="button"
                  className="icon-btn"
                  title="このフォルダを再同期"
                  aria-label="このフォルダを再同期"
                  disabled={isSyncing}
                  onClick={() => onSyncRoot(selectedRoot.id)}
                >
                  <RefreshCw size={14} className={isSyncing ? "spin" : ""} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                title="新しいウィンドウを開く (Cmd/Ctrl+Shift+N)"
                aria-label="新しいウィンドウを開く"
                onClick={onOpenNewChooserWindow}
              >
                <AppWindow size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="フォルダを追加・管理"
                aria-label="フォルダを追加・管理"
                onClick={onOpenFolderManager}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Active Folder Switcher */}
          <div className="folder-switcher" ref={switcherWrapRef}>
            <button
              ref={switcherTriggerRef}
              type="button"
              id="folderSwitcherTrigger"
              className="folder-switcher-trigger"
              aria-haspopup="menu"
              aria-expanded={switcherOpen}
              onClick={() => setSwitcherOpen((open) => !open)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSwitcherOpen(true);
                }
              }}
              title={selectedRoot?.canonical_path ?? "フォルダを選択"}
            >
              <Folder size={14} aria-hidden="true" />
              <span className="truncate">
                {selectedRoot ? selectedRoot.display_name : "フォルダを選択…"}
              </span>
              {selectedRoot?.read_only && (
                <Lock size={11} aria-label="読み取り専用" />
              )}
              {selectedRoot && (
                <span className="folder-switcher-count">{selectedRoot.note_count}</span>
              )}
              <ChevronDown size={14} aria-hidden="true" />
            </button>

            {switcherOpen && (
              <div
                ref={switcherPopoverRef}
                id="folderSwitcherMenu"
                className="folder-switcher-popover"
                role="menu"
                aria-label="フォルダを切り替え"
                onKeyDown={(e) => {
                  if (e.key === "Tab") {
                    switcherTriggerRef.current?.focus();
                    setSwitcherOpen(false);
                    return;
                  }
                  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
                  e.preventDefault();
                  const items = Array.from(
                    switcherPopoverRef.current?.querySelectorAll<HTMLButtonElement>(
                      '[role="menuitem"]:not(:disabled)'
                    ) ?? []
                  );
                  if (!items.length) return;
                  const current = items.indexOf(document.activeElement as HTMLButtonElement);
                  const next =
                    e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? items.length - 1
                        : (current + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                          items.length;
                  items[next]?.focus();
                }}
              >
                <div className="folder-switcher-section-label">
                  登録フォルダ ({roots.length})
                </div>
                {roots.length === 0 ? (
                  <p className="folder-switcher-empty">
                    フォルダが登録されていません
                  </p>
                ) : (
                  <div className="folder-switcher-list">
                    {roots.map((r) => {
                      const isCurrent = r.id === selectedRootId;
                      return (
                        <div
                          key={r.id}
                          className={`folder-switcher-row ${isCurrent ? "active" : ""}`}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className="folder-switcher-item"
                            title={r.canonical_path}
                            onClick={() => {
                              setSwitcherOpen(false);
                              void onSelectRoot(r.id);
                            }}
                          >
                            <span className="folder-switcher-check" aria-hidden="true">
                              {isCurrent ? <Check size={13} /> : <Folder size={13} />}
                            </span>
                            <span className="truncate">{r.display_name}</span>
                            {r.read_only && <Lock size={11} aria-hidden="true" />}
                            <span className="folder-switcher-item-count">{r.note_count}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="folder-switcher-new-win-btn"
                            title={`「${r.display_name}」を別ウィンドウで開く`}
                            aria-label={`「${r.display_name}」を別ウィンドウで開く`}
                            onClick={() => {
                              setSwitcherOpen(false);
                              onOpenRootInNewWindow(r.id);
                            }}
                          >
                            <AppWindow size={13} aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
                <hr className="menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="folder-switcher-action"
                  title="ローカルフォルダを開く / 管理…"
                  onClick={() => {
                    setSwitcherOpen(false);
                    onOpenFolderManager();
                  }}
                >
                  <FolderPlus size={14} aria-hidden="true" />
                  <span>ローカルフォルダを開く / 管理…</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="folder-switcher-action"
                  title="新しいウィンドウを開く"
                  onClick={() => {
                    setSwitcherOpen(false);
                    onOpenNewChooserWindow();
                  }}
                >
                  <AppWindow size={14} aria-hidden="true" />
                  <span>新しいウィンドウを開く</span>
                </button>
              </div>
            )}
          </div>

          {!selectedRoot ? (
            <div className="explorer-empty-guide">
              <p className="explorer-empty-lead">
                このウィンドウで開くフォルダを選択してください。
              </p>
              {roots.length > 0 && (
                <div className="explorer-empty-roots" role="list" aria-label="登録済みフォルダ一覧">
                  {roots.map((r) => (
                    <div key={r.id} className="explorer-empty-root-row" role="listitem">
                      <button
                        type="button"
                        className="folder-row"
                        title={r.canonical_path}
                        onClick={() => void onSelectRoot(r.id)}
                      >
                        <Folder size={15} aria-hidden="true" />
                        <span className="truncate">{r.display_name}</span>
                        {r.read_only && <Lock size={11} aria-hidden="true" />}
                        <span className="count">{r.note_count}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <button
                type="button"
                className="wide-btn"
                id="explorerOpenFolder"
                onClick={onOpenFolderManager}
              >
                <FolderPlus size={15} aria-hidden="true" />
                <span>ローカルフォルダを開く</span>
              </button>
              <button
                type="button"
                className="wide-btn"
                onClick={onAddSampleFixtures}
              >
                <Sparkles size={15} aria-hidden="true" />
                <span>サンプル研究ノートを試す</span>
              </button>
            </div>
          ) : (
            <>
              {selectedCategory && (
                <div className="active-filter-bar explorer-filter-bar" role="status">
                  <Tag size={12} aria-hidden="true" />
                  <span>タグ絞り込み中:</span>
                  <button
                    type="button"
                    className="tag-filter active"
                    aria-label={`${selectedCategory}の絞り込みを解除`}
                    onClick={onClearCategory}
                  >
                    #{selectedCategory} ×
                  </button>
                </div>
              )}

              {/* Root Section Header & Toolbar (VS Code style) */}
              <div className="explorer-root-header">
                <button
                  type="button"
                  className="explorer-root-toggle"
                  aria-expanded={rootExpanded}
                  onClick={() => setRootExpanded((v) => !v)}
                  title={selectedRoot.canonical_path}
                >
                  {rootExpanded ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                  <span className="truncate">{selectedRoot.display_name}</span>
                  <span className="explorer-root-count">{notes.length}</span>
                </button>

                <div className="explorer-toolbar">
                  <button
                    type="button"
                    id="toggleTreeLabelMode"
                    className={`explorer-tool-btn ${labelMode === "title" ? "active" : ""}`}
                    aria-pressed={labelMode === "title"}
                    title={
                      labelMode === "title"
                        ? "タイトル表示中（クリックでファイル名表示へ切替）"
                        : "ファイル名表示中（クリックでタイトル表示へ切替）"
                    }
                    aria-label="ファイル名・タイトル表示を切替"
                    onClick={toggleLabelMode}
                  >
                    {labelMode === "title" ? "題" : "名"}
                  </button>
                  <button
                    type="button"
                    id="revealActiveFile"
                    className="explorer-tool-btn"
                    disabled={!activeNote}
                    title="開いているファイルを表示"
                    aria-label="開いているファイルを表示"
                    onClick={handleRevealActive}
                  >
                    <LocateFixed size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    id="collapseAllTreeFolders"
                    className="explorer-tool-btn"
                    disabled={displayedDirs.size === 0}
                    title="エクスプローラーのフォルダを折りたたむ"
                    aria-label="エクスプローラーのフォルダを折りたたむ"
                    onClick={handleCollapseAll}
                  >
                    <ChevronsDownUp size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="explorer-sort-bar">
                <span>FILES ({notes.length})</span>
                <select
                  id="explorerSortSelect"
                  value={sortBy}
                  onChange={(e) =>
                    onChangeSort(e.target.value as "mtime" | "title" | "path")
                  }
                  className="mini-select"
                  aria-label="並び順"
                >
                  <option value="path">名前順</option>
                  <option value="mtime">更新日時順</option>
                  <option value="title">タイトル順</option>
                </select>
              </div>

              <div className="explorer-tree-scroll" ref={treeScrollRef} id="fileList">
                {!rootExpanded ? null : visibleRows.length === 0 ? (
                  <p className="empty">このフォルダには一致する .md ファイルがありません。</p>
                ) : (
                  <div
                    role="tree"
                    aria-label={selectedRoot.display_name}
                    className="explorer-tree"
                  >
                    {visibleRows.length <= TREE_VIRTUALIZE_THRESHOLD ? (
                      visibleRows.map((row, idx) => renderRow(row, idx))
                    ) : (
                      <VirtualTreeRows
                        ref={virtualRowsRef}
                        focusIndex={rovingFocusId ? visibleIndexById.get(rovingFocusId) ?? 0 : 0}
                        visibleRows={visibleRows}
                        scrollElementRef={treeScrollRef}
                        renderRow={renderRow}
                      />
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      );
    }
  )
);
FileTreeExplorer.displayName = "FileTreeExplorer";
