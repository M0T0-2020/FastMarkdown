import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  TabItem,
  CategoryInfo,
  CreateAnnotationInput,
  CreateRootInput,
  ListAnnotationsFilter,
  ListNotesFilter,
  NoteAnnotation,
  NoteDetail,
  NoteReadingState,
  NoteSummary,
  ReadingStatus,
  RootFolder,
  SaveNoteAsInput,
  SaveNoteInput,
  SaveResult,
  SearchQuery,
  SearchResponse,
  SyncReport,
  SystemInfo,
  ThemeMode,
  UpdateAnnotationInput,
  UpdateRootInput,
  VirtualCategoriesExport,
} from "./types";

export const isTauriRuntime = (): boolean => {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
};

export async function pickFolderDialog(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    directory: true,
    multiple: false,
    title: "登録するローカルMarkdownフォルダを選択",
  });
  if (typeof selected === "string") {
    return selected;
  }
  return null;
}

export const api = {
  openExternalUrl: (url: string) => invoke<void>("open_external_url", {url}),
  openMainWindow: (rootId?: string | null, chooseFolder?: boolean) =>
    invoke<string>("open_main_window", {
      rootId: rootId ?? null,
      chooseFolder: chooseFolder ?? false,
    }),
  setWindowRoot: (rootId: string | null, title?: string | null, ready = false) =>
    invoke<void>("set_window_root", { rootId, title: title ?? null, ready }),
  countMainWindows: () => invoke<number>("count_main_windows"),
  toggleBookmark: (noteId: string, onlyIfUninitialized = false) => invoke<string[]>("toggle_bookmark", { noteId, onlyIfUninitialized }),
  closeWorkspaceWindows: (checkedChildren: string[]) => invoke<void>("close_workspace_windows", { checkedChildren }),
  listMetadata: (rootId?: string) =>
    invoke<Array<{id: string; fields: Record<string, unknown>}>>("list_metadata", {
      rootId: rootId ?? null,
    }),
  listNoteWindows: () => invoke<Array<{label: string; title: string}>>("list_note_windows"),
  previewTabDrop: (x: number | null, y: number | null, title = "") => invoke<string | null>("preview_tab_drop", {x, y, title}),
  startTabDragGhost: (title: string, theme: ThemeMode) => invoke<boolean>("start_tab_drag_ghost", {title, theme}),
  stopTabDragGhost: () => invoke<string | null>("stop_tab_drag_ghost"),
  moveCurrentWindowToCursor: () => invoke<void>("move_current_window_to_cursor"),
  windowAtPoint: (x: number, y: number) => invoke<string | null>("window_at_point", {x, y}),
  transferNoteWindow: (label: string, tab: TabItem) => invoke<void>("transfer_note_window", {label, tab}),
  cancelWindowTransfer: (label: string) => invoke<void>("cancel_window_transfer", {label}),
  openNoteWindow: (label: string, tab: TabItem) => invoke<void>("open_note_window", { label, tab }),
  getWindowTransfer: () => invoke<TabItem | null>("get_window_transfer"),
  completeWindowTransfer: () => invoke<void>("complete_window_transfer"),
  listRoots: () => invoke<RootFolder[]>("list_roots"),
  addRoot: (input: CreateRootInput) =>
    invoke<[RootFolder, SyncReport]>("add_root", { input }),
  addSampleFixturesRoot: () =>
    invoke<[RootFolder, SyncReport]>("add_sample_fixtures_root"),
  updateRoot: (input: UpdateRootInput) =>
    invoke<RootFolder>("update_root", { input }),
  removeRoot: (rootId: string) =>
    invoke<void>("remove_root", { rootId }),
  syncIndex: (rootId?: string) =>
    invoke<SyncReport>("sync_index", { rootId: rootId ?? null }),
  listNotes: (filter: ListNotesFilter = {}) =>
    invoke<NoteSummary[]>("list_notes", { filter: { mcp_only: false, ...filter } }),
  searchNotes: (query: SearchQuery) =>
    invoke<SearchResponse>("search_notes", { query: { mcp_only: false, ...query } }),
  readNote: (noteId: string, sectionId?: string, maxChars?: number) =>
    invoke<NoteDetail>("read_note", {
      noteId,
      sectionId: sectionId ?? null,
      maxChars: maxChars ?? null,
    }),
  getRelatedNotes: (noteId: string, limit = 8, sameRootOnly = true) =>
    invoke<NoteSummary[]>("get_related_notes", { noteId, limit, sameRootOnly }),
  resolveRelativeAsset: (noteId: string, assetRelPath: string) =>
    invoke<string>("resolve_relative_asset", { noteId, assetRelPath }),
  resolveRelativeNote: (noteId: string, noteRelPath: string) =>
    invoke<string>("resolve_relative_note", { noteId, noteRelPath }),
  saveNote: (input: SaveNoteInput) =>
    invoke<SaveResult>("save_note", { input }),
  saveNoteAs: (input: SaveNoteAsInput) =>
    invoke<SaveResult>("save_note_as", { input }),
  listCategories: (rootId?: string) =>
    invoke<CategoryInfo[]>("list_categories", { rootId: rootId ?? null }),
  addVirtualCategory: (noteId: string, categoryName: string) =>
    invoke<NoteSummary>("add_virtual_category", { noteId, categoryName }),
  removeVirtualCategory: (noteId: string, categoryIdOrName: string) =>
    invoke<NoteSummary>("remove_virtual_category", {
      noteId,
      categoryIdOrName,
    }),
  exportVirtualCategories: () =>
    invoke<VirtualCategoriesExport>("export_virtual_categories"),
  importVirtualCategories: (exportData: VirtualCategoriesExport) =>
    invoke<number>("import_virtual_categories", { export: exportData }),
  getUiState: (key: string) =>
    invoke<string | null>("get_ui_state", { key }),
  setUiState: (key: string, value: string) =>
    invoke<void>("set_ui_state", { key, value }),
  listAnnotations: (filter: ListAnnotationsFilter = {}) =>
    invoke<NoteAnnotation[]>("list_annotations", { filter }),
  createAnnotation: (input: CreateAnnotationInput) =>
    invoke<NoteAnnotation>("create_annotation", { input }),
  updateAnnotation: (input: UpdateAnnotationInput) =>
    invoke<NoteAnnotation>("update_annotation", { input }),
  deleteAnnotation: (annotationId: string) =>
    invoke<void>("delete_annotation", { annotationId }),
  listReadingStates: (rootId?: string) =>
    invoke<NoteReadingState[]>("list_reading_states", { rootId: rootId ?? null }),
  setReadingState: (noteId: string, status: ReadingStatus) =>
    invoke<NoteReadingState>("set_reading_state", { noteId, status }),
  getSystemInfo: () => invoke<SystemInfo>("get_system_info"),
};
