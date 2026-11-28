export interface RootFolder {
  id: string;
  display_name: string;
  canonical_path: string;
  enabled: boolean;
  read_only: boolean;
  mcp_exposed: boolean;
  exclude_globs: string[];
  created_at: number;
  last_synced_at: number | null;
  note_count: number;
}

export interface CreateRootInput {
  path: string;
  display_name?: string;
  read_only?: boolean;
  mcp_exposed?: boolean;
  exclude_globs?: string[];
}

export interface UpdateRootInput {
  id: string;
  display_name?: string;
  enabled?: boolean;
  read_only?: boolean;
  mcp_exposed?: boolean;
  exclude_globs?: string[];
}

export interface CategoryBadge {
  id: string;
  name: string;
  kind: "folder" | "frontmatter" | "virtual" | string;
}

export interface CategoryInfo {
  id: string;
  name: string;
  kind: "folder" | "frontmatter" | "virtual" | string;
  note_count: number;
}

export interface NoteSummary {
  id: string;
  root_id: string;
  root_name: string;
  relative_path: string;
  absolute_path: string;
  title: string;
  mtime: number;
  size: number;
  content_hash: string;
  read_only: boolean;
  categories: CategoryBadge[];
  warnings: string[];
}

export interface SectionHeading {
  id: string;
  section_index: number;
  heading: string;
  heading_level: number;
  start_line: number;
  end_line: number;
}

export interface NoteDetail {
  note: NoteSummary;
  content: string;
  frontmatter: Record<string, unknown>;
  sections: SectionHeading[];
  read_only: boolean;
}

export interface SearchQuery {
  query: string;
  root_ids?: string[];
  category_ids?: string[];
  category?: string;
  path_prefix?: string;
  updated_after?: number;
  limit?: number;
  mcp_only?: boolean;
}

export interface SearchHit {
  id: string;
  section_id: string;
  note_id: string;
  root_id: string;
  path: string;
  relative_path: string;
  absolute_path: string;
  title: string;
  category: string;
  categories: string[];
  heading: string;
  heading_level: number;
  line: number;
  line_range: [number, number];
  snippet: string;
  score: number;
  mtime: number;
}

export interface SearchResponse {
  results: SearchHit[];
  total_matches: number;
  elapsed_ms: number;
  strategy: string;
}

export interface ListNotesFilter {
  offset?: number;
  root_id?: string;
  category_id?: string;
  category?: string;
  path_prefix?: string;
  sort?: "mtime" | "title" | "path";
  limit?: number;
  mcp_only?: boolean;
}

export interface SyncReport {
  scanned_roots: number;
  total_files: number;
  indexed_notes: number;
  updated_notes: number;
  removed_notes: number;
  skipped_files: number;
  warnings: string[];
  synced_at: number;
  elapsed_ms: number;
}

export interface SaveNoteInput {
  note_id: string;
  content: string;
  expected_hash: string;
  force: boolean;
}

export interface SaveNoteAsInput {
  note_id: string;
  new_relative_path: string;
  content: string;
}

export interface SaveResult {
  note: NoteSummary;
  content_hash: string;
  mtime: number;
}

export interface ConflictPayload {
  note_id: string;
  expected_hash: string;
  actual_hash: string;
  disk_content: string;
  disk_mtime: number;
}

export interface ErrorPayload {
  code: string;
  message: string;
  conflict?: ConflictPayload | null;
}

export interface VirtualCategoryMapping {
  root_canonical_path: string;
  relative_path: string;
  note_title: string;
  category_name: string;
}

export interface VirtualCategoriesExport {
  version: number;
  exported_at: number;
  mappings: VirtualCategoryMapping[];
}

export interface TabItem {
  id: string;
  noteId: string;
  title: string;
  relativePath: string;
  rootName: string;
  mode: "view" | "edit";
  draftContent: string;
  expectedHash: string;
  isDirty: boolean;
  scrollTop: number;
  targetLine: number | null;
  targetHeading: string | null;
  targetAnnotationId?: string | null;
  hasExternalUpdate: boolean;
}

export interface SystemInfo {
  db_path: string;
  cli_binary: string;
  mcp_config_snippet: Record<string, unknown>;
}

export interface OpenNoteRequest {
  note_id: string;
  line?: number | null;
  requested_at: number;
}

export type AnnotationKind = "important" | "question" | "insight" | "reference";

export type ReadingStatus = "unread" | "reading" | "review" | "understood";

export interface NoteAnnotation {
  id: string;
  note_id: string;
  note_title: string;
  relative_path: string;
  root_name: string;
  kind: AnnotationKind;
  quote: string;
  prefix: string;
  suffix: string;
  start_offset: number;
  end_offset: number;
  heading: string;
  start_line: number;
  comment: string;
  resolved: boolean;
  created_at: number;
  updated_at: number;
}

export interface CreateAnnotationInput {
  note_id: string;
  kind: AnnotationKind;
  quote: string;
  prefix: string;
  suffix: string;
  start_offset: number;
  end_offset: number;
  heading: string;
  start_line: number;
  comment: string;
}

export interface UpdateAnnotationInput {
  id: string;
  kind?: AnnotationKind;
  comment?: string;
  resolved?: boolean;
}

export interface ListAnnotationsFilter {
  note_id?: string;
  root_id?: string;
  kind?: AnnotationKind;
  unresolved_only?: boolean;
  query?: string;
  limit?: number;
}

export interface NoteReadingState {
  note_id: string;
  status: ReadingStatus;
  updated_at: number;
}

export type ThemeMode = "dark" | "light" | "sepia";

export type ProseWidth = "narrow" | "standard" | "wide" | "full";

export type FontFamilyPreset = "sans" | "serif";

export type FoldCommandType = "expand-all" | "collapse-all" | "outline-h2";

export interface FoldCommand {
  id: number;
  type: FoldCommandType;
}
