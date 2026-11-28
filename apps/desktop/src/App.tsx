import React, { Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm } from "@tauri-apps/plugin-dialog";
import { emitTo, listen } from "@tauri-apps/api/event";
import {
  AppWindow,
  Folder,
  FolderPlus,
  Search,
  Tag,
  FileText,
  RotateCcw,
  ChevronsDownUp,
  Edit3,
  Eye,
  Save,
  Terminal,
  X,
  Plus,
  Sparkles,
  BookOpen,
  ListTree,
  AlertTriangle,
  Lock,
  Bookmark,
  SlidersHorizontal,
  PanelRight,
  PanelLeftClose,
  PanelLeftOpen,
  Table2,
  MoreHorizontal,
  Highlighter,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { collectChildDrafts } from "./windowClose";
import { useTabDrag } from "./useTabDrag";
import { FileContextMenu } from "./components/FileContextMenu";
import type { FileMenuHandlers, FileMenuTarget } from "./components/FileContextMenu";
import {
  FileTreeExplorer,
  type FileTreeExplorerHandle,
} from "./components/FileTreeExplorer";
import { AnnotationInspector } from "./components/AnnotationInspector";
import { AnnotationsSidebarPanel } from "./components/AnnotationsSidebarPanel";
import { READING_STATUS_META } from "./annotations";
import {
  DEFAULT_LINE_HEIGHT,
  FONT_FAMILY_KEYS,
  FONT_FAMILY_OPTIONS,
  MAX_LINE_HEIGHT,
  MIN_LINE_HEIGHT,
  PROSE_WIDTH_KEYS,
  PROSE_WIDTH_OPTIONS,
  clampLineHeight,
  estimateReadingStats,
  normalizeFontFamily,
  normalizeProseWidth,
  normalizeThemeMode,
} from "./readingPreferences";
import { api, isTauriRuntime } from "./api";
import { canEditNote, flushPendingTabPersistence, useAppStore } from "./store";
import { TabMarkdownViews } from "./components/TabMarkdownViews";
import { DocumentFind } from "./components/DocumentFind";
import {
  OutlineFoldControls,
  OutlineReadingProgressPct,
  OutlineSectionList,
  ReadingProgressBar,
  ReadingProgressStatus,
} from "./components/ReadingUiLeaves";
import {
  resetViewerUiState,
  setViewerActiveOutlineHeading,
  setViewerFoldSummary,
  setViewerReadingProgress,
} from "./viewerUiState";
import {
  AgentMcpModal,
  ConflictResolutionModal,
  FolderManagerModal,
  QuickOpenModal,
} from "./components/Modals";
import type {
  FoldCommand,
  FoldCommandType,
  FontFamilyPreset,
  NoteAnnotation,
  NoteReadingState,
  NoteSummary,
  OpenNoteRequest,
  ProseWidth,
  ReadingStatus,
  RootFolder,
  SearchHit,
  SectionHeading,
  SyncReport,
  ThemeMode,
} from "./types";

const loadCodeMirrorEditor = () => import("./components/CodeMirrorEditor");
const CodeMirrorEditor = React.lazy(loadCodeMirrorEditor);
const MetadataTable = React.lazy(() => import("./components/MetadataTable"));

function renderHighlightedSnippet(
  text: string,
  query: string,
  caseSensitive: boolean
): React.ReactNode {
  const words = query
    .replace(/(?:^|\s)#[^\s#]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (words.length === 0) return text;

  const source = caseSensitive ? text : text.toLowerCase();
  const normWords = words.map((w) => (caseSensitive ? w : w.toLowerCase()));
  const parts: React.ReactNode[] = [];
  let pos = 0;
  let key = 0;

  while (pos < text.length) {
    let next = -1;
    let matchedWord = "";
    for (let i = 0; i < normWords.length; i++) {
      const w = normWords[i];
      const idx = source.indexOf(w, pos);
      if (idx >= 0 && (next < 0 || idx < next)) {
        next = idx;
        matchedWord = words[i];
      }
    }
    if (next < 0) {
      parts.push(text.slice(pos));
      break;
    }
    if (next > pos) {
      parts.push(text.slice(pos, next));
    }
    parts.push(
      <mark key={key++}>{text.slice(next, next + matchedWord.length)}</mark>
    );
    pos = next + matchedWord.length;
  }

  return parts;
}

function matchesPathPattern(fullPath: string, rawPattern: string): boolean {
  const patterns = rawPattern
    .split(",")
    .map((s) =>
      s
        .trim()
        .toLowerCase()
        .replace(/^\*\./, ".")
        .replace(/\/\*\*$/g, "")
        .replace(/\*/g, "")
    )
    .filter(Boolean);
  if (patterns.length === 0) return true;
  const target = fullPath.toLowerCase();
  return patterns.some((p) => target.includes(p));
}

function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function readDisplaySetting(key: string): string | null {
  try {
    return localStorage.getItem(`fastmarkdown-${key}`);
  } catch {
    return null;
  }
}

function writeDisplaySetting(key: string, value: string | number) {
  try {
    localStorage.setItem(`fastmarkdown-${key}`, String(value));
  } catch {
    // Display settings still apply for the current session.
  }
}

function readDisplaySize(key: string, fallback: number, min: number, max: number) {
  const saved = readDisplaySetting(key);
  const value = saved === null ? fallback : Number(saved);
  return Number.isFinite(value) && value >= min && value <= max
    ? Math.round(value)
    : fallback;
}

export const App: React.FC = () => {
  const {
    roots,
    initialized,
    categories,
    notes: workspaceNotes,
    loadingRootId,
    selectedRootId,
    selectedCategory,
    sortBy,
    sidebarTab,
    bookmarks,
    annotationsByNote,
    allAnnotations,
    readingStates,
    activeAnnotationId,
    searchQuery,
    searchResults,
    searchMeta,
    isSearching,
    tabs,
    activeTabId,
    noteDetails,
    relatedNotes,
    isSyncing,
    statusMessage,
    errorBanner,
    initialize,
    setSelectedRootId,
    setSelectedCategory,
    setSortBy,
    setSidebarTab,
    toggleBookmark,
    setBookmarks,
    loadNoteAnnotations,
    loadAllAnnotations,
    loadReadingStates,
    applyReadingStateUpdate,
    updateAnnotation,
    deleteAnnotation,
    setNoteReadingStatus,
    setActiveAnnotationId,
    setSearchQuery,
    executeSearch,
    openNoteTab,
    setActiveTab,
    closeTab,
    closeTabs,
    detachTab,
    reorderTab,
    setTabMode,
    updateTabDraft,
    jumpToTabTarget,
    reloadTabFromDisk,
    saveTab,
    addSampleFixtures,
    triggerSync,
    addVirtualCategoryToNote,
    removeVirtualCategoryFromNote,
    handleExternalUpdateEvent,
    handleRootsChanged,
    applyRootSettings,
    setQuickOpenVisible,
    setFolderModalVisible,
    setMcpModalVisible,
    clearErrorBanner,
  } = useAppStore();

  const notes = useMemo(() => selectedCategory
    ? workspaceNotes.filter(note => note.categories.some(category => category.name === selectedCategory))
    : workspaceNotes, [workspaceNotes, selectedCategory]);
  const selectedRoot = useMemo(
    () => roots.find((r) => r.id === selectedRootId) ?? null,
    [roots, selectedRootId]
  );
  const fileTreeExplorerRef = useRef<FileTreeExplorerHandle | null>(null);
  const openFolderManager = useCallback(() => setFolderModalVisible(true), [setFolderModalVisible]);
  const openSampleFixtures = useCallback(() => void addSampleFixtures(), [addSampleFixtures]);
  const clearCategory = useCallback(() => void setSelectedCategory(null), [setSelectedCategory]);
  const openNewChooserWindow = useCallback(() => {
    void api.openMainWindow(null, true).catch((err) => {
      useAppStore.setState({ errorBanner: String(err) });
    });
  }, []);
  const openRootInNewWindow = useCallback((rootId: string) => {
    void api.openMainWindow(rootId, false).catch((err) => {
      useAppStore.setState({ errorBanner: String(err) });
    });
  }, []);

  const detached = new URLSearchParams(window.location.search).has("noteWindow");
  const [incomingDrop, setIncomingDrop] = useState<{title: string} | null>(null);
  const tabMenuRef = useRef<HTMLDetailsElement>(null);
  const [copyNotice, setCopyNotice] = useState("");
  useEffect(() => { if (!copyNotice) return; const timer = setTimeout(() => setCopyNotice(""), 2500); return () => clearTimeout(timer); }, [copyNotice]);
  const [closingTabs, setClosingTabs] = useState(false);
  const [metadataVisible, setMetadataVisible] = useState(false);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen("receive-note-tab", () => { void useAppStore.getState().receiveTab(); }).then(fn => { if (disposed) fn(); else stop = fn; });
    return () => { disposed = true; stop?.(); };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    let expiry: ReturnType<typeof setTimeout>;
    void listen<{title: string} | null>("tab-drop-preview", ({payload}) => {
      clearTimeout(expiry);
      setIncomingDrop(payload);
      if (payload) expiry = setTimeout(() => setIncomingDrop(null), 1200);
    }).then(fn => { if (disposed) fn(); else stop = fn; });
    return () => { disposed = true; clearTimeout(expiry); stop?.(); };
  }, []);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!tabMenuRef.current?.contains(event.target as Node)) tabMenuRef.current?.removeAttribute("open");
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && tabMenuRef.current?.open) {
        tabMenuRef.current.removeAttribute("open");
        tabMenuRef.current.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  const sidebarRef = useRef<HTMLElement | null>(null);
  const splitterRef = useRef<HTMLDivElement | null>(null);
  const tabsStripRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>();
  const tagPickerWrapRef = useRef<HTMLDivElement | null>(null);
  const tagQueryRef = useRef<HTMLInputElement | null>(null);
  const tagFiltersRef = useRef<HTMLDivElement | null>(null);
  const resultsContainerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => () => clearTimeout(searchDebounceRef.current), []);
  useEffect(() => {
    document.documentElement.classList.toggle("tab-drop-active", !!incomingDrop);
    if (incomingDrop) {
      window.getSelection()?.removeAllRanges();
      const strip = tabsStripRef.current;
      if (strip) strip.scrollLeft = strip.scrollWidth;
    }
    return () => document.documentElement.classList.remove("tab-drop-active");
  }, [incomingDrop]);


  const [newVirtualCat, setNewVirtualCat] = useState("");
  const [showOutlinePane, setShowOutlinePane] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<"outline" | "annotations">("outline");
  const [unresolvedByNote, setUnresolvedByNote] = useState<Record<string, string[]>>({});
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [tagQuery, setTagQuery] = useState("");
  const [includePath, setIncludePath] = useState("");
  const [excludePath, setExcludePath] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);

  const [theme, setThemeState] = useState<ThemeMode>(() =>
    normalizeThemeMode(readDisplaySetting("theme"))
  );
  const [tabAnnouncement, setTabAnnouncement] = useState("");
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>();
  useEffect(() => () => clearTimeout(announceTimerRef.current), []);
  const announceTabOrder = useCallback((message: string) => {
    clearTimeout(announceTimerRef.current);
    setTabAnnouncement("");
    announceTimerRef.current = setTimeout(() => {
      setTabAnnouncement(message);
    }, 500);
  }, []);

  const pendingTabFlipRef = useRef<{
    rects: Map<string, { left: number; top: number }>;
    movedTabId: string;
    restoreFocus: boolean;
  } | null>(null);

  const handleReorderTab = useCallback(
    (tabId: string, beforeId: string | null, restoreFocus = false) => {
      const strip = tabsStripRef.current;
      const rects = new Map<string, { left: number; top: number }>();
      if (strip) {
        strip.querySelectorAll<HTMLElement>("[data-note-tab]").forEach((el) => {
          if (typeof el.getAnimations === "function") {
            el.getAnimations().forEach((anim) => anim.finish());
          }
          const rect = el.getBoundingClientRect();
          if (el.dataset.noteTab) {
            rects.set(el.dataset.noteTab, { left: rect.left, top: rect.top });
          }
        });
      }
      const changed = reorderTab(tabId, beforeId);
      if (!changed) return;
      pendingTabFlipRef.current = { rects, movedTabId: tabId, restoreFocus };
      const nextTabs = useAppStore.getState().tabs;
      const newIndex = nextTabs.findIndex((t) => t.id === tabId);
      const movedTab = nextTabs[newIndex];
      if (movedTab) {
        const label = movedTab.relativePath.split("/").pop() || movedTab.title;
        announceTabOrder(`「${label}」を ${newIndex + 1} 番目（全 ${nextTabs.length} 件）に移動しました`);
      }
    },
    [reorderTab, announceTabOrder]
  );

  const tabOrderKey = useMemo(() => tabs.map((t) => t.id).join("\0"), [tabs]);
  useLayoutEffect(() => {
    const pending = pendingTabFlipRef.current;
    if (!pending) return;
    pendingTabFlipRef.current = null;
    const strip = tabsStripRef.current;
    if (!strip) return;
    const movedEl = strip.querySelector<HTMLElement>(
      `[data-note-tab="${CSS.escape(pending.movedTabId)}"]`
    );
    movedEl?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (pending.restoreFocus) {
      movedEl?.focus({ preventScroll: true });
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    strip.querySelectorAll<HTMLElement>("[data-note-tab]").forEach((el) => {
      const id = el.dataset.noteTab;
      if (!id || typeof el.animate !== "function") return;
      const prev = pending.rects.get(id);
      if (!prev) return;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        el.animate(
          [{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }],
          { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" }
        );
      }
    });
  }, [tabOrderKey]);

  const tabDrag = useTabDrag(
    (id, beforeId) => handleReorderTab(id, beforeId, false),
    detachTab,
    {
      theme,
      detached,
      tabCount: tabs.length,
      onCancel: (title) => announceTabOrder(`「${title}」のタブ移動をキャンセルしました`),
    }
  );
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() => readDisplaySize("sidebar-width", 360, 240, 480));
  const [tabWidth, setTabWidth] = useState(() => readDisplaySize("tab-width", 210, 140, 340));
  const [textSize, setTextSize] = useState(() => readDisplaySize("text-size", 15, 13, 20));
  const [proseWidth, setProseWidth] = useState<ProseWidth>(() =>
    normalizeProseWidth(readDisplaySetting("prose-width"))
  );
  const [lineHeight, setLineHeight] = useState<number>(() =>
    clampLineHeight(readDisplaySetting("line-height"))
  );
  const [fontFamily, setFontFamily] = useState<FontFamilyPreset>(() =>
    normalizeFontFamily(readDisplaySetting("font-family"))
  );
  const [zenMode, setZenMode] = useState(false);
  const zenModeRef = useRef(zenMode);
  zenModeRef.current = zenMode;
  const [foldCommand, setFoldCommand] = useState<FoldCommand | null>(null);
  const foldSeqRef = useRef(0);
  const latestSizesRef = useRef({
    sidebarWidth,
    tabWidth,
    textSize,
    proseWidth,
    lineHeight,
    fontFamily,
  });
  latestSizesRef.current = {
    sidebarWidth,
    tabWidth,
    textSize,
    proseWidth,
    lineHeight,
    fontFamily,
  };

  useEffect(() => {
    return () => {
      writeDisplaySetting("sidebar-width", latestSizesRef.current.sidebarWidth);
      writeDisplaySetting("tab-width", latestSizesRef.current.tabWidth);
      writeDisplaySetting("text-size", latestSizesRef.current.textSize);
      writeDisplaySetting("prose-width", latestSizesRef.current.proseWidth);
      writeDisplaySetting("line-height", latestSizesRef.current.lineHeight);
      writeDisplaySetting("font-family", latestSizesRef.current.fontFamily);
    };
  }, []);

  const selectSidebarPanel = (panel: typeof sidebarTab) => {
    setSidebarVisible(visible => !visible || sidebarTab !== panel || metadataVisible);
    setMetadataVisible(false);
    setSidebarTab(panel);
  };

  const applyTheme = (nextTheme: ThemeMode) => {
    const normalized = normalizeThemeMode(nextTheme);
    setThemeState(normalized);
    writeDisplaySetting("theme", normalized);
  };

  const applySidebarWidth = useCallback((w: number, persist = true) => {
    const clamped = Math.round(Math.max(240, Math.min(480, w)));
    latestSizesRef.current.sidebarWidth = clamped;
    document.documentElement.style.setProperty("--side", `${clamped}px`);
    splitterRef.current?.setAttribute("aria-valuenow", String(clamped));
    if (persist) {
      setSidebarWidth(clamped);
      writeDisplaySetting("sidebar-width", clamped);
    }
  }, []);

  const applyTabWidth = (w: number, persist = true) => {
    const clamped = Math.round(Math.max(140, Math.min(340, w)));
    setTabWidth(clamped);
    if (persist) writeDisplaySetting("tab-width", clamped);
  };

  const applyTextSize = (size: number, persist = true) => {
    const clamped = Math.round(Math.max(13, Math.min(20, size)));
    setTextSize(clamped);
    if (persist) writeDisplaySetting("text-size", clamped);
  };

  const applyProseWidth = (next: ProseWidth, persist = true) => {
    const normalized = normalizeProseWidth(next);
    setProseWidth(normalized);
    if (persist) writeDisplaySetting("prose-width", normalized);
  };

  const applyLineHeight = (next: number, persist = true) => {
    const normalized = clampLineHeight(next);
    setLineHeight(normalized);
    if (persist) writeDisplaySetting("line-height", normalized);
  };

  const applyFontFamily = (next: FontFamilyPreset, persist = true) => {
    const normalized = normalizeFontFamily(next);
    setFontFamily(normalized);
    if (persist) writeDisplaySetting("font-family", normalized);
  };

  const dispatchFoldCommand = useCallback((type: FoldCommandType) => {
    foldSeqRef.current += 1;
    setFoldCommand({ id: foldSeqRef.current, type });
  }, []);

  const resetLayout = () => {
    applySidebarWidth(360);
    applyTabWidth(210);
    applyTextSize(15);
    applyProseWidth("standard");
    applyLineHeight(DEFAULT_LINE_HEIGHT);
    applyFontFamily("sans");
  };

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("light", theme === "light");
    root.classList.toggle("sepia", theme === "sepia");
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) meta.content = theme === "dark" ? "dark" : "light";
  }, [theme]);

  useEffect(() => {
    const style = document.documentElement.style;
    style.setProperty("--side", `${sidebarWidth}px`);
    style.setProperty("--tab", `${tabWidth}px`);
    style.setProperty("--font", `${textSize}px`);
    style.setProperty("--prose-max-width", PROSE_WIDTH_OPTIONS[proseWidth].cssValue);
    style.setProperty("--prose-line-height", String(lineHeight));
    style.setProperty("--prose-font-family", FONT_FAMILY_OPTIONS[fontFamily].cssValue);
  }, [sidebarWidth, tabWidth, textSize, proseWidth, lineHeight, fontFamily]);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<RootFolder>("root-settings-updated", ({ payload }) => {
      applyRootSettings(payload);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    }).catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [applyRootSettings]);

  // Close tag picker on outside pointerdown or Escape
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (
        tagPickerWrapRef.current &&
        !tagPickerWrapRef.current.contains(e.target as Node)
      ) {
        setTagPickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTagPickerOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let stopRequests: (() => void) | undefined;
    let confirmed = false;
    let asking = false;
    const current = getCurrentWindow();
    if (current.label.startsWith("note-")) {
      void listen<{ requestId: string; requesterLabel?: string }>("close-draft-request", ({ payload }) => {
        void emitTo(payload.requesterLabel || "main", "close-draft-response", {
          requestId: payload.requestId,
          label: current.label,
          dirty: useAppStore.getState().tabs.filter((tab) => tab.isDirty).length,
        });
      }).then((stop) => {
        if (disposed) stop();
        else stopRequests = stop;
      });
    }
    void current.onCloseRequested(async (event) => {
      if (confirmed) return;
      const isMainWin = !detached;
      if (!isMainWin) {
        const dirty = useAppStore.getState().tabs.filter((tab) => tab.isDirty).length;
        if (!dirty) return;
      }
      event.preventDefault();
      if (asking) return;
      asking = true;
      try {
        if (isMainWin) {
          await flushPendingTabPersistence();
          const mainCount = await api.countMainWindows();
          const isLastMain = mainCount <= 1;
          const children = isLastMain ? await collectChildDrafts(current.label) : { dirty: 0, labels: [] };
          const ownDirty = useAppStore.getState().tabs.filter((tab) => tab.isDirty).length;
          const total = ownDirty + children.dirty;
          if (
            total > 0 &&
            !(await confirm(
              children.dirty > 0
                ? `未保存の変更があるタブが ${total} 件あります。変更を破棄して、親とすべての子ウィンドウを閉じますか？`
                : `未保存の変更があるタブが ${total} 件あります。変更を破棄してこのウィンドウを閉じますか？`,
              { title: "FastMarkdown", kind: "warning" }
            ))
          ) {
            return;
          }
          await api.closeWorkspaceWindows(children.labels);
        } else {
          const dirty = useAppStore.getState().tabs.filter((tab) => tab.isDirty).length;
          if (
            dirty > 0 &&
            !(await confirm("未保存の変更を破棄してウィンドウを閉じますか？", {
              title: "FastMarkdown",
              kind: "warning",
            }))
          ) {
            return;
          }
          confirmed = true;
          await current.close();
        }
      } catch (error) {
        confirmed = false;
        useAppStore.setState({ errorBanner: String(error) });
      } finally {
        asking = false;
      }
    }).then((stop) => { if (disposed) stop(); else unlisten = stop; }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      stopRequests?.();
    };
  }, [detached]);

  useEffect(() => {
    if (!initialized || detached || !isTauriRuntime()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<OpenNoteRequest>("external-open-note", ({ payload }) => {
      void openNoteTab(payload.note_id, { line: payload.line ?? null, switchRootIfNeeded: true });
    }).then(unlisten => {
      if (disposed) return unlisten();
      stop = unlisten;
      return api.setWindowRoot(useAppStore.getState().selectedRootId, null, true);
    }).catch(error => { if (!disposed) useAppStore.setState({ errorBanner: String(error) }); });
    return () => { disposed = true; stop?.(); };
  }, [initialized, detached, openNoteTab]);

  // Subscribe to workspace updates from the backend.
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    const subscriptions: Array<() => void> = [];
    const track = (stop: () => void) => {
      if (disposed) stop();
      else subscriptions.push(stop);
    };

    listen<{
      changed_paths?: string[];
      affected_root_ids?: string[];
      source_window?: string;
      report?: SyncReport | null;
    }>("notes-updated", (event) => {
      void handleExternalUpdateEvent(
        event.payload?.report,
        event.payload?.changed_paths,
        event.payload?.affected_root_ids,
        event.payload?.source_window
      );
    })
      .then(track)
      .catch(() => {});

    listen<{ note_id?: string; root_id?: string | null }>("annotations-updated", (event) => {
      const state = useAppStore.getState();
      const targetRootId = event.payload?.root_id;
      const targetNoteId = event.payload?.note_id;
      const matchesWindow =
        !targetRootId ||
        targetRootId === state.selectedRootId ||
        (targetNoteId ? state.tabs.some((t) => t.noteId === targetNoteId) : false);
      if (!matchesWindow) return;
      if (targetNoteId) {
        void loadNoteAnnotations(targetNoteId);
      }
      if (!detached) {
        void loadAllAnnotations();
      }
    })
      .then(track)
      .catch(() => {});

    listen<Partial<NoteReadingState> & { root_id?: string | null }>(
      "reading-states-updated",
      (event) => {
        if (event.payload?.note_id && event.payload?.status) {
          applyReadingStateUpdate({
            note_id: event.payload.note_id,
            status: event.payload.status,
            updated_at: event.payload.updated_at ?? Date.now(),
            root_id: event.payload.root_id,
          });
        } else {
          void loadReadingStates();
        }
      }
    )
      .then(track)
      .catch(() => {});

    listen<string[]>("bookmarks-updated", (event) => {
      if (Array.isArray(event.payload)) {
        setBookmarks(event.payload);
      }
    })
      .then(track)
      .catch(() => {});

    listen<{ action?: string; root_id?: string; source_window?: string }>(
      "roots-changed",
      (event) => {
        if (event.payload?.source_window !== getCurrentWindow().label) void handleRootsChanged(event.payload ?? {});
      }
    )
      .then(track)
      .catch(() => {});

    return () => {
      disposed = true;
      subscriptions.forEach(stop => stop());
    };
  }, [
    detached,
    handleExternalUpdateEvent,
    handleRootsChanged,
    openNoteTab,
    loadNoteAnnotations,
    loadAllAnnotations,
    loadReadingStates,
    applyReadingStateUpdate,
    setBookmarks,
  ]);

  // Global keyboard shortcuts (reads tabs/activeTabId lazily so typing never re-registers the listener)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === "c" && !e.shiftKey && !e.altKey && !e.isComposing) {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('input, textarea, [contenteditable="true"], .cm-editor') || window.getSelection()?.toString()) return;
        const state = useAppStore.getState();
        const tab = state.tabs.find(tab => tab.id === state.activeTabId);
        if (!tab) return;
        e.preventDefault();
        void navigator.clipboard.writeText(tab.draftContent)
          .then(() => setCopyNotice("Markdownをコピーしました"))
          .catch(() => setCopyNotice("コピーできませんでした。もう一度お試しください。"));
        return;
      }
      if (mod && key === "b" && !detached) {
        e.preventDefault();
        setSidebarVisible(value => !value);
      } else if (mod && e.shiftKey && !e.altKey && !e.isComposing && key === "n" && !detached) {
        e.preventDefault();
        openNewChooserWindow();
      } else if (mod && (key === "p" || key === "k")) {
        e.preventDefault();
        setQuickOpenVisible(true);
      } else if (mod && e.shiftKey && key === "f") {
        e.preventDefault();
        setSidebarVisible(true);
        setMetadataVisible(false);
        setSidebarTab("search");
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (mod && key === "w") {
        const { activeTabId: curId } = useAppStore.getState();
        if (curId) {
          e.preventDefault();
          closeTab(curId);
        }
      } else if (mod && key === "s") {
        const { activeTabId: curId } = useAppStore.getState();
        if (curId) {
          e.preventDefault();
          void saveTab(curId);
        }
      } else if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
        const { tabs: curTabs, activeTabId: curId } = useAppStore.getState();
        if (curTabs.length > 1) {
          e.preventDefault();
          const idx = curTabs.findIndex((t) => t.id === curId);
          const offset = e.shiftKey ? -1 : 1;
          const next = curTabs[(idx + offset + curTabs.length) % curTabs.length];
          if (next) {
            setMetadataVisible(false);
            void setActiveTab(next.id);
          }
        }
      } else if (mod && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const { tabs: curTabs } = useAppStore.getState();
        const targetIndex = Number(e.key) - 1;
        const targetTab = curTabs[targetIndex];
        if (targetTab) {
          e.preventDefault();
          setMetadataVisible(false);
          void setActiveTab(targetTab.id);
        }
      } else if (mod && key === "e") {
        const { tabs: curTabs, activeTabId: curId } = useAppStore.getState();
        if (curId) {
          e.preventDefault();
          const cur = curTabs.find((t) => t.id === curId);
          if (cur) {
            setTabMode(cur.id, cur.mode === "view" ? "edit" : "view");
          }
        }
      } else if (
        mod &&
        e.shiftKey &&
        !e.altKey &&
        !e.isComposing &&
        e.key === "Enter"
      ) {
        e.preventDefault();
        setZenMode((cur) => !cur);
      } else if (
        e.key === "Escape" &&
        zenModeRef.current &&
        !e.defaultPrevented &&
        !mod &&
        !e.shiftKey &&
        !e.altKey &&
        !e.isComposing
      ) {
        const target = e.target instanceof Element ? e.target : null;
        const hasOverlay =
          Boolean(
            document.querySelector(
              'dialog[open], [role="dialog"], [role="menu"], .document-find, .selection-annotation-bar'
            )
          ) || Boolean(target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor'));
        if (!hasOverlay) {
          e.preventDefault();
          setZenMode(false);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    closeTab,
    saveTab,
    setActiveTab,
    setQuickOpenVisible,
    setSidebarTab,
    setTabMode,
    detached,
    openNewChooserWindow,
  ]);

  useEffect(() => {
    const selected = document.querySelector<HTMLElement>('[data-note-tab][aria-selected="true"]');
    selected?.scrollIntoView({block: "nearest", inline: "nearest", behavior: "instant"});
  }, [activeTabId]);

  const documentStageRef = useRef<HTMLDivElement>(null);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const activeNoteId = activeTab?.noteId ?? null;
  const activeDetail = activeNoteId ? noteDetails[activeNoteId] : null;
  const activeAnnotations = activeNoteId ? (annotationsByNote[activeNoteId] ?? []) : [];
  const activeReadingStatus = activeNoteId ? (readingStates[activeNoteId] ?? "unread") : "unread";
  const activeUnresolvedSet = useMemo(
    () => new Set(activeNoteId ? (unresolvedByNote[activeNoteId] ?? []) : []),
    [activeNoteId, unresolvedByNote]
  );

  const handleUnresolvedAnnotationsChange = useCallback(
    (noteId: string, unresolvedIds: string[]) => {
      setUnresolvedByNote((prev) => {
        const existing = prev[noteId] ?? [];
        if (
          existing.length === unresolvedIds.length &&
          existing.every((val, idx) => val === unresolvedIds[idx])
        ) {
          return prev;
        }
        return { ...prev, [noteId]: unresolvedIds };
      });
    },
    []
  );

  const handleAnnotationSelect = useCallback(
    (annotationId: string) => {
      setActiveAnnotationId(annotationId);
      setShowOutlinePane(true);
      setInspectorTab("annotations");
    },
    [setActiveAnnotationId]
  );

  const handleAnnotationCreated = useCallback((_annotation: NoteAnnotation) => {
    setShowOutlinePane(true);
    setInspectorTab("annotations");
  }, []);

  const handleOutlineSelect = useCallback(
    (sec: SectionHeading) => {
      const curTabId = useAppStore.getState().activeTabId;
      if (!curTabId) return;
      setViewerActiveOutlineHeading(sec.heading);
      jumpToTabTarget(curTabId, {
        line: sec.start_line,
        heading: sec.heading,
      });
    },
    [jumpToTabTarget]
  );

  const handleOpenAnnotationFromSidebar = useCallback(
    (noteId: string, annotationId: string) => {
      setMetadataVisible(false);
      setShowOutlinePane(true);
      setInspectorTab("annotations");
      void openNoteTab(noteId, { annotationId });
    },
    [openNoteTab]
  );

  const handleToggleResolvedFromSidebar = useCallback(
    (ann: NoteAnnotation) => updateAnnotation({ id: ann.id, resolved: !ann.resolved }),
    [updateAnnotation]
  );

  const handleSetActiveReadingStatus = useCallback(
    (status: ReadingStatus) => {
      if (!activeNoteId) return Promise.resolve();
      return setNoteReadingStatus(activeNoteId, status);
    },
    [activeNoteId, setNoteReadingStatus]
  );

  const handleSelectActiveAnnotation = useCallback(
    (id: string) => setActiveAnnotationId(id),
    [setActiveAnnotationId]
  );

  const handleJumpToActiveAnnotation = useCallback(
    (ann: NoteAnnotation) => {
      const state = useAppStore.getState();
      const tab = state.tabs.find((t) => t.id === state.activeTabId);
      if (!tab) return;
      setActiveAnnotationId(ann.id);
      if (canEditNote(state.noteDetails[tab.noteId], state.roots) && tab.mode === "edit") {
        setTabMode(tab.id, "view");
      }
      jumpToTabTarget(tab.id, { annotationId: ann.id });
    },
    [setActiveAnnotationId, setTabMode, jumpToTabTarget]
  );

  const handleDeleteActiveAnnotation = useCallback(
    (id: string) => {
      if (!activeNoteId) return Promise.resolve();
      return deleteAnnotation(id, activeNoteId);
    },
    [activeNoteId, deleteAnnotation]
  );

  const annotationCountsByNote = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ann of allAnnotations) {
      counts.set(ann.note_id, (counts.get(ann.note_id) ?? 0) + 1);
    }
    return counts;
  }, [allAnnotations]);

  const unresolvedQuestionCount = useMemo(
    () => allAnnotations.filter((ann) => !ann.resolved && ann.kind === "question").length,
    [allAnnotations]
  );
  const canEditActiveNote = canEditNote(activeDetail, roots);
  const isEditing = canEditActiveNote && activeTab?.mode === "edit";
  const isCurrentBookmarked = activeTab
    ? bookmarks.includes(activeTab.noteId)
    : false;
  const deferredDraftContent = useDeferredValue(activeTab?.draftContent ?? "");
  const activeDocStats = useMemo(() => {
    if (!activeTab) return null;
    const reading = estimateReadingStats(deferredDraftContent);
    return {
      chars: deferredDraftContent.length,
      lines: countLines(deferredDraftContent),
      readingMinutes: reading.minutes,
      readingLabel: reading.label,
    };
  }, [activeTab?.id, deferredDraftContent]);

  useEffect(() => {
    if (!activeTab || !activeDetail || isEditing) {
      resetViewerUiState();
    }
  }, [activeTab?.id, activeDetail?.note.id, isEditing]);

  useEffect(() => {
    setViewerActiveOutlineHeading(activeDetail?.sections[0]?.heading ?? null);
  }, [activeTabId, activeDetail?.note.id]);

  const filteredCategories = useMemo(() => {
    const q = tagQuery.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter((c) => c.name.toLowerCase().includes(q));
  }, [categories, tagQuery]);

  // Group search hits by note_id with path & case-sensitivity filtering
  const notesById = useMemo(() => new Map(notes.map(note => [note.id, note])), [notes]);
  const { groupedResults, totalHitCount } = useMemo(() => {
    const inc = includePath.trim();
    const exc = excludePath.trim();
    const queryWords = searchQuery
      .replace(/(?:^|\s)#[^\s#]+/gu, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const queryTags = [...searchQuery.matchAll(/(?:^|\s)#([^\s#]+)/gu)].map(
      (m) => m[1].toLowerCase()
    );

    const groupsMap = new Map<
      string,
      {
        noteId: string;
        fileName: string;
        folderName: string;
        fullPath: string;
        title: string;
        hits: SearchHit[];
      }
    >();

    for (const hit of searchResults) {
      const note = notesById.get(hit.note_id);
      const rootName = note?.root_name ?? "";
      const relPath = hit.path || note?.relative_path || hit.title;
      const fullPath = rootName ? `${rootName} / ${relPath}` : relPath;

      if (inc && !matchesPathPattern(fullPath, inc)) continue;
      if (exc && matchesPathPattern(fullPath, exc)) continue;

      if (queryTags.length > 0 && note) {
        const noteTagNames = note.categories.map((c) => c.name.toLowerCase());
        if (!queryTags.every((qt) => noteTagNames.some((nt) => nt.includes(qt)))) {
          continue;
        }
      }

      if (caseSensitive && queryWords.length > 0) {
        const hay = `${hit.title} ${hit.heading} ${hit.snippet}`;
        if (!queryWords.every((w) => hay.includes(w))) continue;
      }

      let group = groupsMap.get(hit.note_id);
      if (!group) {
        const slashIdx = relPath.lastIndexOf("/");
        const fileName = slashIdx >= 0 ? relPath.slice(slashIdx + 1) : relPath;
        const subDir = slashIdx >= 0 ? relPath.slice(0, slashIdx) : "";
        const folderName = [rootName, subDir].filter(Boolean).join(" / ");
        group = {
          noteId: hit.note_id,
          fileName,
          folderName: folderName || "Workspace",
          fullPath,
          title: hit.title,
          hits: [],
        };
        groupsMap.set(hit.note_id, group);
      }
      group.hits.push(hit);
    }

    const list = Array.from(groupsMap.values());
    const count = list.reduce((sum, g) => sum + g.hits.length, 0);
    return { groupedResults: list, totalHitCount: count };
  }, [searchResults, notesById, includePath, excludePath, searchQuery, caseSensitive]);

  const bookmarkedNotes = useMemo(
    () => {
      const ids = new Set(bookmarks);
      return notes.filter(n => ids.has(n.id));
    },
    [notes, bookmarks]
  );

  const handleAddVirtualCat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTab || !newVirtualCat.trim()) return;
    await addVirtualCategoryToNote(activeTab.noteId, newVirtualCat.trim());
    setNewVirtualCat("");
  };

  const startPointerDrag = (
    e: React.PointerEvent<HTMLElement>,
    onMoveX: (clientX: number) => void,
    onEnd?: () => void
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const pointerId = e.pointerId;
    el.setPointerCapture(pointerId);
    const move = (ev: PointerEvent) => onMoveX(ev.clientX);
    const end = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      onEnd?.();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const handleClearSearch = () => {
    clearTimeout(searchDebounceRef.current);
    setSearchQuery("");
    setIncludePath("");
    setExcludePath("");
    setCaseSensitive(false);
    if (selectedCategory) {
      void setSelectedCategory(null);
    } else {
      void executeSearch("");
    }
    searchInputRef.current?.focus();
  };

  const handleCollapseAllResults = () => {
    if (!resultsContainerRef.current) return;
    const groups = Array.from(
      resultsContainerRef.current.querySelectorAll<HTMLDetailsElement>(
        "details.match-group"
      )
    );
    const anyOpen = groups.some((g) => g.open);
    for (const g of groups) {
      g.open = !anyOpen;
    }
  };

  const [fileMenu, setFileMenu] = useState<FileMenuTarget | null>(null);
  const [otherWindows, setOtherWindows] = useState<Array<{ label: string; title: string }>>([]);
  const dismissFileMenu = useCallback(() => setFileMenu(null), []);
  useEffect(() => {
    if (!fileMenu?.tabId || !isTauriRuntime()) {
      setOtherWindows([]);
      return;
    }
    let cancelled = false;
    void api.listNoteWindows()
      .then((wins) => { if (!cancelled && Array.isArray(wins)) setOtherWindows(wins); })
      .catch(() => { if (!cancelled) setOtherWindows([]); });
    return () => { cancelled = true; };
  }, [fileMenu?.tabId]);
  const fileMenuHandlers: FileMenuHandlers = useCallback(
    (file, noteId, tabId) => ({
      onContextMenu: (event) => {
        event.preventDefault();
        event.stopPropagation();
        setFileMenu({ file, noteId, tabId, trigger: event.currentTarget, x: event.clientX, y: event.clientY });
      },
      onKeyDown: (event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        event.stopPropagation();
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        setFileMenu({ file, noteId, tabId, trigger: event.currentTarget, x: left, y: bottom });
      },
    }),
    []
  );
  const handleFolderContextMenu = useCallback(
    (folderPath: string, trigger: HTMLElement, x: number, y: number) => {
      const rootPath = selectedRoot?.canonical_path?.replace(/[\\/]+$/, "");
      const absPath = rootPath ? `${rootPath}/${folderPath}` : folderPath;
      setFileMenu({
        file: { absolute_path: absPath, relative_path: folderPath },
        noteId: "",
        folderPath,
        trigger,
        x,
        y,
      });
    },
    [selectedRoot]
  );

  const copyPath = async (path: string | undefined, label: string) => {
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
      setCopyNotice(`${label}をコピーしました`);
    } catch {
      setCopyNotice("コピーできませんでした。もう一度お試しください。");
    }
  };

  const menuTabIndex = fileMenu ? tabs.findIndex(tab => tab.id === fileMenu.tabId) : -1;
  const menuTab = tabs[menuTabIndex];
  const handleCloseTabs = async (tabIds?: string[]) => {
    setClosingTabs(true);
    try {
      await closeTabs(tabIds);
    } finally {
      setClosingTabs(false);
    }
  };

  const renderNoteCard = useCallback(
    (n: NoteSummary) => {
      const isOpened = activeNoteId === n.id;
      const noteStatus = readingStates[n.id];
      const annCount = annotationCountsByNote.get(n.id) ?? 0;
      return (
        <button
          key={n.id}
          type="button"
          title={`${n.title}\n${n.root_name}/${n.relative_path}\n${n.categories.map(c => "#" + c.name).join(" ")}`}
          className={`result note-list-row ${isOpened ? "selected active" : ""}`}
          {...fileMenuHandlers(n, n.id)}
          onClick={() => void openNoteTab(n.id)}
        >
          <span className="note-row-main">
            <strong className="note-row-title">{n.title}</strong>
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
          </span>
          <small>
            {n.root_name} / {n.relative_path}
          </small>
          {n.categories.length > 0 && (
            <div className="result-tags">
              {n.categories
                .slice(0, 3)
                .map((c) => `#${c.name}`)
                .join("  ")}
              {n.categories.length > 3 ? `  +${n.categories.length - 3}` : ""}
            </div>
          )}
        </button>
      );
    },
    [activeNoteId, readingStates, annotationCountsByNote, fileMenuHandlers, openNoteTab]
  );

  const searchResultsContent = useMemo(() => {
    if (isSearching && groupedResults.length === 0) {
      return <p className="empty">検索中...</p>;
    }
    if (groupedResults.length === 0) {
      return (
        <p className="empty">
          一致するノートがありません。タグや対象パスを解除するか、キーワードを変えてください。
        </p>
      );
    }
    return groupedResults.map((group) => (
      <details
        key={group.noteId}
        className="match-group"
        open
      >
        <summary
          title={group.fullPath}
          {...fileMenuHandlers({
            absolute_path: group.hits[0].absolute_path || notesById.get(group.noteId)?.absolute_path,
            relative_path: group.hits[0].relative_path || group.hits[0].path,
          }, group.noteId)}
        >
          <span className="md-badge">M↓</span>
          <span className="match-file">{group.fileName}</span>
          <span className="match-folder">
            {group.folderName}
          </span>
          <span className="match-badge">
            {group.hits.length}
          </span>
        </summary>
        {group.hits.map((hit) => (
          <button
            key={hit.id}
            type="button"
            className={`match-line ${
              activeNoteId === hit.note_id ? "active" : ""
            }`}
            title={hit.snippet || hit.heading}
            onClick={() =>
              void openNoteTab(hit.note_id, {
                line: hit.line,
                heading: hit.heading,
              })
            }
          >
            <span className="line-number">{hit.line}</span>
            <span className="snippet">
              {renderHighlightedSnippet(
                hit.snippet || hit.heading || group.title,
                searchQuery,
                caseSensitive
              )}
            </span>
          </button>
        ))}
      </details>
    ));
  }, [
    isSearching,
    groupedResults,
    activeNoteId,
    searchQuery,
    caseSensitive,
    notesById,
    fileMenuHandlers,
    openNoteTab,
  ]);

  return (
    <div
      className={`app-shell ${detached ? "detached-workspace" : ""} ${
        incomingDrop ? "drop-receiver-window" : ""
      } ${zenMode ? "zen-mode" : ""}`}
    >
      {copyNotice && <div className="copy-notice" role="status">{copyNotice}</div>}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {tabAnnouncement}
      </div>
      {/* Top Titlebar */}
      {!detached && (
        <header className="titlebar top-bar">
          <div className="brand-area">
            <span className="brand brand-logo">
              <BookOpen size={16} />
              <span>FastMarkdown</span>
            </span>
          </div>

          <button
            type="button"
            className="command-trigger"
            id="openQuick"
            onClick={() => setQuickOpenVisible(true)}
            title="クイックオープン (Cmd/Ctrl+K / Cmd/Ctrl+P)"
          >
            <Search size={15} />
            <span>ノートを検索、または移動</span>
            <kbd className="kbd">⌘ K</kbd>
          </button>
          <div className="top-right-controls">
            <button
              type="button"
              id="openNewWindow"
              className="toolbar-pill-btn"
              onClick={openNewChooserWindow}
              aria-label="新しいウィンドウを開く"
              title="新しいウィンドウを開く (Cmd/Ctrl+Shift+N)"
            >
              <AppWindow size={14} aria-hidden="true" />
              <span>新しいウィンドウ</span>
            </button>
            <button
              type="button"
              className="toolbar-pill-btn"
              onClick={() => setFolderModalVisible(true)}
              aria-label="フォルダ管理"
              title="ローカルフォルダの登録・管理"
            >
              <FolderPlus size={14} />
              <span>フォルダ管理</span>
            </button>
            <button
              type="button"
              className="toolbar-pill-btn accent"
              onClick={() => setMcpModalVisible(true)}
              aria-label="AI連携"
              title="Codex / Antigravity / Claude Code MCP・CLI連携設定"
            >
              <Terminal size={14} />
              <span>AI連携</span>
            </button>
          </div>
        </header>
      )}

      {errorBanner && (
        <div className="error-banner" role="alert">
          <AlertTriangle size={16} />
          <span>{errorBanner}</span>
          <button
            type="button"
            className="icon-btn"
            onClick={clearErrorBanner}
            aria-label="エラーを閉じる"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Main Workspace Split */}
      <div className={`workspace workspace-body ${sidebarVisible ? "" : "sidebar-collapsed"}`}>
        {/* Left Activity Rail */}
        {!detached && <>
        <nav className="rail" aria-label="ワークスペース">
          <button type="button"
            aria-label={sidebarVisible ? "サイドバーを閉じる" : "サイドバーを開く"}
            title={sidebarVisible ? "サイドバーを閉じる (Cmd/Ctrl+B)" : "サイドバーを開く (Cmd/Ctrl+B)"}
            aria-expanded={sidebarVisible}
            aria-controls="sidebar"
            onClick={() => setSidebarVisible(value => !value)}
          >
            {sidebarVisible ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
          </button>
          <button
            type="button"
            data-panel="files"
            className={sidebarVisible && !metadataVisible && sidebarTab === "files" ? "active" : ""}
            aria-pressed={sidebarVisible && !metadataVisible && sidebarTab === "files"}
            title="フォルダ"
            aria-label="フォルダ"
            onClick={() => selectSidebarPanel("files")}
          >
            <Folder size={18} />
          </button>
          <button
            type="button"
            data-panel="search"
            className={sidebarVisible && !metadataVisible && sidebarTab === "search" ? "active" : ""}
            aria-pressed={sidebarVisible && !metadataVisible && sidebarTab === "search"}
            title="検索"
            aria-label="検索"
            onClick={() => {
              selectSidebarPanel("search");
              setTimeout(() => searchInputRef.current?.focus(), 0);
            }}
          >
            <Search size={18} />
          </button>
          <button
            type="button"
            data-panel="bookmarks"
            className={sidebarVisible && !metadataVisible && sidebarTab === "bookmarks" ? "active" : ""}
            aria-pressed={sidebarVisible && !metadataVisible && sidebarTab === "bookmarks"}
            title="ブックマーク"
            aria-label="ブックマーク"
            onClick={() => selectSidebarPanel("bookmarks")}
          >
            <Bookmark size={18} />
          </button>
          <button
            type="button"
            data-panel="annotations"
            className={`rail-annotations-btn ${sidebarVisible && !metadataVisible && sidebarTab === "annotations" ? "active" : ""}`}
            aria-pressed={sidebarVisible && !metadataVisible && sidebarTab === "annotations"}
            title="精読メモ"
            aria-label="精読メモ"
            onClick={() => selectSidebarPanel("annotations")}
          >
            <Highlighter size={18} />
            {unresolvedQuestionCount > 0 && (
              <span className="rail-badge" aria-hidden="true">
                {unresolvedQuestionCount > 99 ? "99+" : unresolvedQuestionCount}
              </span>
            )}
          </button>
          <button
            type="button"
            data-panel="metadata"
            className={metadataVisible ? "active" : ""}
            aria-pressed={metadataVisible}
            title="メタデータ一覧"
            aria-label="メタデータ一覧"
            onClick={() => setMetadataVisible(value => !value)}
          >
            <Table2 size={18} />
          </button>
          <button
            type="button"
            data-panel="settings"
            className={`bottom ${sidebarVisible && !metadataVisible && sidebarTab === "settings" ? "active" : ""}`}
            aria-pressed={sidebarVisible && !metadataVisible && sidebarTab === "settings"}
            title="設定"
            aria-label="設定"
            onClick={() => selectSidebarPanel("settings")}
          >
            <SlidersHorizontal size={18} />
          </button>
        </nav>

        {/* Left Sidebar Panel */}
        <aside className="panel left-sidebar" id="sidebar" ref={sidebarRef}>
          {/* Search Panel */}
          <section
            id="searchPanel"
            className={sidebarTab !== "search" ? "hidden" : ""}
          >
            <search>
              <div className="panel-head">
                <h2>検索</h2>
                <div className="panel-head-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    id="clearSearch"
                    title="検索条件をクリア"
                    aria-label="検索をクリア"
                    onClick={handleClearSearch}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    id="collapseResults"
                    title="すべての結果を折りたたむ / 展開"
                    aria-label="すべての結果を折りたたむ"
                    onClick={handleCollapseAllResults}
                  >
                    <ChevronsDownUp size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="panel-content">
                <div className="search-box">
                  <Search size={15} aria-hidden="true" />
                  <input
                    id="searchInput"
                    ref={searchInputRef}
                    aria-label="全文検索"
                    placeholder="キーワード / #タグ名"
                    value={searchQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSearchQuery(val);
                      clearTimeout(searchDebounceRef.current);
                      if (!val.trim()) {
                        void executeSearch(val);
                      } else {
                        searchDebounceRef.current = setTimeout(() => {
                          void executeSearch(val);
                        }, 80);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        clearTimeout(searchDebounceRef.current);
                        void executeSearch(searchQuery);
                      }
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="inline-clear-btn"
                      aria-label="検索語をクリア"
                      title="クリア"
                      onClick={() => {
                        clearTimeout(searchDebounceRef.current);
                        setSearchQuery("");
                        void executeSearch("");
                        searchInputRef.current?.focus();
                      }}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="search-opt"
                    id="caseToggle"
                    aria-pressed={caseSensitive}
                    title="大文字・小文字を区別"
                    onClick={() => setCaseSensitive((c) => !c)}
                  >
                    Aa
                  </button>
                </div>

                <div className="filter-label">検索対象のフォルダ</div>
                <div
                  className="search-scope-pill"
                  id="searchScopeLabel"
                  title={selectedRoot?.canonical_path ?? ""}
                >
                  <Folder size={13} aria-hidden="true" />
                  <span className="truncate">
                    {selectedRoot ? selectedRoot.display_name : "フォルダ未選択"}
                  </span>
                </div>

                <label className="filter-label" htmlFor="openTagPicker">
                  タグ（プルダウン検索）
                </label>
                <div className="tag-picker-wrap" ref={tagPickerWrapRef}>
                  <button
                    type="button"
                    id="openTagPicker"
                    className="tag-filter"
                    aria-expanded={tagPickerOpen}
                    onClick={() => {
                      const next = !tagPickerOpen;
                      setTagPickerOpen(next);
                      if (next) {
                        setTimeout(() => tagQueryRef.current?.focus(), 0);
                      }
                    }}
                  >
                    <span
                      className="truncate"
                      title={selectedCategory ? `#${selectedCategory}` : undefined}
                    >
                      {selectedCategory
                        ? `#${selectedCategory}`
                        : "タグを選択…"}
                    </span>
                    <span id="tagTotal">{categories.length}</span>
                    <span>▾</span>
                  </button>

                  <div
                    id="selectedTags"
                    className="tag-filters"
                    aria-label="選択中のタグ"
                  >
                    {selectedCategory && (
                      <button
                        type="button"
                        className="tag-filter active"
                        aria-label={`${selectedCategory}の絞り込みを解除`}
                        onClick={() => void setSelectedCategory(null)}
                      >
                        #{selectedCategory} ×
                      </button>
                    )}
                  </div>

                  <div
                    id="tagPicker"
                    className={`tag-picker ${tagPickerOpen ? "" : "hidden"}`}
                  >
                    <input
                      id="tagQuery"
                      ref={tagQueryRef}
                      type="search"
                      placeholder="タグ名で絞り込む…"
                      aria-label="タグ名を検索"
                      value={tagQuery}
                      onChange={(e) => setTagQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          tagFiltersRef.current
                            ?.querySelector<HTMLButtonElement>("button")
                            ?.focus();
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          tagFiltersRef.current
                            ?.querySelector<HTMLButtonElement>("button")
                            ?.click();
                        }
                      }}
                    />
                    <div
                      id="tagFilters"
                      ref={tagFiltersRef}
                      role="group"
                      aria-label="タグ候補"
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                        e.preventDefault();
                        const buttons = Array.from(
                          tagFiltersRef.current?.querySelectorAll<HTMLButtonElement>(
                            "button"
                          ) ?? []
                        );
                        const idx = buttons.indexOf(
                          document.activeElement as HTMLButtonElement
                        );
                        const nextIdx = Math.max(
                          0,
                          Math.min(
                            buttons.length - 1,
                            idx + (e.key === "ArrowDown" ? 1 : -1)
                          )
                        );
                        buttons[nextIdx]?.focus();
                      }}
                    >
                      {filteredCategories.map((c) => {
                        const isSelected = selectedCategory === c.name;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            className={`tag-option ${
                              isSelected ? "active" : ""
                            }`}
                            aria-pressed={isSelected}
                            onClick={() => {
                              void setSelectedCategory(
                                isSelected ? null : c.name
                              );
                              setTagPickerOpen(false);
                            }}
                          >
                            <span title={c.name}>#{c.name}</span>
                            <small>{c.note_count} 件</small>
                          </button>
                        );
                      })}
                    </div>
                    <div className="tag-picker-footer" id="tagMatchCount">
                      {filteredCategories.length} / {categories.length} タグ
                      {filteredCategories.length === 0
                        ? " · 一致するタグはありません"
                        : ""}
                    </div>
                  </div>
                </div>

                <details className="path-filters" open>
                  <summary>
                    <span>対象・除外ファイル</span>
                    <span>⋯</span>
                  </summary>
                  <label className="filter-label" htmlFor="includePath">
                    対象に含めるファイル (files to include)
                  </label>
                  <input
                    className="path-input"
                    id="includePath"
                    placeholder="例: *.md, Research Notes/**"
                    value={includePath}
                    onChange={(e) => setIncludePath(e.target.value)}
                  />
                  <label className="filter-label" htmlFor="excludePath">
                    除外するファイル (files to exclude)
                  </label>
                  <input
                    className="path-input"
                    id="excludePath"
                    placeholder="例: Projects/**, archive/**"
                    value={excludePath}
                    onChange={(e) => setExcludePath(e.target.value)}
                  />
                </details>

                <div className="results-header">
                  <span id="resultCount" aria-live="polite">
                    {groupedResults.length} ファイルで {totalHitCount} 件の結果
                  </span>
                  {searchMeta && (
                    <span className="strategy-pill">
                      {searchMeta.elapsedMs}ms
                    </span>
                  )}
                </div>

                <div
                  id="results"
                  ref={resultsContainerRef}
                  className={isSearching && groupedResults.length > 0 ? "results-updating" : ""}
                >
                  {searchResultsContent}
                </div>
              </div>
            </search>
          </section>

          {/* Files / Folders Panel */}
          <section
            id="filesPanel"
            className={sidebarTab !== "files" ? "hidden" : ""}
          >
            <FileTreeExplorer
              key={selectedRootId ?? "chooser"}
              ref={fileTreeExplorerRef}
              roots={roots}
              selectedRootId={selectedRootId}
              notes={notes}
              activeNoteId={activeNoteId}
              selectedCategory={selectedCategory}
              sortBy={sortBy}
              isSyncing={isSyncing}
              readingStates={readingStates}
              annotationCountsByNote={annotationCountsByNote}
              fileMenuHandlers={fileMenuHandlers}
              onFolderContextMenu={handleFolderContextMenu}
              onSelectRoot={setSelectedRootId}
              onOpenRootInNewWindow={openRootInNewWindow}
              onOpenNewChooserWindow={openNewChooserWindow}
              onOpenFolderManager={openFolderManager}
              onAddSampleFixtures={openSampleFixtures}
              onClearCategory={clearCategory}
              onChangeSort={setSortBy}
              onSyncRoot={triggerSync}
              onOpenNote={openNoteTab}
            />
          </section>

          {/* Bookmarks Panel */}
          <section
            id="bookmarksPanel"
            className={sidebarTab !== "bookmarks" ? "hidden" : ""}
          >
            <div className="panel-head">
              <h2>ブックマーク</h2>
            </div>
            <div className="panel-content">
              <div id="bookmarkList">
                {sidebarTab !== "bookmarks" ? null : bookmarkedNotes.length === 0 ? (
                  <p className="empty">
                    本文上部のしおりボタンから追加できます。
                  </p>
                ) : (
                  bookmarkedNotes.map((n) => renderNoteCard(n))
                )}
              </div>
            </div>
          </section>

          {/* Study Annotations Panel */}
          <section
            id="annotationsPanel"
            className={sidebarTab !== "annotations" ? "hidden" : ""}
          >
            {sidebarTab === "annotations" && (
              <AnnotationsSidebarPanel
                allAnnotations={allAnnotations}
                readingStates={readingStates}
                activeAnnotationId={activeAnnotationId}
                onOpenAnnotation={handleOpenAnnotationFromSidebar}
                onToggleResolved={handleToggleResolvedFromSidebar}
              />
            )}
          </section>

          {/* Settings Panel */}
          <section
            id="settingsPanel"
            className={sidebarTab !== "settings" ? "hidden" : ""}
          >
            <div className="panel-head">
              <h2>表示設定</h2>
            </div>
            <div className="panel-content settings">
              <label htmlFor="theme">テーマ</label>
              <select
                id="theme"
                value={theme}
                onChange={(e) => applyTheme(e.target.value as ThemeMode)}
              >
                <option value="dark">ダーク</option>
                <option value="light">ライト</option>
                <option value="sepia">セピア（紙面風）</option>
              </select>

              <label id="proseWidthLabel">本文幅</label>
              <div
                className="setting-segmented"
                id="proseWidth"
                role="group"
                aria-labelledby="proseWidthLabel"
              >
                {PROSE_WIDTH_KEYS.map((key) => {
                  const opt = PROSE_WIDTH_OPTIONS[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      data-prose-width={key}
                      aria-pressed={proseWidth === key}
                      title={opt.description}
                      className={`seg-btn ${proseWidth === key ? "active" : ""}`}
                      onClick={() => applyProseWidth(key)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <label htmlFor="lineHeight">
                行間{" "}
                <output className="setting-value" id="lineHeightValue">
                  {lineHeight.toFixed(2)}
                </output>
              </label>
              <input
                id="lineHeight"
                type="range"
                min={MIN_LINE_HEIGHT}
                max={MAX_LINE_HEIGHT}
                step={0.05}
                value={lineHeight}
                onChange={(e) => applyLineHeight(Number(e.target.value))}
              />

              <label id="fontFamilyLabel">フォント</label>
              <div
                className="setting-segmented"
                id="fontFamily"
                role="group"
                aria-labelledby="fontFamilyLabel"
              >
                {FONT_FAMILY_KEYS.map((key) => {
                  const opt = FONT_FAMILY_OPTIONS[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      data-font-family={key}
                      aria-pressed={fontFamily === key}
                      className={`seg-btn ${fontFamily === key ? "active" : ""}`}
                      onClick={() => applyFontFamily(key)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <label htmlFor="tabWidth">
                タブの幅{" "}
                <output className="setting-value" id="tabValue">
                  {tabWidth} px
                </output>
              </label>
              <input
                id="tabWidth"
                type="range"
                min={140}
                max={340}
                value={tabWidth}
                onChange={(e) => applyTabWidth(Number(e.target.value))}
              />
              <p>タブの右端をドラッグしても変更できます。</p>

              <label htmlFor="textSize">
                本文サイズ{" "}
                <output className="setting-value" id="fontValue">
                  {textSize} px
                </output>
              </label>
              <input
                id="textSize"
                type="range"
                min={13}
                max={20}
                value={textSize}
                onChange={(e) => applyTextSize(Number(e.target.value))}
              />

              <label>サイドバー</label>
              <p>
                右の境界線をドラッグして幅を調整。ダブルクリックで標準幅に戻ります。
              </p>

              <button
                type="button"
                className={`wide-btn ${zenMode ? "active" : ""}`}
                id="settingsZenMode"
                aria-pressed={zenMode}
                onClick={() => setZenMode((v) => !v)}
              >
                {zenMode ? "集中モードを終了 (Esc)" : "集中リーダーモード (⌘⇧⏎)"}
              </button>

              <button
                type="button"
                className="wide-btn"
                id="resetLayout"
                onClick={resetLayout}
              >
                レイアウトをリセット
              </button>

              <button
                type="button"
                className="wide-btn"
                onClick={() => setFolderModalVisible(true)}
              >
                <FolderPlus size={15} />
                <span>フォルダ管理を開く</span>
              </button>

              <button
                type="button"
                className="wide-btn"
                onClick={() => setMcpModalVisible(true)}
              >
                <Terminal size={15} />
                <span>AI / MCP連携設定を開く</span>
              </button>
            </div>
          </section>
        </aside>

        {/* Sidebar Width Resizer Splitter */}
        <div
          ref={splitterRef}
          className="splitter"
          id="splitter"
          role="separator"
          aria-label="サイドバーの幅"
          aria-orientation="vertical"
          aria-valuemin={240}
          aria-valuemax={480}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          onPointerDown={(e) =>
            startPointerDrag(
              e,
              (clientX) => applySidebarWidth(clientX - 58, false),
              () => applySidebarWidth(latestSizesRef.current.sidebarWidth, true)
            )
          }
          onDoubleClick={() => applySidebarWidth(360)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              applySidebarWidth(
                sidebarWidth + (e.key === "ArrowRight" ? 12 : -12)
              );
            }
          }}
        />

        </>}
        {/* Center Main Editor / Viewer */}
        <main className={`editor center-stage ${incomingDrop ? "drop-receiver" : ""}`}>
          {incomingDrop && <div className="tab-merge-overlay" aria-live="polite"><div><FileText size={20} /><strong>{incomingDrop.title}</strong><span>ここにタブとして結合</span><small>マウスを離すと移動 · Escでキャンセル</small></div></div>}
          {/* Tabs Strip */}
          <div className={`tabs-header ${incomingDrop ? "tabs-drop-target" : ""}`}>
          <div
            ref={tabsStripRef}
            className="tabs tabs-strip"
            id="tabs"
            role="tablist"
            aria-label="開いているノート"
            onWheel={(e) => {
              const el = e.currentTarget;
              if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                el.scrollLeft += e.deltaY;
              }
            }}
          >
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              const isDragSource = tabDrag.dragging?.sourceTabId === tab.id;
              const dropSide =
                !tabDrag.dragging?.detach && tabDrag.dragging?.dropIndicator?.tabId === tab.id
                  ? tabDrag.dragging.dropIndicator.side
                  : null;
              const file = noteDetails[tab.noteId]?.note ?? notesById.get(tab.noteId);
              const menuHandlers = fileMenuHandlers({
                absolute_path: file?.absolute_path,
                relative_path: file?.relative_path || tab.relativePath,
              }, tab.noteId, tab.id);
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  onContextMenu={menuHandlers.onContextMenu}
                  onFocus={(event) => {
                    const el = event.currentTarget;
                    if (
                      el.matches(":focus-visible") &&
                      !(typeof el.getAnimations === "function" && el.getAnimations().length > 0)
                    ) {
                      el.scrollIntoView({ block: "nearest", inline: "nearest" });
                    }
                  }}
                  onKeyDown={(event) => {
                    menuHandlers.onKeyDown(event);
                    if (event.defaultPrevented) return;
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                      event.preventDefault();
                      const index = tabs.findIndex(t => t.id === tab.id);
                      const rtl = getComputedStyle(event.currentTarget.parentElement ?? event.currentTarget).direction === "rtl";
                      const visualDir = event.key === "ArrowRight" ? 1 : -1;
                      const offset = rtl ? -visualDir : visualDir;
                      const next = tabs[index + offset];
                      if (next) {
                        if (event.altKey) {
                          const beforeId = offset < 0 ? next.id : (tabs[index + 2]?.id ?? null);
                          handleReorderTab(tab.id, beforeId, true);
                        } else {
                          void setActiveTab(next.id);
                          const nextEl = document.querySelector<HTMLElement>(`[data-note-tab="${CSS.escape(next.id)}"]`);
                          nextEl?.scrollIntoView({ block: "nearest", inline: "nearest" });
                          nextEl?.focus({ preventScroll: true });
                        }
                      }
                    }
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setMetadataVisible(false);
                      void setActiveTab(tab.id);
                    }
                  }}
                  data-note-tab={tab.id}
                  onPointerDown={(event) => tabDrag.start(event, tab.id)}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      closeTab(tab.id);
                    }
                  }}
                  className={`tab tab-pill ${isActive ? "active" : ""} ${isDragSource ? "tab-dragging-source" : ""} ${dropSide === "left" ? "tab-drop-before" : ""} ${dropSide === "right" ? "tab-drop-after" : ""}`}
                  onClick={() => {
                    if (!tabDrag.suppressClick.current) {
                      setMetadataVisible(false);
                      void setActiveTab(tab.id);
                    }
                  }}
                >
                  <FileText size={13} className="tab-icon" />
                  <span
                    className="label tab-title"
                    title={tab.relativePath}
                  >
                    {tab.relativePath.split("/").pop() || tab.title}
                  </span>
                  {tab.isDirty && (
                    <span className="dirty-dot" title="未保存の変更あり" />
                  )}
                  {tab.hasExternalUpdate && (
                    <span
                      className="external-warn-dot"
                      title="外部でファイルが更新されました"
                    >
                      !
                    </span>
                  )}
                  <button
                    type="button"
                    className="tab-close-btn"
                    aria-label="タブを閉じる"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }}
                    title="タブを閉じる (Cmd/Ctrl+W)"
                  >
                    ×
                  </button>
                  <span
                    className="tab-resize"
                    title="ドラッグでタブ幅を調整"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => {
                      const tabEl = e.currentTarget.parentElement;
                      if (!tabEl) return;
                      const left = tabEl.getBoundingClientRect().left;
                      startPointerDrag(
                        e,
                        (clientX) => applyTabWidth(clientX - left, false),
                        () => writeDisplaySetting("tab-width", latestSizesRef.current.tabWidth)
                      );
                    }}
                  />
                </div>
              );
            })}
            {incomingDrop && (
              <div className="tab tab-drop-slot" aria-hidden="true">
                <Plus size={13} className="tab-icon" />
                <span className="label">{incomingDrop.title}</span>
              </div>
            )}
          </div>

          <details className="tabs-menu" ref={tabMenuRef}>
            <summary aria-label="タブの操作" title="タブの操作"><MoreHorizontal size={19} /></summary>
            <div className="tabs-menu-popover">
              <button type="button" disabled={!tabs.length || closingTabs} onClick={() => {
                tabMenuRef.current?.removeAttribute("open");
                void handleCloseTabs();
              }}>すべてを閉じる</button>
            </div>
          </details>
          </div>

          {tabDrag.error && <div role="alert" className="error-banner">{tabDrag.error}</div>}
          {tabDrag.dragging && !tabDrag.dragging.osGhost && (
            <div
              className="tab-drag-preview"
              style={{ left: tabDrag.dragging.x, top: tabDrag.dragging.y }}
            >
              <strong className="drag-file-name">
                <FileText size={14} />
                <span>{tabDrag.dragging.title}</span>
              </strong>
              <div className="tab-drag-preview-meta">
                {tabDrag.dragging.target ? (
                  <span className="tab-drag-action">
                    <span>「</span>
                    <span className="tab-drag-target-name">{tabDrag.dragging.targetTitle || "移動先"}</span>
                    <span>」にタブとして結合</span>
                  </span>
                ) : !tabDrag.dragging.detach ? (
                  tabDrag.dragging.dropIndicator ? (
                    <span className="tab-drag-action">
                      <span>「</span>
                      <span className="tab-drag-target-name">{tabDrag.dragging.dropIndicator.targetTitle}</span>
                      <span>」の{tabDrag.dragging.dropIndicator.side === "left" ? "左" : "右"}に挿入</span>
                    </span>
                  ) : (
                    <span>
                      {tabs.length > 1
                        ? "元の位置（左右へドラッグして並び替え）"
                        : "ウィンドウ外へドラッグで切り離し / 結合"}
                    </span>
                  )
                ) : (
                  <span>
                    {tabDrag.dragging.checking
                      ? "移動先を確認中…"
                      : "離すと新しいウィンドウに切り離す"}
                  </span>
                )}
                <kbd>Escで取消</kbd>
              </div>
            </div>
          )}

          {metadataVisible && !detached ? (
            <Suspense fallback={<div className="empty-hint" role="status">メタデータを読み込み中…</div>}>
              <MetadataTable
                fileMenuHandlers={fileMenuHandlers}
                rootId={selectedRootId}
                notes={notes}
                onClose={() => setMetadataVisible(false)}
                onOpen={(id) => {
                  void openNoteTab(id);
                  setMetadataVisible(false);
                }}
              />
            </Suspense>
          ) : <>
          {/* Document Breadcrumb & Actions */}
          <div className="breadcrumb document-toolbar">
            <span
              id="path"
              title={
                activeTab
                  ? `${activeTab.rootName} / ${activeTab.relativePath}`
                  : "ワークスペース"
              }
            >
              {activeTab
                ? `${activeTab.rootName} / ${activeTab.relativePath}`
                : "ワークスペース"}
            </span>
            <div className="right document-actions">
              {activeTab && activeDetail && (
                <>
                  <button
                    type="button"
                    aria-label="閲覧モード"
                    title="閲覧モード"
                    className={
                      isEditing ? "mode" : "mode selected"
                    }
                    onClick={() => setTabMode(activeTab.id, "view")}
                  >
                    <Eye size={13} />
                    <span>閲覧</span>
                  </button>
                  <button
                    type="button"
                    aria-label="編集モード"
                    className={
                      isEditing ? "mode selected" : "mode"
                    }
                    disabled={!canEditActiveNote}
                    title={canEditActiveNote ? "編集モード (Cmd/Ctrl+E)" : "このフォルダは読み取り専用です"}
                    onMouseEnter={() => { if (canEditActiveNote) void loadCodeMirrorEditor(); }}
                    onFocus={() => { if (canEditActiveNote) void loadCodeMirrorEditor(); }}
                    onClick={() => setTabMode(activeTab.id, "edit")}
                  >
                    {canEditActiveNote ? <Edit3 size={13} /> : <Lock size={13} />}
                    <span>編集</span>
                  </button>
                  {(activeTab.isDirty || isEditing) && (
                    <button
                      type="button"
                      aria-label="保存"
                      title="保存 (Cmd/Ctrl+S)"
                      className="mode primary"
                      disabled={!activeTab.isDirty || !canEditActiveNote}
                      onClick={() => void saveTab(activeTab.id)}
                    >
                      <Save size={13} />
                      <span>保存</span>
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                className="icon-btn"
                id="bookmarkToggle"
                disabled={!activeTab}
                aria-pressed={isCurrentBookmarked}
                style={{
                  color: isCurrentBookmarked ? "var(--accent)" : undefined,
                }}
                aria-label={
                  isCurrentBookmarked
                    ? "ブックマークから削除"
                    : "ブックマークに追加"
                }
                title="ブックマーク"
                onClick={() => {
                  if (activeTab) void toggleBookmark(activeTab.noteId);
                }}
              >
                <Bookmark size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn toolbar-study-btn ${
                  activeTab && showOutlinePane && inspectorTab === "annotations" ? "active" : ""
                }`}
                id="toggleStudyNotes"
                disabled={!activeTab}
                aria-pressed={Boolean(activeTab) && showOutlinePane && inspectorTab === "annotations"}
                aria-label="精読メモを表示"
                title="精読メモ"
                onClick={() => {
                  if (!showOutlinePane) {
                    setShowOutlinePane(true);
                    setInspectorTab("annotations");
                  } else if (inspectorTab === "annotations") {
                    setShowOutlinePane(false);
                  } else {
                    setInspectorTab("annotations");
                  }
                }}
              >
                <Highlighter size={15} />
                {activeAnnotations.length > 0 && (
                  <span className="toolbar-mini-count">{activeAnnotations.length}</span>
                )}
              </button>
              <button
                type="button"
                className={`icon-btn ${zenMode ? "active" : ""}`}
                id="toggleZenMode"
                aria-pressed={zenMode}
                aria-label="集中リーダーモード"
                title="集中リーダーモード (Cmd/Ctrl+Shift+Enter)"
                onClick={() => setZenMode((v) => !v)}
              >
                {zenMode ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
              <button
                type="button"
                className={`icon-btn ${
                  activeTab && showOutlinePane && inspectorTab === "outline" ? "active" : ""
                }`}
                id="toggleOutline"
                disabled={!activeTab}
                aria-pressed={Boolean(activeTab) && showOutlinePane && inspectorTab === "outline"}
                aria-label="目次を表示・非表示"
                title="目次"
                onClick={() => {
                  if (!showOutlinePane) {
                    setShowOutlinePane(true);
                    setInspectorTab("outline");
                  } else if (inspectorTab === "outline") {
                    setShowOutlinePane(false);
                  } else {
                    setInspectorTab("outline");
                  }
                }}
              >
                <PanelRight size={16} />
              </button>
            </div>
          </div>

          {/* Reading / Editing + Outline Split */}
          <div className="reading">
            <div className="document-stage" ref={documentStageRef}>
              <ReadingProgressBar visible={Boolean(activeDetail) && !isEditing} />
              {zenMode && (
                <button
                  type="button"
                  id="exitZenMode"
                  className="zen-exit-pill"
                  aria-label="集中モードを終了"
                  title="集中モードを終了 (Esc / Cmd+Shift+Enter)"
                  onClick={() => setZenMode(false)}
                >
                  <Minimize2 size={13} aria-hidden="true" />
                  <span>集中モード終了</span>
                  <kbd className="kbd">Esc</kbd>
                </button>
              )}
              {!activeTab || !activeDetail ? (
                <div className="welcome-empty-stage">
                  <div className="welcome-card">
                    <div className="welcome-mark">
                      <BookOpen size={32} />
                    </div>
                    <span className="welcome-eyebrow">
                      YOUR LOCAL KNOWLEDGE SPACE
                    </span>
                    <h2>
                      {!selectedRoot && roots.length > 0
                        ? "開くフォルダを選択してください"
                        : "ノートから、次のひらめきへ。"}
                    </h2>
                    <p>
                      {!selectedRoot && roots.length > 0
                        ? "このウィンドウで参照するフォルダを選ぶか、新しいローカルフォルダを追加してください。"
                        : "Markdownのフォルダを開くだけで、すぐに読み始められます。検索も、整理も、編集も。いつものファイルを、ひとつの場所で。"}
                    </p>
                    {!selectedRoot && roots.length > 0 && (
                      <div className="welcome-root-picker" role="list" aria-label="登録済みフォルダ一覧">
                        {roots.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            role="listitem"
                            className="welcome-root-card"
                            title={r.canonical_path}
                            onClick={() => void setSelectedRootId(r.id)}
                          >
                            <Folder size={16} aria-hidden="true" />
                            <span className="welcome-root-name truncate">{r.display_name}</span>
                            <span className="welcome-root-path truncate">{r.canonical_path}</span>
                            <span className="welcome-root-count">{r.note_count}件</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="welcome-actions">
                      {notes.length > 0 && (
                        <button
                          type="button"
                          className="primary-btn"
                          onClick={() => setQuickOpenVisible(true)}
                        >
                          <Search size={16} />
                          <span>ノートを開く (⌘K)</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className={notes.length > 0 ? "secondary-btn" : "primary-btn"}
                        onClick={() => setFolderModalVisible(true)}
                      >
                        <FolderPlus size={16} />
                        <span>フォルダを開く</span>
                      </button>
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => void addSampleFixtures()}
                      >
                        <Sparkles size={16} />
                        <span>サンプルで試す</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {activeTab.hasExternalUpdate && (
                    <div className="external-update-alert">
                      <AlertTriangle size={15} />
                      <span>
                        このファイルは外部エディタ（VS Code /
                        AIエージェント）によって更新されました。
                      </span>
                      <button
                        type="button"
                        className="secondary-btn mini"
                        onClick={() => void reloadTabFromDisk(activeTab.id)}
                      >
                        最新の内容で再読込
                      </button>
                    </div>
                  )}

                  {isEditing && (
                    <Suspense fallback={<div className="empty-hint" role="status">エディタを読み込み中…</div>}>
                      <CodeMirrorEditor
                        value={activeTab.draftContent}
                        readOnly={!canEditActiveNote}
                        theme={theme}
                        targetLine={activeTab.targetLine}
                        onChange={(val) => updateTabDraft(activeTab.id, val)}
                        onSaveShortcut={() => void saveTab(activeTab.id)}
                      />
                    </Suspense>
                  )}
                </>
              )}
              <TabMarkdownViews
                tabs={tabs}
                details={noteDetails}
                activeViewId={activeDetail && !isEditing ? activeTabId : null}
                foldCommand={foldCommand}
                onActiveHeadingChange={showOutlinePane ? setViewerActiveOutlineHeading : undefined}
                onAnnotationSelect={handleAnnotationSelect}
                onAnnotationCreated={handleAnnotationCreated}
                onUnresolvedAnnotationsChange={handleUnresolvedAnnotationsChange}
                onFoldSummaryChange={setViewerFoldSummary}
                onReadingProgressChange={setViewerReadingProgress}
              />
              <DocumentFind
                stage={documentStageRef}
                tabId={activeDetail ? activeTabId : null}
                editing={isEditing}
                content={activeTab?.draftContent}
              />
            </div>

            {activeTab && activeDetail && (
              <aside
                className={`outline right-inspector ${
                  showOutlinePane ? "" : "hidden"
                }`}
                id="outline"
              >
                <div
                  className="inspector-tabs"
                  role="tablist"
                  aria-label="インスペクタ切替"
                  onKeyDown={(e) => {
                    if (
                      e.key !== "ArrowLeft" &&
                      e.key !== "ArrowRight" &&
                      e.key !== "Home" &&
                      e.key !== "End"
                    ) {
                      return;
                    }
                    e.preventDefault();
                    const nextTab =
                      e.key === "Home"
                        ? "outline"
                        : e.key === "End"
                          ? "annotations"
                          : inspectorTab === "outline"
                            ? "annotations"
                            : "outline";
                    setInspectorTab(nextTab);
                    document.getElementById(`inspector-tab-${nextTab}`)?.focus();
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    id="inspector-tab-outline"
                    className="inspector-tab"
                    aria-selected={inspectorTab === "outline"}
                    tabIndex={inspectorTab === "outline" ? 0 : -1}
                    onClick={() => setInspectorTab("outline")}
                  >
                    <ListTree size={13} aria-hidden="true" />
                    <span>目次</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="inspector-tab-annotations"
                    className="inspector-tab"
                    aria-selected={inspectorTab === "annotations"}
                    tabIndex={inspectorTab === "annotations" ? 0 : -1}
                    onClick={() => setInspectorTab("annotations")}
                  >
                    <Highlighter size={13} aria-hidden="true" />
                    <span>精読メモ</span>
                    {activeAnnotations.length > 0 && (
                      <span className="inspector-tab-count">{activeAnnotations.length}</span>
                    )}
                  </button>
                </div>

                <div
                  className="inspector-tabpanel"
                  role="tabpanel"
                  id="inspector-panel-outline"
                  aria-labelledby="inspector-tab-outline"
                  hidden={inspectorTab !== "outline"}
                >
                  <div className="inspector-block">
                    <div className="inspector-header">
                      <ListTree size={14} />
                      <span>このノートの目次 ({activeDetail.sections.length})</span>
                    </div>
                    {activeDocStats && (
                      <div className="outline-progress-meta">
                        <span>{activeDocStats.readingLabel}</span>
                        <OutlineReadingProgressPct visible={!isEditing} />
                      </div>
                    )}
                    <OutlineFoldControls
                      visible={!isEditing}
                      onFoldCommand={dispatchFoldCommand}
                    />
                    <OutlineSectionList
                      sections={activeDetail.sections}
                      onSelectSection={handleOutlineSelect}
                    />
                  </div>

                  <div className="inspector-block">
                    <div className="inspector-header">
                      <Tag size={14} />
                      <span>タグ</span>
                    </div>
                    <div className="note-categories-list">
                      {activeDetail.note.categories.map((c) => (
                        <span key={c.id} className={`cat-chip kind-${c.kind}`} title={c.name}>
                          <span>{c.name}</span>
                          {c.kind === "virtual" && (
                            <button
                              type="button"
                              className="chip-remove-x"
                              onClick={() =>
                                void removeVirtualCategoryFromNote(
                                  activeTab.noteId,
                                  c.id
                                )
                              }
                              title="仮想カテゴリーを削除"
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                    <form
                      className="virtual-cat-form"
                      onSubmit={handleAddVirtualCat}
                    >
                      <input
                        type="text"
                        className="mini-input"
                        placeholder="タグを追加…"
                        value={newVirtualCat}
                        onChange={(e) => setNewVirtualCat(e.target.value)}
                      />
                      <button type="submit" className="mini-add-btn" title="追加">
                        <Plus size={14} />
                      </button>
                    </form>
                  </div>

                  {relatedNotes.length > 0 && (
                    <div className="inspector-block">
                      <div className="inspector-header">
                        <Sparkles size={14} />
                        <span>関連ノート</span>
                      </div>
                      <div className="related-notes-list">
                        {relatedNotes.map((rn) => (
                          <button
                            key={rn.id}
                            type="button"
                            className="related-note-btn"
                            {...fileMenuHandlers(rn, rn.id)}
                            onClick={() => void openNoteTab(rn.id)}
                          >
                            <span className="truncate">{rn.title}</span>
                            <span className="related-sub truncate">
                              {rn.root_name}/{rn.relative_path}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div
                  className="inspector-tabpanel inspector-tabpanel-annotations"
                  role="tabpanel"
                  id="inspector-panel-annotations"
                  aria-labelledby="inspector-tab-annotations"
                  hidden={inspectorTab !== "annotations"}
                >
                  <AnnotationInspector
                    noteId={activeTab.noteId}
                    title={activeDetail.note.title}
                    relativePath={activeDetail.note.relative_path}
                    annotations={activeAnnotations}
                    readingStatus={activeReadingStatus}
                    activeAnnotationId={activeAnnotationId}
                    unresolvedIds={activeUnresolvedSet}
                    onSetReadingStatus={handleSetActiveReadingStatus}
                    onSelectAnnotation={handleSelectActiveAnnotation}
                    onJumpToAnnotation={handleJumpToActiveAnnotation}
                    onUpdateAnnotation={updateAnnotation}
                    onDeleteAnnotation={handleDeleteActiveAnnotation}
                  />
                </div>
              </aside>
            )}
          </div>
          </>}
        </main>
      </div>

      {/* Bottom Status Bar */}
      <footer className="status bottom-status-bar">
        <span className={`dot ${isSyncing ? "syncing" : ""}`} />
        {(() => {
          const statusText = loadingRootId
            ? `「${roots.find(root => root.id === loadingRootId)?.display_name ?? "フォルダ"}」を開いています…`
            : statusMessage || "ローカルファイルと同期済み";
          return (
            <span className="status-message" title={statusText}>
              {statusText}
            </span>
          );
        })()}
        <span className="spacer" />
        {activeTab && activeDetail && !canEditActiveNote && (
          <>
            <span className="status-badge">
              <Lock size={10} aria-hidden="true" />
              読取専用
            </span>
            <span className="status-sep">·</span>
          </>
        )}
        {activeDocStats && (
          <>
            <span className="status-stats">
              {activeDocStats.chars.toLocaleString()} 文字 · {activeDocStats.lines.toLocaleString()} 行 ·{" "}
              {activeDocStats.readingLabel}
            </span>
            <span className="status-sep">·</span>
          </>
        )}
        <ReadingProgressStatus visible={Boolean(activeTab && activeDetail && !isEditing)} />
        <span
          id="statusNote"
          title={activeTab ? activeTab.relativePath : "Markdown"}
        >
          {activeTab ? activeTab.relativePath : "Markdown"}
        </span>
        <span className="status-sep">·</span>
        <span className="status-encoding">UTF-8</span>
      </footer>

      {/* Modals */}
      <QuickOpenModal fileMenuHandlers={fileMenuHandlers} />
      {fileMenu && <FileContextMenu
        target={fileMenu}
        onDismiss={dismissFileMenu}
        groups={[
          fileMenu.folderPath !== undefined ? [
            {
              label: "このフォルダ配下を展開",
              run: () => fileTreeExplorerRef.current?.expandSubtree(fileMenu.folderPath!),
            },
            {
              label: "このフォルダ配下を折りたたむ",
              run: () => fileTreeExplorerRef.current?.collapseSubtree(fileMenu.folderPath!),
            },
          ] : menuTab ? [
            { label: "タブを閉じる", disabled: closingTabs, run: () => closeTab(menuTab.id) },
            { label: "他のタブを閉じる", disabled: closingTabs || tabs.length < 2, run: () => void handleCloseTabs(tabs.filter(tab => tab.id !== menuTab.id).map(tab => tab.id)) },
            { label: "右側のタブを閉じる", disabled: closingTabs || menuTabIndex === tabs.length - 1, run: () => void handleCloseTabs(tabs.slice(menuTabIndex + 1).map(tab => tab.id)) },
            { label: "すべてのタブを閉じる", disabled: closingTabs, run: () => void handleCloseTabs() },
          ] : [
            { label: "ノートを開く", run: () => {
              setQuickOpenVisible(false);
              setMetadataVisible(false);
              void openNoteTab(fileMenu.noteId);
            } },
          ],
          [
            { label: "絶対パスをコピー", disabled: !fileMenu.file.absolute_path, run: () => void copyPath(fileMenu.file.absolute_path, "絶対パス") },
            { label: "相対パスをコピー", disabled: !fileMenu.file.relative_path, run: () => void copyPath(fileMenu.file.relative_path, "相対パス") },
          ],
          ...(menuTab ? [[
            ...otherWindows.map((win) => {
              const cleanedTitle = win.title
                .replace(/ — Viewer & Knowledge Engine$/, "")
                .replace(/ — FastMarkdown$/, "")
                .trim();
              const label =
                win.label === "main" && (!cleanedTitle || cleanedTitle === "FastMarkdown")
                  ? "メインウィンドウに結合"
                  : `「${cleanedTitle || "メインウィンドウ"}」に結合`;
              return {
                label,
                run: () => void detachTab(menuTab.id, win.label),
              };
            }),
            { label: "別ウィンドウに移動", disabled: !isTauriRuntime(), run: () => void detachTab(menuTab.id) },
          ]] : []),
        ]}
      /> }
      <FolderManagerModal />
      <AgentMcpModal />
      <ConflictResolutionModal />
    </div>
  );
};
