import { create } from "zustand";
import { api, isTauriRuntime } from "./api";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { confirm } from "@tauri-apps/plugin-dialog";
import type {
  CategoryInfo,
  ConflictPayload,
  CreateAnnotationInput,
  CreateRootInput,
  ErrorPayload,
  NoteAnnotation,
  NoteDetail,
  NoteReadingState,
  NoteSummary,
  ReadingStatus,
  RootFolder,
  SearchHit,
  SyncReport,
  SystemInfo,
  TabItem,
  UpdateAnnotationInput,
  UpdateRootInput,
} from "./types";

interface ConflictModalState {
  tabId: string;
  noteId: string;
  title: string;
  relativePath: string;
  draftContent: string;
  conflict: ConflictPayload;
}

interface PersistedTabsPayload {
  activeNoteId: string | null;
  items: Array<{
    noteId: string;
    scrollTop: number;
  }>;
}

interface AppStoreState {
  initialized: boolean;
  loadingRootId: string | null;
  initializing: boolean;
  roots: RootFolder[];
  categories: CategoryInfo[];
  notes: NoteSummary[];
  selectedRootId: string | null;
  selectedCategory: string | null;
  sortBy: "mtime" | "title" | "path";
  sidebarTab: "files" | "search" | "bookmarks" | "settings" | "categories" | "annotations";
  bookmarks: string[];

  annotationsByNote: Record<string, NoteAnnotation[]>;
  allAnnotations: NoteAnnotation[];
  readingStates: Record<string, ReadingStatus>;
  activeAnnotationId: string | null;

  searchQuery: string;
  searchResults: SearchHit[];
  searchMeta: {
    total: number;
    elapsedMs: number;
    strategy: string;
  } | null;
  isSearching: boolean;

  tabs: TabItem[];
  activeTabId: string | null;
  noteDetails: Record<string, NoteDetail>;
  relatedNotes: NoteSummary[];

  lastSyncReport: SyncReport | null;
  isSyncing: boolean;
  statusMessage: string | null;
  errorBanner: string | null;

  quickOpenVisible: boolean;
  folderModalVisible: boolean;
  mcpModalVisible: boolean;
  conflictModal: ConflictModalState | null;
  systemInfo: SystemInfo | null;

  initialize: () => Promise<void>;
  refreshAll: () => Promise<void>;
  setSelectedRootId: (rootId: string | null) => Promise<boolean>;
  setSelectedCategory: (category: string | null) => Promise<void>;
  setSortBy: (sort: "mtime" | "title" | "path") => Promise<void>;
  setSidebarTab: (tab: "files" | "search" | "bookmarks" | "settings" | "categories" | "annotations") => void;
  toggleBookmark: (noteId: string) => Promise<void>;
  setBookmarks: (bookmarks: string[]) => void;

  loadNoteAnnotations: (noteId: string) => Promise<void>;
  loadAllAnnotations: () => Promise<void>;
  loadReadingStates: () => Promise<void>;
  applyReadingStateUpdate: (item: NoteReadingState & { root_id?: string | null }) => void;
  createAnnotation: (input: CreateAnnotationInput) => Promise<NoteAnnotation | null>;
  updateAnnotation: (input: UpdateAnnotationInput) => Promise<NoteAnnotation | null>;
  deleteAnnotation: (annotationId: string, noteId: string) => Promise<void>;
  setNoteReadingStatus: (noteId: string, status: ReadingStatus) => Promise<void>;
  setActiveAnnotationId: (id: string | null) => void;

  setSearchQuery: (q: string) => void;
  executeSearch: (overrideQuery?: string) => Promise<void>;

  openNoteTab: (
    noteId: string,
    options?: {
      line?: number | null;
      heading?: string | null;
      annotationId?: string | null;
      switchRootIfNeeded?: boolean;
    }
  ) => Promise<void>;
  setActiveTab: (tabId: string) => Promise<void>;
  closeTab: (tabId: string) => void;
  closeTabs: (tabIds?: string[]) => Promise<void>;
  detachTab: (tabId: string, targetWindow?: string) => Promise<void>;
  receiveTab: () => Promise<void>;
  reorderTab: (tabId: string, beforeId: string | null) => boolean;
  setTabMode: (tabId: string, mode: "view" | "edit") => void;
  updateTabDraft: (tabId: string, content: string) => void;
  updateTabScroll: (tabId: string, scrollTop: number) => void;
  jumpToTabTarget: (
    tabId: string,
    target: { line?: number | null; heading?: string | null; annotationId?: string | null }
  ) => void;
  clearTabJumpTarget: (tabId: string) => void;
  reloadTabFromDisk: (tabId: string) => Promise<void>;
  saveTab: (tabId: string, force?: boolean) => Promise<boolean>;
  saveTabAs: (tabId: string, newRelativePath: string) => Promise<boolean>;

  addRootFolder: (
    input: CreateRootInput,
    options?: { openInNewWindow?: boolean }
  ) => Promise<boolean>;
  addSampleFixtures: (options?: { openInNewWindow?: boolean }) => Promise<void>;
  applyRootSettings: (root: RootFolder) => void;
  updateRootFolder: (input: UpdateRootInput) => Promise<void>;
  removeRootFolder: (rootId: string) => Promise<void>;
  triggerSync: (rootId?: string) => Promise<void>;

  addVirtualCategoryToNote: (noteId: string, name: string) => Promise<void>;
  removeVirtualCategoryFromNote: (
    noteId: string,
    categoryIdOrName: string
  ) => Promise<void>;

  handleExternalUpdateEvent: (
    report?: SyncReport | null,
    changedPaths?: string[],
    affectedRootIds?: string[],
    sourceWindow?: string
  ) => Promise<void>;
  handleRootsChanged: (payload: {
    action?: string;
    root_id?: string;
    source_window?: string;
  }) => Promise<void>;

  setQuickOpenVisible: (v: boolean) => void;
  setFolderModalVisible: (v: boolean) => void;
  setMcpModalVisible: (v: boolean) => void;
  dismissConflictModal: () => void;
  clearErrorBanner: () => void;
}

const urlParams = new URLSearchParams(window.location.search);
const detachedWindow = urlParams.get("noteWindow");
const initialRootIdParam = urlParams.get("rootId");
const chooseFolderParam = urlParams.get("chooseFolder") === "1";
const NOTES_PAGE_SIZE = 2000;
async function listWorkspaceNotes(rootId: string, sort: AppStoreState["sortBy"], current: () => boolean) {
  const notes: NoteSummary[] = [];
  for (let offset = 0; current(); offset += NOTES_PAGE_SIZE) {
    const page = await api.listNotes({ root_id: rootId, sort, offset, limit: NOTES_PAGE_SIZE });
    notes.push(...page);
    if (page.length < NOTES_PAGE_SIZE) break;
  }
  return notes;
}

let scrollPersistTimer: ReturnType<typeof setTimeout> | undefined;
let searchSeq = 0;
let refreshSeq = 0;
let tabWrite = Promise.resolve();
let rootSwitchSeq = 0;
let cachedWindowLabel: string | null = null;
const transferringTabs = new Set<string>();
// Keep each open window's session when another window visits the same folder.
const windowTabSessions = new Map<string, string>();
const liveScrollTops = new Map<string, number>();

function getCurrentWindowLabel(): string | null {
  if (cachedWindowLabel) return cachedWindowLabel;
  if (!isTauriRuntime()) return null;
  try {
    cachedWindowLabel = getCurrentWindow().label;
  } catch {
    cachedWindowLabel = null;
  }
  return cachedWindowLabel;
}

function getTabsStorageKey(rootId: string | null): string | null {
  if (detachedWindow) return `open_tabs_v1_${detachedWindow}`;
  return rootId ? `open_tabs_root_v1_${rootId}` : null;
}

export function getLiveScrollTop(tabId: string): number | undefined {
  return liveScrollTops.get(tabId);
}

function extractErrorMessage(err: unknown): ErrorPayload {
  if (err && typeof err === "object" && "code" in err && "message" in err) {
    return err as ErrorPayload;
  }
  if (err instanceof Error) {
    return { code: "ERROR", message: err.message };
  }
  return { code: "ERROR", message: String(err) };
}

function annotationsEqual(a: NoteAnnotation[], b: NoteAnnotation[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.updated_at !== y.updated_at ||
      x.kind !== y.kind ||
      x.quote !== y.quote ||
      x.comment !== y.comment ||
      x.resolved !== y.resolved ||
      x.heading !== y.heading ||
      x.start_line !== y.start_line ||
      x.start_offset !== y.start_offset ||
      x.end_offset !== y.end_offset
    ) {
      return false;
    }
  }
  return true;
}

function readingStatesEqual(
  a: Record<string, ReadingStatus>,
  b: Record<string, ReadingStatus>
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export function canEditNote(detail: NoteDetail | null | undefined, roots: RootFolder[]): boolean {
  if (!detail) return false;
  const root = roots.find((item) => item.id === detail.note.root_id);
  return Boolean(root && !root.read_only);
}

async function persistTabsToBackend(
  tabs: TabItem[],
  activeTabId: string | null,
  rootId: string | null
) {
  const storageKey = getTabsStorageKey(rootId);
  if (!storageKey) return;
  try {
    const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
    const payload: PersistedTabsPayload = {
      activeNoteId: activeTab ? activeTab.noteId : null,
      items: tabs.map((t) => ({
        noteId: t.noteId,
        scrollTop: liveScrollTops.get(t.id) ?? t.scrollTop,
      })),
    };
    const json = JSON.stringify(payload);
    if (!detachedWindow) windowTabSessions.set(storageKey, json);
    tabWrite = tabWrite.then(() => api.setUiState(storageKey, json)).catch(() => {});
    await tabWrite;
  } catch {
    // Non-fatal if persistence fails
  }
}

export async function flushPendingTabPersistence(): Promise<void> {
  clearTimeout(scrollPersistTimer);
  scrollPersistTimer = undefined;
  const { tabs, activeTabId, selectedRootId } = useAppStore.getState();
  await persistTabsToBackend(tabs, activeTabId, selectedRootId);
}

function buildReadingStatesMap(
  list: NoteReadingState[] | unknown
): Record<string, ReadingStatus> {
  const next: Record<string, ReadingStatus> = {};
  if (Array.isArray(list)) {
    for (const item of list) {
      if (item?.note_id && item?.status) {
        next[item.note_id] = item.status;
      }
    }
  }
  return next;
}

function groupAnnotationsByNote(
  allAnnotations: NoteAnnotation[]
): Record<string, NoteAnnotation[]> {
  const map: Record<string, NoteAnnotation[]> = {};
  for (const ann of allAnnotations) {
    if (!map[ann.note_id]) {
      map[ann.note_id] = [];
    }
    map[ann.note_id].push(ann);
  }
  for (const list of Object.values(map)) {
    list.sort((a, b) => a.start_offset - b.start_offset || a.created_at - b.created_at);
  }
  return map;
}

async function readSavedTabs(
  savedTabsJson: string | null,
  allowedNoteIds?: Set<string>
): Promise<{
  tabs: TabItem[];
  details: Record<string, NoteDetail>;
  activeTabId: string | null;
} | null> {
  if (!savedTabsJson) return null;
  try {
    const parsed = JSON.parse(savedTabsJson) as PersistedTabsPayload;
    const validItems = (parsed.items ?? []).filter((item) =>
      allowedNoteIds ? allowedNoteIds.has(item.noteId) : true
    );
    if (validItems.length === 0) return null;
    const settled = await Promise.allSettled(
      validItems.map((item) => api.readNote(item.noteId))
    );
    const restoredTabs: TabItem[] = [];
    const restoredDetails: Record<string, NoteDetail> = {};
    const seenNoteIds = new Set<string>();
    settled.forEach((result, idx) => {
      if (result.status !== "fulfilled") return;
      const detail = result.value;
      const item = validItems[idx];
      if (seenNoteIds.has(item.noteId)) return;
      seenNoteIds.add(item.noteId);
      const tabId = `tab-${item.noteId}`;
      const scroll = item.scrollTop > 0 ? item.scrollTop : 0;
      restoredDetails[item.noteId] = detail;
      restoredTabs.push({
        id: tabId,
        noteId: item.noteId,
        title: detail.note.title,
        relativePath: detail.note.relative_path,
        rootName: detail.note.root_name,
        mode: "view",
        draftContent: detail.content,
        expectedHash: detail.note.content_hash,
        isDirty: false,
        scrollTop: scroll,
        targetLine: null,
        targetHeading: null,
        targetAnnotationId: null,
        hasExternalUpdate: false,
      });
    });
    if (restoredTabs.length === 0) return null;
    const targetTab =
      restoredTabs.find((t) => t.noteId === parsed.activeNoteId) ??
      restoredTabs[0];
    return {
      tabs: restoredTabs,
      details: restoredDetails,
      activeTabId: targetTab.id,
    };
  } catch {
    return null;
  }
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  initialized: false,
  loadingRootId: null,
  initializing: false,
  roots: [],
  categories: [],
  notes: [],
  selectedRootId: null,
  selectedCategory: null,
  sortBy: "path",
  sidebarTab: "files",
  bookmarks: [],

  annotationsByNote: {},
  allAnnotations: [],
  readingStates: {},
  activeAnnotationId: null,

  searchQuery: "",
  searchResults: [],
  searchMeta: null,
  isSearching: false,

  tabs: [],
  activeTabId: null,
  noteDetails: {},
  relatedNotes: [],

  lastSyncReport: null,
  isSyncing: false,
  statusMessage: "Ready",
  errorBanner: null,

  quickOpenVisible: false,
  folderModalVisible: false,
  mcpModalVisible: false,
  conflictModal: null,
  systemInfo: null,

  initialize: async () => {
    if (get().initialized || get().initializing) return;
    set({ initializing: true });
    try {
      if (detachedWindow) {
        const storageKey = getTabsStorageKey(null);
        const [roots, transfer, savedTabsJson] = await Promise.all([
          api.listRoots(),
          api.getWindowTransfer(),
          storageKey ? api.getUiState(storageKey).catch(() => null) : Promise.resolve(null),
        ]);
        set({
          initialized: true,
          roots,
          statusMessage: `登録フォルダ ${roots.length}件`,
        });

        if (transfer) {
          await get().openNoteTab(transfer.noteId);
          const detail = get().noteDetails[transfer.noteId];
          if (!detail) throw new Error("移動先でノートを読み込めませんでした。元のタブは保持されています。");
          set({
            tabs: [{
              ...transfer,
              mode: canEditNote(detail, get().roots) ? transfer.mode : "view",
              targetAnnotationId: transfer.targetAnnotationId ?? null,
              hasExternalUpdate: transfer.hasExternalUpdate || detail.note.content_hash !== transfer.expectedHash,
            }],
            activeTabId: transfer.id,
          });
          await persistTabsToBackend(get().tabs, transfer.id, null);
          await api.completeWindowTransfer();
          void get().loadNoteAnnotations(transfer.noteId);
          void get().loadReadingStates();
          return;
        }

        const restored = await readSavedTabs(savedTabsJson);
        if (restored) {
          set((state) => ({
            noteDetails: { ...state.noteDetails, ...restored.details },
            tabs: restored.tabs,
            activeTabId: restored.activeTabId,
          }));
          const activeTab = restored.tabs.find((t) => t.id === restored.activeTabId);
          if (activeTab) {
            void get().loadNoteAnnotations(activeTab.noteId);
          }
          void get().loadReadingStates();
          return;
        }

        const fallbackNotes = await api.listNotes({ sort: "mtime", limit: 1 }).catch(() => []);
        if (fallbackNotes.length > 0) {
          await get().openNoteTab(fallbackNotes[0].id);
        }
        void get().loadReadingStates();
        return;
      }

      const [roots, sysInfo, savedBookmarksJson, lastRootId] = await Promise.all([
        api.listRoots(),
        api.getSystemInfo().catch(() => null),
        api.getUiState("bookmarks_v1").catch(() => null),
        api.getUiState("last_selected_root_v1").catch(() => null),
      ]);

      let resolvedRootId: string | null = null;
      if (!chooseFolderParam) {
        if (initialRootIdParam && roots.some((r) => r.id === initialRootIdParam)) {
          resolvedRootId = initialRootIdParam;
        } else if (lastRootId && roots.some((r) => r.id === lastRootId)) {
          resolvedRootId = lastRootId;
        } else if (roots.length > 0) {
          resolvedRootId = roots[0].id;
        }
      }

      let initialBookmarks: string[] = [];
      if (savedBookmarksJson) {
        try {
          const parsed = JSON.parse(savedBookmarksJson);
          if (Array.isArray(parsed)) initialBookmarks = parsed.map(String);
        } catch {
          // ignore
        }
      }

      set({ roots, bookmarks: initialBookmarks, systemInfo: sysInfo });
      if (resolvedRootId) {
        const opened = await get().setSelectedRootId(resolvedRootId);
        const firstNote = get().notes[0];
        if (opened && !savedBookmarksJson && firstNote) {
          const bookmarks = await api.toggleBookmark(firstNote.id, true);
          if (Array.isArray(bookmarks)) set({ bookmarks });
        }
      } else {
        await api.setWindowRoot(null, "新しいウィンドウ — FastMarkdown").catch(() => {});
        set({ statusMessage: roots.length ? "フォルダを選択してください" : "フォルダが登録されていません" });
      }
      set({ initialized: true });
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ initialized: true, errorBanner: payload.message });
    } finally {
      set({ initializing: false });
    }
  },

  refreshAll: async () => {
    const { selectedRootId, sortBy } = get();
    const seq = ++refreshSeq;
    const current = () => seq === refreshSeq && get().selectedRootId === selectedRootId;
    if (!selectedRootId && !detachedWindow) {
      const roots = await api.listRoots();
      if (current()) set({ roots });
      return;
    }
    const [roots, categories, notes] = await Promise.all([
      api.listRoots(),
      api.listCategories(selectedRootId ?? undefined),
      selectedRootId ? listWorkspaceNotes(selectedRootId, sortBy, current)
        : api.listNotes({ sort: sortBy, limit: 20_000 }),
    ]);
    if (!current()) return;
    set({ roots, categories, notes });

    await get().executeSearch();
    void get().loadAllAnnotations();
    void get().loadReadingStates();
    const activeTab = get().tabs.find((t) => t.id === get().activeTabId);
    if (activeTab) {
      void get().loadNoteAnnotations(activeTab.noteId);
    }
  },

  setSelectedRootId: async (rootId) => {
    const reqSeq = ++rootSwitchSeq;
    const current = () => reqSeq === rootSwitchSeq;
    const prevRootId = get().selectedRootId;
    set({ loadingRootId: null });
    if (rootId === prevRootId) return true;
    const dirty = new Map(get().tabs.filter(t => t.isDirty).map(t => [t.id, t.draftContent]));
    try {
      if (dirty.size && !await confirm(
        `未保存の変更があるタブが ${dirty.size} 件あります。変更を破棄してフォルダを切り替えますか？`,
        { title: "フォルダの切り替え", kind: "warning" }
      )) return false;
      if (!current()) return false;

      set({ loadingRootId: rootId });
      const storageKey = getTabsStorageKey(rootId);
      const [notes, categories, readingStates, annotations, saved] = await Promise.all([
        rootId ? listWorkspaceNotes(rootId, get().sortBy, current) : [],
        rootId ? api.listCategories(rootId) : [],
        rootId ? api.listReadingStates(rootId).catch(() => []) : [],
        rootId ? api.listAnnotations({ root_id: rootId, limit: 1000 }).catch(() => []) : [],
        storageKey ? windowTabSessions.get(storageKey) ?? api.getUiState(storageKey) : null,
      ]);
      if (!current()) return false;
      const legacy = rootId && saved == null ? await api.getUiState("open_tabs_v1").catch(() => null) : null;
      const restored = await readSavedTabs(saved ?? legacy, new Set(notes.map(n => n.id)));
      if (!current()) return false;
      if (rootId && !get().roots.some(root => root.id === rootId)) return false;
      if (get().tabs.some(t => t.isDirty && dirty.get(t.id) !== t.draftContent)) {
        set({ errorBanner: "切り替え中に下書きが変更されました。編集内容を確認して、もう一度切り替えてください。" });
        return false;
      }
      // Commit the entire workspace together, after loading and checking live drafts.
      clearTimeout(scrollPersistTimer);
      if (prevRootId) void persistTabsToBackend(get().tabs, get().activeTabId, prevRootId);
      liveScrollTops.clear();
      ++refreshSeq;
      ++searchSeq;
      const root = get().roots.find(r => r.id === rootId);
      const nextAnnotations = Array.isArray(annotations) ? annotations : [];
      set({
        selectedRootId: rootId, selectedCategory: null,
        tabs: restored?.tabs ?? [], activeTabId: restored?.activeTabId ?? null,
        noteDetails: restored?.details ?? {}, categories, notes,
        relatedNotes: [], activeAnnotationId: null, conflictModal: null,
        searchResults: [], searchMeta: null, isSearching: false,
        allAnnotations: nextAnnotations, annotationsByNote: groupAnnotationsByNote(nextAnnotations),
        readingStates: buildReadingStatesMap(readingStates),
        statusMessage: root ? `${root.display_name} · ノート ${notes.length}件` : "フォルダを選択してください",
      });
      void api.setWindowRoot(rootId, `${root?.display_name ?? "新しいウィンドウ"} — FastMarkdown`).catch(() => {});
      if (!rootId) return true;
      void api.setUiState("last_selected_root_v1", rootId).catch(() => {});
      void get().executeSearch();
      if (restored) {
        const active = restored.tabs.find(t => t.id === restored.activeTabId)!;
        void get().loadNoteAnnotations(active.noteId);
        void api.getRelatedNotes(active.noteId, 6, true).then(relatedNotes => {
          if (get().activeTabId === active.id) set({ relatedNotes });
        }).catch(() => {});
      } else if (notes.length && !saved) {
        await get().openNoteTab(notes[0].id);
      }
      return current();
    } catch (err) {
      if (current()) set({ errorBanner: extractErrorMessage(err).message });
      return false;
    } finally {
      if (current()) set({ loadingRootId: null });
    }
  },

  setSelectedCategory: async (category) => {
    set({ selectedCategory: category });
    await get().executeSearch();
  },

  setSortBy: async (sort) => {
    set({ sortBy: sort });
  },

  setSidebarTab: (tab) => set({ sidebarTab: tab }),

  toggleBookmark: async (noteId) => {
    try {
      const result = await api.toggleBookmark(noteId);
      if (Array.isArray(result)) {
        set({ bookmarks: result });
        return;
      }
    } catch (err) {
      set({ errorBanner: extractErrorMessage(err).message });
    }
  },

  setBookmarks: (bookmarks) => set({ bookmarks }),

  loadNoteAnnotations: async (noteId) => {
    try {
      const items = await api.listAnnotations({ note_id: noteId, limit: 1000 });
      if (!Array.isArray(items) || !get().tabs.some(t => t.noteId === noteId)) return;
      const existing = get().annotationsByNote[noteId];
      if (existing && annotationsEqual(existing, items)) return;
      set((state) => ({
        annotationsByNote: { ...state.annotationsByNote, [noteId]: items },
      }));
    } catch {
      // Non-fatal
    }
  },

  loadAllAnnotations: async () => {
    const selectedRootId = get().selectedRootId;
    if (!detachedWindow && !selectedRootId) {
      if (get().allAnnotations.length > 0) set({ allAnnotations: [] });
      return;
    }
    try {
      const items = await api.listAnnotations({
        root_id: selectedRootId ?? undefined,
        limit: 1000,
      });
      if (!Array.isArray(items) || get().selectedRootId !== selectedRootId) return;
      if (annotationsEqual(get().allAnnotations, items)) return;
      set({ allAnnotations: items });
    } catch {
      // Non-fatal
    }
  },

  loadReadingStates: async () => {
    const selectedRootId = get().selectedRootId;
    if (!detachedWindow && !selectedRootId) {
      if (Object.keys(get().readingStates).length > 0) set({ readingStates: {} });
      return;
    }
    try {
      const states = await api.listReadingStates(selectedRootId ?? undefined);
      if (!Array.isArray(states) || get().selectedRootId !== selectedRootId) return;
      const next = buildReadingStatesMap(states);
      if (readingStatesEqual(get().readingStates, next)) return;
      set({ readingStates: next });
    } catch {
      // Non-fatal
    }
  },

  applyReadingStateUpdate: (item) => {
    if (!item?.note_id || !item?.status) return;
    const { selectedRootId, tabs, readingStates } = get();
    const matchesRoot =
      detachedWindow ||
      !item.root_id ||
      item.root_id === selectedRootId ||
      tabs.some((t) => t.noteId === item.note_id);
    if (!matchesRoot) return;
    if (readingStates[item.note_id] === item.status) return;
    set((state) => ({
      readingStates: {
        ...state.readingStates,
        [item.note_id]: item.status,
      },
    }));
  },

  createAnnotation: async (input) => {
    try {
      const created = await api.createAnnotation(input);
      if (!created) return null;
      set((state) => {
        const existing = state.annotationsByNote[created.note_id] ?? [];
        const nextNoteList = [...existing, created].sort(
          (a, b) => a.start_offset - b.start_offset || a.created_at - b.created_at
        );
        const nextAll = [
          created,
          ...state.allAnnotations.filter((item) => item.id !== created.id),
        ];
        return {
          annotationsByNote: {
            ...state.annotationsByNote,
            [created.note_id]: nextNoteList,
          },
          allAnnotations: nextAll,
          activeAnnotationId: created.id,
          statusMessage: "精読メモを保存しました（元ファイルは無変更）",
        };
      });
      return created;
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
      return null;
    }
  },

  updateAnnotation: async (input) => {
    try {
      const updated = await api.updateAnnotation(input);
      if (!updated) return null;
      set((state) => {
        const existing = state.annotationsByNote[updated.note_id] ?? [];
        const hasItem = existing.some((item) => item.id === updated.id);
        const nextNoteList = hasItem
          ? existing.map((item) => (item.id === updated.id ? updated : item))
          : [...existing, updated].sort(
              (a, b) => a.start_offset - b.start_offset || a.created_at - b.created_at
            );
        const nextAll = state.allAnnotations.some((item) => item.id === updated.id)
          ? state.allAnnotations.map((item) => (item.id === updated.id ? updated : item))
          : [updated, ...state.allAnnotations];
        return {
          annotationsByNote: {
            ...state.annotationsByNote,
            [updated.note_id]: nextNoteList,
          },
          allAnnotations: nextAll,
        };
      });
      return updated;
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
      return null;
    }
  },

  deleteAnnotation: async (annotationId, noteId) => {
    try {
      await api.deleteAnnotation(annotationId);
      set((state) => {
        const nextNoteList = (state.annotationsByNote[noteId] ?? []).filter(
          (item) => item.id !== annotationId
        );
        const nextAll = state.allAnnotations.filter(
          (item) => item.id !== annotationId
        );
        return {
          annotationsByNote: {
            ...state.annotationsByNote,
            [noteId]: nextNoteList,
          },
          allAnnotations: nextAll,
          activeAnnotationId:
            state.activeAnnotationId === annotationId ? null : state.activeAnnotationId,
          statusMessage: "精読メモを削除しました",
        };
      });
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  setNoteReadingStatus: async (noteId, status) => {
    try {
      const updated = await api.setReadingState(noteId, status);
      const resolvedStatus = updated?.status ?? status;
      set((state) => ({
        readingStates: {
          ...state.readingStates,
          [noteId]: resolvedStatus,
        },
        statusMessage: "理解ステータスを更新しました（元ファイルは無変更）",
      }));
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  setActiveAnnotationId: (id) => set({ activeAnnotationId: id }),

  setSearchQuery: (q) => set({ searchQuery: q }),

  executeSearch: async (overrideQuery) => {
    const queryStr = overrideQuery !== undefined ? overrideQuery : get().searchQuery;
    const { selectedRootId, selectedCategory } = get();
    const reqId = ++searchSeq;
    if (!detachedWindow && !selectedRootId) {
      set({ searchQuery: queryStr, searchResults: [], searchMeta: null, isSearching: false });
      return;
    }
    set({ isSearching: true, searchQuery: queryStr });

    const inlineTags = [...queryStr.matchAll(/(?:^|\s)#([^\s#]+)/gu)].map((m) =>
      m[1].toLowerCase()
    );
    const cleanedQuery = queryStr.replace(/(?:^|\s)#[^\s#]+/gu, " ").trim();

    try {
      const res = await api.searchNotes({
        query: cleanedQuery,
        root_ids: selectedRootId ? [selectedRootId] : undefined,
        category: selectedCategory ?? (inlineTags[0] || undefined),
        limit: 120,
      });

      if (reqId !== searchSeq) return;

      set({
        searchResults: res.results,
        searchMeta: {
          total: res.total_matches,
          elapsedMs: res.elapsed_ms,
          strategy: res.strategy,
        },
        isSearching: false,
      });
    } catch (err) {
      if (reqId !== searchSeq) return;
      const payload = extractErrorMessage(err);
      set({ isSearching: false, errorBanner: payload.message });
    }
  },

  openNoteTab: async (noteId, options) => {
    const rootAtRequest = get().selectedRootId;
    try {
      const detail = await api.readNote(noteId);
      if (get().selectedRootId !== rootAtRequest) return;
      if (
        !detachedWindow &&
        options?.switchRootIfNeeded &&
        detail.note.root_id &&
        detail.note.root_id !== get().selectedRootId
      ) {
        const switched = await get().setSelectedRootId(detail.note.root_id);
        if (!switched) return;
      }

      const existing = get().tabs.find((t) => t.noteId === noteId);
      const targetTabId = existing ? existing.id : `tab-${noteId}`;

      set((state) => {
        const nextDetails = { ...state.noteDetails, [noteId]: detail };
        if (existing) {
          const nextTabs = state.tabs.map((t) =>
            t.id === existing.id
              ? {
                  ...t,
                  mode: canEditNote(detail, state.roots) ? t.mode : "view",
                  title: detail.note.title,
                  relativePath: detail.note.relative_path,
                  rootName: detail.note.root_name,
                  targetLine: options?.line ?? t.targetLine,
                  targetHeading: options?.heading ?? t.targetHeading,
                  targetAnnotationId:
                    options?.annotationId !== undefined
                      ? options.annotationId
                      : (t.targetAnnotationId ?? null),
                  draftContent: t.isDirty ? t.draftContent : detail.content,
                  expectedHash: t.isDirty
                    ? t.expectedHash
                    : detail.note.content_hash,
                }
              : t
          );
          void persistTabsToBackend(nextTabs, existing.id, state.selectedRootId);
          return {
            noteDetails: nextDetails,
            tabs: nextTabs,
            activeTabId: existing.id,
            activeAnnotationId:
              options?.annotationId !== undefined
                ? options.annotationId
                : state.activeTabId === existing.id
                  ? state.activeAnnotationId
                  : null,
          };
        }

        const newTab: TabItem = {
          id: targetTabId,
          noteId,
          title: detail.note.title,
          relativePath: detail.note.relative_path,
          rootName: detail.note.root_name,
          mode: "view",
          draftContent: detail.content,
          expectedHash: detail.note.content_hash,
          isDirty: false,
          scrollTop: 0,
          targetLine: options?.line ?? null,
          targetHeading: options?.heading ?? null,
          targetAnnotationId: options?.annotationId ?? null,
          hasExternalUpdate: false,
        };
        const nextTabs = [...state.tabs, newTab];
        void persistTabsToBackend(nextTabs, newTab.id, state.selectedRootId);
        return {
          noteDetails: nextDetails,
          tabs: nextTabs,
          activeTabId: newTab.id,
          activeAnnotationId: options?.annotationId ?? null,
        };
      });

      void get().loadNoteAnnotations(noteId);

      // Fetch related notes without blocking document render
      void api
        .getRelatedNotes(noteId, 6, !detachedWindow)
        .then((related) => {
          if (get().activeTabId === targetTabId) {
            set({ relatedNotes: related });
          }
        })
        .catch(() => {});
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  setActiveTab: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || get().activeTabId === tabId) return;
    set({ activeTabId: tabId, activeAnnotationId: null });
    void persistTabsToBackend(get().tabs, tabId, get().selectedRootId);
    void get().loadNoteAnnotations(tab.noteId);
    const related = await api.getRelatedNotes(tab.noteId, 6, !detachedWindow).catch(() => []);
    if (get().activeTabId === tabId) set({ relatedNotes: related });
  },

  reorderTab: (tabId, beforeId) => {
    const current = get().tabs;
    const fromIndex = current.findIndex((tab) => tab.id === tabId);
    if (fromIndex < 0 || tabId === beforeId) return false;
    const tabs = [...current];
    const [tab] = tabs.splice(fromIndex, 1);
    let insertIndex: number;
    if (beforeId === null) {
      insertIndex = tabs.length;
    } else {
      const target = tabs.findIndex((item) => item.id === beforeId);
      if (target < 0) return false;
      insertIndex = target;
    }
    if (insertIndex === fromIndex) return false;
    tabs.splice(insertIndex, 0, tab);
    set({ tabs });
    void persistTabsToBackend(tabs, get().activeTabId, get().selectedRootId);
    return true;
  },

  receiveTab: async () => {
    try {
      const tab = await api.getWindowTransfer();
      if (!tab) return;
      if (get().tabs.some(t => t.noteId === tab.noteId)) {
        throw new Error("同じノートが開かれています。移動先のタブを閉じてから再度移動してください。");
      }
      const detail = await api.readNote(tab.noteId);
      liveScrollTops.set(tab.id, tab.scrollTop);
      set((state) => ({
        tabs: [...state.tabs, {
          ...tab,
          mode: canEditNote(detail, state.roots) ? tab.mode : "view",
          targetAnnotationId: tab.targetAnnotationId ?? null,
          hasExternalUpdate: tab.hasExternalUpdate || detail.note.content_hash !== tab.expectedHash,
        }],
        activeTabId: tab.id,
        activeAnnotationId: null,
        noteDetails: { ...state.noteDetails, [tab.noteId]: detail },
      }));
      await persistTabsToBackend(get().tabs, tab.id, get().selectedRootId);
      await api.completeWindowTransfer();
      void get().loadNoteAnnotations(tab.noteId);
    } catch (error) { set({errorBanner: extractErrorMessage(error).message}); }
  },

  detachTab: async (tabId, targetWindow) => {
    const rawTab = get().tabs.find((item) => item.id === tabId);
    if (!rawTab || transferringTabs.has(tabId)) return;
    const tab: TabItem = {
      ...rawTab,
      scrollTop: liveScrollTops.get(rawTab.id) ?? rawTab.scrollTop,
    };
    transferringTabs.add(tabId);
    const label = targetWindow ?? `note-${crypto.randomUUID()}`;
    let unlisten: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      unlisten?.();
      clearTimeout(timer);
      transferringTabs.delete(tabId);
    };
    try {
      unlisten = await listen<string>("note-window-ready", ({ payload }) => {
        if (payload !== label) return;
        cleanup();
        const current = get().tabs.find((item) => item.id === tabId);
        // Keep both copies if the user continued editing during the handoff.
        if (current && current.draftContent === tab.draftContent && current.expectedHash === tab.expectedHash) {
          set({ tabs: get().tabs.map((item) => item.id === tabId ? { ...item, isDirty: false } : item) });
          get().closeTab(tabId);
        }
        set({ statusMessage: "タブを別ウィンドウで開きました" });
      });
      timer = setTimeout(() => {
        cleanup();
        void api.cancelWindowTransfer(label);
        set({ errorBanner: "新しいウィンドウの応答を確認できませんでした。元のタブは保持しています。" });
      }, 20000);
      if (targetWindow) await api.transferNoteWindow(label, tab);
      else await api.openNoteWindow(label, tab);
    } catch (error) {
      cleanup();
      set({ errorBanner: extractErrorMessage(error).message });
    }
  },

  closeTabs: async (tabIds) => {
    const snapshot = get().tabs;
    const closing = new Map(snapshot.filter(tab => !tabIds || tabIds.includes(tab.id)).map(tab => [tab.id, tab]));
    if (!closing.size) return;
    const closeAll = !tabIds;
    const title = closeAll ? "すべてを閉じる" : "タブを閉じる";
    try {
      const dirty = Array.from(closing.values()).filter(tab => tab.isDirty);
      const scope = closeAll ? "このウィンドウのすべてのタブ" : "選択された操作の対象タブ";
      if (dirty.length && !await confirm(
        `未保存の変更があるタブが ${dirty.length} 件あります。変更を破棄して、${scope}を閉じますか？`,
        { title, kind: "warning" }
      )) return;
      const latest = get().tabs;
      if ((closeAll && latest.some(tab => !closing.has(tab.id))) || latest.some(tab => {
        const original = closing.get(tab.id);
        return original && (original.draftContent !== tab.draftContent || original.isDirty !== tab.isDirty);
      })) {
        set({errorBanner: "確認中にタブが変更されたため、閉じる操作を中止しました。もう一度お試しください。"});
        return;
      }

      const remaining = latest.filter(tab => !closing.has(tab.id));
      for (const closedId of closing.keys()) liveScrollTops.delete(closedId);
      const remainingNoteIds = new Set(remaining.map(tab => tab.noteId));
      const activeId = get().activeTabId;
      const activeIndex = latest.findIndex(tab => tab.id === activeId);
      const nextActive = remaining.find(tab => tab.id === activeId)
        ?? latest.slice(0, activeIndex).reverse().find(tab => !closing.has(tab.id))
        ?? remaining[0];
      const nextActiveId = nextActive?.id ?? null;
      set((state) => {
        const prunedDetails: Record<string, NoteDetail> = {};
        for (const [noteId, detail] of Object.entries(state.noteDetails)) {
          if (remainingNoteIds.has(noteId)) prunedDetails[noteId] = detail;
        }
        return {
          tabs: remaining,
          activeTabId: nextActiveId,
          noteDetails: prunedDetails,
          ...(activeId !== nextActiveId ? { relatedNotes: [] } : {}),
        };
      });
      await persistTabsToBackend(remaining, nextActiveId, get().selectedRootId);
      if (detachedWindow && !get().tabs.length) await getCurrentWindow().close();
      if (nextActive && nextActiveId !== activeId && get().activeTabId === nextActiveId) {
        const relatedNotes = await api.getRelatedNotes(nextActive.noteId, 6, !detachedWindow).catch(() => []);
        if (get().activeTabId === nextActiveId) set({ relatedNotes });
      }
    } catch (error) {
      set({errorBanner: extractErrorMessage(error).message});
    }
  },

  closeTab: (tabId) => {
    const current = get().tabs.find((tab) => tab.id === tabId);
    if (current?.isDirty) {
      void confirm("未保存の変更を破棄してタブを閉じますか？", { title: current.title, kind: "warning" }).then((approved) => {
        if (!approved) return;
        const latest = get().tabs.find((tab) => tab.id === tabId);
        if (latest?.draftContent !== current.draftContent) return;
        set({ tabs: get().tabs.map((tab) => tab.id === tabId ? { ...tab, isDirty: false } : tab) });
        get().closeTab(tabId);
      });
      return;
    }
    set((state) => {
      const idx = state.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return state;
      const closedTab = state.tabs[idx];
      const nextTabs = state.tabs.filter((t) => t.id !== tabId);
      liveScrollTops.delete(tabId);
      let nextDetails = state.noteDetails;
      if (closedTab && !nextTabs.some((t) => t.noteId === closedTab.noteId) && closedTab.noteId in state.noteDetails) {
        const { [closedTab.noteId]: _removed, ...rest } = state.noteDetails;
        nextDetails = rest;
      }
      let nextActive = state.activeTabId;
      if (state.activeTabId === tabId) {
        if (nextTabs.length === 0) {
          nextActive = null;
        } else if (idx > 0) {
          nextActive = nextTabs[idx - 1].id;
        } else {
          nextActive = nextTabs[0].id;
        }
      }
      void persistTabsToBackend(nextTabs, nextActive, state.selectedRootId);
      if (detachedWindow && nextTabs.length === 0) {
        void getCurrentWindow().close().catch((error) => set({ errorBanner: extractErrorMessage(error).message }));
      }
      return {
        tabs: nextTabs,
        activeTabId: nextActive,
        noteDetails: nextDetails,
      };
    });
  },

  setTabMode: (tabId, mode) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === tabId && (mode === "view" || canEditNote(state.noteDetails[t.noteId], state.roots))
          ? { ...t, mode }
          : t
      ),
    }));
  },

  updateTabDraft: (tabId, content) => {
    set((state) => ({
      tabs: state.tabs.map((t) => {
        if (t.id !== tabId || !canEditNote(state.noteDetails[t.noteId], state.roots)) return t;
        const original = state.noteDetails[t.noteId]?.content ?? "";
        return {
          ...t,
          draftContent: content,
          isDirty: content !== original,
        };
      }),
    }));
  },

  updateTabScroll: (tabId, scrollTop) => {
    if (liveScrollTops.get(tabId) === scrollTop) return;
    liveScrollTops.set(tabId, scrollTop);
    clearTimeout(scrollPersistTimer);
    scrollPersistTimer = setTimeout(() => {
      const { tabs, activeTabId, selectedRootId } = get();
      void persistTabsToBackend(tabs, activeTabId, selectedRootId);
    }, 300);
  },

  jumpToTabTarget: (tabId, target) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              targetLine: target.line ?? null,
              targetHeading: target.heading ?? null,
              targetAnnotationId: target.annotationId ?? null,
            }
          : t
      ),
      ...(target.annotationId ? { activeAnnotationId: target.annotationId } : {}),
    }));
  },

  clearTabJumpTarget: (tabId) => {
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === tabId
          ? { ...t, targetLine: null, targetHeading: null, targetAnnotationId: null }
          : t
      ),
    }));
  },

  reloadTabFromDisk: async (tabId) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab) return;
    try {
      const detail = await api.readNote(tab.noteId);
      set((state) => ({
        noteDetails: { ...state.noteDetails, [tab.noteId]: detail },
        tabs: state.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                title: detail.note.title,
                draftContent: detail.content,
                expectedHash: detail.note.content_hash,
                isDirty: false,
                hasExternalUpdate: false,
              }
            : t
        ),
        conflictModal:
          state.conflictModal?.tabId === tabId ? null : state.conflictModal,
        statusMessage: `「${detail.note.title}」を最新ファイルから再読込しました`,
      }));
      await get().refreshAll();
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  saveTab: async (tabId, force = false) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || !canEditNote(get().noteDetails[tab.noteId], get().roots)) return false;

    try {
      const res = await api.saveNote({
        note_id: tab.noteId,
        content: tab.draftContent,
        expected_hash: tab.expectedHash,
        force,
      });

      const detail = await api.readNote(tab.noteId);
      set((state) => ({
        noteDetails: { ...state.noteDetails, [tab.noteId]: detail },
        tabs: state.tabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                title: res.note.title,
                expectedHash: res.content_hash,
                isDirty: t.draftContent !== tab.draftContent,
                hasExternalUpdate: detail.note.content_hash !== res.content_hash,
              }
            : t
        ),
        conflictModal: null,
        statusMessage: `保存完了: ${res.note.relative_path}`,
      }));

      await get().refreshAll();
      return true;
    } catch (err) {
      const payload = extractErrorMessage(err);
      if (payload.code === "CONFLICT" && payload.conflict) {
        set({
          conflictModal: {
            tabId: tab.id,
            noteId: tab.noteId,
            title: tab.title,
            relativePath: tab.relativePath,
            draftContent: tab.draftContent,
            conflict: payload.conflict,
          },
        });
      } else {
        set({ errorBanner: payload.message });
      }
      return false;
    }
  },

  saveTabAs: async (tabId, newRelativePath) => {
    const tab = get().tabs.find((t) => t.id === tabId);
    if (!tab || !canEditNote(get().noteDetails[tab.noteId], get().roots)) return false;
    try {
      const res = await api.saveNoteAs({
        note_id: tab.noteId,
        new_relative_path: newRelativePath,
        content: tab.draftContent,
      });
      set({
        conflictModal: null,
        statusMessage: `別名保存完了: ${res.note.relative_path}`,
      });
      await get().refreshAll();
      if (detachedWindow || get().selectedRootId === res.note.root_id) await get().openNoteTab(res.note.id);
      return true;
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
      return false;
    }
  },

  addRootFolder: async (input, options) => {
    set({ isSyncing: true, errorBanner: null });
    try {
      const [root, report] = await api.addRoot(input);
      const roots = await api.listRoots();
      set({
        isSyncing: false,
        roots,
        lastSyncReport: report,
        sidebarTab: "files",
        statusMessage: `フォルダ「${root.display_name}」を登録（${report.indexed_notes}件索引・${report.elapsed_ms}ms）`,
      });
      if (options?.openInNewWindow) {
        await api.openMainWindow(root.id, false);
        return true;
      }
      if (get().selectedRootId === root.id) {
        await get().refreshAll();
        return true;
      }
      return get().setSelectedRootId(root.id);
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ isSyncing: false, errorBanner: payload.message });
      return false;
    }
  },

  addSampleFixtures: async (options) => {
    set({ isSyncing: true, errorBanner: null });
    try {
      const [root, report] = await api.addSampleFixturesRoot();
      const roots = await api.listRoots();
      set({
        isSyncing: false,
        roots,
        lastSyncReport: report,
        sidebarTab: "files",
        statusMessage: `サンプル研究ノート「${root.display_name}」を登録しました`,
      });
      if (options?.openInNewWindow) {
        await api.openMainWindow(root.id, false);
        return;
      }
      if (get().selectedRootId === root.id) await get().refreshAll();
      else await get().setSelectedRootId(root.id);
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ isSyncing: false, errorBanner: payload.message });
    }
  },

  applyRootSettings: (root) => {
    const selected = get().roots.find(item => item.id === get().selectedRootId);
    if (selected?.id === root.id && selected.display_name !== root.display_name) {
      void api.setWindowRoot(root.id, `${root.display_name} — FastMarkdown`).catch(() => {});
    }
    set((state) => ({
      roots: state.roots.map((item) => item.id === root.id ? root : item),
      tabs: state.tabs.map((tab) =>
        root.read_only && tab.mode === "edit" && state.noteDetails[tab.noteId]?.note.root_id === root.id
          ? { ...tab, mode: "view" }
          : tab
      ),
    }));
  },

  updateRootFolder: async (input) => {
    try {
      const updated = await api.updateRoot(input);
      get().applyRootSettings(updated);
      await get().refreshAll();
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  removeRootFolder: async (rootId) => {
    try {
      const dirtyTabs = get().tabs.filter(t => t.isDirty && get().noteDetails[t.noteId]?.note.root_id === rootId);
      const confirmedDrafts = new Map(dirtyTabs.map(t => [t.id, t.draftContent]));
      if (dirtyTabs.length && !await confirm(
        `未保存の変更があるタブが ${dirtyTabs.length} 件あります。変更を破棄してフォルダ登録を解除しますか？`,
        { title: "フォルダの登録解除", kind: "warning" }
      )) return;
      await api.removeRoot(rootId);
      if (confirmedDrafts.size) {
        set(state => ({ tabs: state.tabs.map(t => confirmedDrafts.get(t.id) === t.draftContent ? { ...t, isDirty: false } : t) }));
      }
      await get().handleRootsChanged({ action: "removed", root_id: rootId });
      set({ statusMessage: "登録フォルダを解除しました（元ファイルは変更していません）" });
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  triggerSync: async (rootId) => {
    set({ isSyncing: true });
    try {
      const targetRootId = rootId ?? get().selectedRootId ?? undefined;
      const report = await api.syncIndex(targetRootId);
      set({
        isSyncing: false,
        lastSyncReport: report,
        statusMessage: `インデックス同期完了 (${report.elapsed_ms}ms): 新規${report.indexed_notes} / 更新${report.updated_notes} / 削除${report.removed_notes}`,
      });
      await get().handleExternalUpdateEvent(
        report,
        undefined,
        targetRootId ? [targetRootId] : undefined
      );
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ isSyncing: false, errorBanner: payload.message });
    }
  },

  addVirtualCategoryToNote: async (noteId, name) => {
    try {
      const updated = await api.addVirtualCategory(noteId, name);
      set((state) => {
        const curDetail = state.noteDetails[noteId];
        return {
          noteDetails: curDetail
            ? {
                ...state.noteDetails,
                [noteId]: { ...curDetail, note: updated },
              }
            : state.noteDetails,
          statusMessage: `仮想カテゴリー「${name}」を付与しました（元ファイルは無変更）`,
        };
      });
      await get().refreshAll();
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  removeVirtualCategoryFromNote: async (noteId, categoryIdOrName) => {
    try {
      const updated = await api.removeVirtualCategory(noteId, categoryIdOrName);
      set((state) => {
        const curDetail = state.noteDetails[noteId];
        return {
          noteDetails: curDetail
            ? {
                ...state.noteDetails,
                [noteId]: { ...curDetail, note: updated },
              }
            : state.noteDetails,
        };
      });
      await get().refreshAll();
    } catch (err) {
      const payload = extractErrorMessage(err);
      set({ errorBanner: payload.message });
    }
  },

  handleRootsChanged: async (payload) => {
    const roots = await api.listRoots();
    const currentRootId = get().selectedRootId;
    const recoveryMessage = "フォルダ登録が解除されました。未保存の下書きをタブに残しています。閉じる前に本文をコピーしてください。";
    const orphanDraft = get().tabs.some(tab => tab.isDirty && !roots.some(root => root.id === get().noteDetails[tab.noteId]?.note.root_id));
    if (detachedWindow) {
      set({ roots, ...(orphanDraft ? { errorBanner: recoveryMessage } : {}) });
      return;
    }
    if (currentRootId && !roots.some((r) => r.id === currentRootId)) {
      clearTimeout(scrollPersistTimer);
      scrollPersistTimer = undefined;
      for (const tab of get().tabs) {
        liveScrollTops.delete(tab.id);
      }
      ++rootSwitchSeq;
      ++refreshSeq;
      ++searchSeq;
      const drafts = get().tabs.filter(tab => tab.isDirty);
      const nextRootId = drafts.length ? null : roots[0]?.id ?? null;
      const details = get().noteDetails;
      set({
        roots,
        tabs: drafts,
        activeTabId: drafts.find(t => t.id === get().activeTabId)?.id ?? drafts[0]?.id ?? null,
        noteDetails: Object.fromEntries(drafts.map(t => [t.noteId, details[t.noteId]])),
        ...(drafts.length ? { errorBanner: recoveryMessage } : {}),
        loadingRootId: null,
        selectedCategory: null,
        isSearching: false,
        relatedNotes: [],
        activeAnnotationId: null,
        conflictModal: null,
        notes: [],
        categories: [],
        searchResults: [],
        searchMeta: null,
        allAnnotations: [],
        annotationsByNote: {},
        readingStates: {},
        selectedRootId: null,
      });
      if (nextRootId) {
        await get().setSelectedRootId(nextRootId);
      } else {
        void api.setWindowRoot(null, "新しいウィンドウ — FastMarkdown").catch(() => {});
      }
      return;
    }
    set({ roots, ...(orphanDraft ? { errorBanner: recoveryMessage } : {}) });
    if (payload?.action === "added" && get().selectedRootId === payload.root_id) {
      await get().refreshAll();
    }
  },

  handleExternalUpdateEvent: async (report, changedPaths, affectedRootIds, sourceWindow) => {
    const currentLabel = getCurrentWindowLabel();
    if (sourceWindow && currentLabel && sourceWindow === currentLabel) {
      return;
    }

    const selectedRootId = get().selectedRootId;
    const openTabs = get().tabs;
    const hasAffectedRoots = Array.isArray(affectedRootIds) && affectedRootIds.length > 0;
    const touchesSelectedRoot =
      !detachedWindow &&
      selectedRootId !== null &&
      (!hasAffectedRoots || affectedRootIds.includes(selectedRootId));
    const touchesOpenTab = openTabs.some((tab) => {
      if (!hasAffectedRoots) return true;
      const tabRootId = get().noteDetails[tab.noteId]?.note.root_id;
      return tabRootId ? affectedRootIds.includes(tabRootId) : true;
    });

    if (hasAffectedRoots && !touchesSelectedRoot && !touchesOpenTab) {
      return;
    }

    if (touchesSelectedRoot) {
      await get().refreshAll();
    }

    const normalizedChanged = (changedPaths ?? [])
      .map((p) => p.replace(/\\/g, "/"))
      .filter(Boolean);
    const tabsToCheck =
      normalizedChanged.length > 0
        ? openTabs.filter((tab) => {
            const abs = get().noteDetails[tab.noteId]?.note.absolute_path?.replace(/\\/g, "/");
            const rel = tab.relativePath.replace(/\\/g, "/");
            return normalizedChanged.some(
              (p) => (abs && p === abs) || p.endsWith(`/${rel}`) || p === rel
            );
          })
        : touchesOpenTab
          ? openTabs
          : [];
    if (tabsToCheck.length > 0) {
      const results = await Promise.allSettled(
        tabsToCheck.map((tab) => api.readNote(tab.noteId))
      );
      const updatedCleanDetails: Record<string, NoteDetail> = {};
      const cleanTabIds = new Set<string>();
      const dirtyTabIds = new Set<string>();
      let lastMsg: string | null = null;

      results.forEach((res, idx) => {
        if (res.status !== "fulfilled") return;
        const latestDetail = res.value;
        const requested = tabsToCheck[idx];
        const tab = get().tabs.find(t => t.id === requested.id);
        if (!tab || tab.expectedHash !== requested.expectedHash) return;
        if (latestDetail.note.content_hash !== tab.expectedHash) {
          if (!tab.isDirty) {
            updatedCleanDetails[tab.noteId] = latestDetail;
            cleanTabIds.add(tab.id);
            lastMsg = `外部更新を自動反映しました: ${latestDetail.note.relative_path}`;
          } else {
            dirtyTabIds.add(tab.id);
            lastMsg = `警告: 編集中ノート「${tab.title}」が外部エディタで更新されました`;
          }
        }
      });

      if (cleanTabIds.size > 0 || dirtyTabIds.size > 0) {
        set((state) => ({
          noteDetails: { ...state.noteDetails, ...updatedCleanDetails },
          tabs: state.tabs.map((t) => {
            if (cleanTabIds.has(t.id)) {
              const latest = updatedCleanDetails[t.noteId];
              if (latest && !t.isDirty) {
                return {
                  ...t,
                  title: latest.note.title,
                  draftContent: latest.content,
                  expectedHash: latest.note.content_hash,
                  hasExternalUpdate: false,
                };
              }
            }
            if (dirtyTabIds.has(t.id)) {
              return { ...t, hasExternalUpdate: true };
            }
            return t;
          }),
          ...(lastMsg ? { statusMessage: lastMsg } : {}),
        }));
      }
    }
    if (report) {
      set({ lastSyncReport: report });
    }
  },

  setQuickOpenVisible: (v) => set({ quickOpenVisible: v }),
  setFolderModalVisible: (v) => set({ folderModalVisible: v }),
  setMcpModalVisible: (v) => set({ mcpModalVisible: v }),
  dismissConflictModal: () => set({ conflictModal: null }),
  clearErrorBanner: () => set({ errorBanner: null }),
}));
