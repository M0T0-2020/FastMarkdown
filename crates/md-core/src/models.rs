use serde::{Deserialize, Serialize};

pub const DEFAULT_EXCLUDE_GLOBS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    ".DS_Store",
    "*.tmp",
    "*.swp",
    "*.bak",
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RootFolder {
    pub id: String,
    pub display_name: String,
    pub canonical_path: String,
    pub enabled: bool,
    pub read_only: bool,
    pub mcp_exposed: bool,
    pub exclude_globs: Vec<String>,
    pub created_at: i64,
    pub last_synced_at: Option<i64>,
    pub note_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateRootInput {
    pub path: String,
    pub display_name: Option<String>,
    pub read_only: Option<bool>,
    pub mcp_exposed: Option<bool>,
    pub exclude_globs: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateRootInput {
    pub id: String,
    pub display_name: Option<String>,
    pub enabled: Option<bool>,
    pub read_only: Option<bool>,
    pub mcp_exposed: Option<bool>,
    pub exclude_globs: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CategoryBadge {
    pub id: String,
    pub name: String,
    pub kind: String, // "folder" | "frontmatter" | "virtual"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryInfo {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub note_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteSummary {
    pub id: String,
    pub root_id: String,
    pub root_name: String,
    pub relative_path: String,
    pub absolute_path: String,
    pub title: String,
    pub mtime: i64,
    pub size: u64,
    pub content_hash: String,
    pub read_only: bool,
    pub categories: Vec<CategoryBadge>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SectionHeading {
    pub id: String,
    pub section_index: usize,
    pub heading: String,
    pub heading_level: u8,
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteSection {
    pub id: String,
    pub note_id: String,
    pub section_index: usize,
    pub heading: String,
    pub heading_level: u8,
    pub start_line: usize,
    pub end_line: usize,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteDetail {
    pub note: NoteSummary,
    pub content: String,
    pub frontmatter: serde_json::Value,
    pub sections: Vec<SectionHeading>,
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteMetadata {
    pub note: NoteSummary,
    pub frontmatter: serde_json::Value,
    pub sections: Vec<SectionHeading>,
    pub read_only: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SearchQuery {
    pub query: String,
    pub root_ids: Option<Vec<String>>,
    pub category_ids: Option<Vec<String>>,
    pub category: Option<String>,
    pub path_prefix: Option<String>,
    pub updated_after: Option<i64>,
    pub limit: Option<usize>,
    #[serde(default)]
    pub mcp_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub id: String,
    pub section_id: String,
    pub note_id: String,
    pub root_id: String,
    pub path: String,
    pub relative_path: String,
    pub absolute_path: String,
    pub title: String,
    pub category: String,
    pub categories: Vec<String>,
    pub heading: String,
    pub heading_level: u8,
    pub line: usize,
    pub line_range: (usize, usize),
    pub snippet: String,
    pub score: f64,
    pub mtime: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResponse {
    pub results: Vec<SearchHit>,
    pub total_matches: usize,
    pub elapsed_ms: u64,
    pub strategy: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ListNotesFilter {
    pub root_id: Option<String>,
    pub category_id: Option<String>,
    pub category: Option<String>,
    pub path_prefix: Option<String>,
    pub sort: Option<String>, // "mtime" | "title" | "path"
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub mcp_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncReport {
    pub scanned_roots: usize,
    pub total_files: usize,
    pub indexed_notes: usize,
    pub updated_notes: usize,
    pub removed_notes: usize,
    pub skipped_files: usize,
    pub warnings: Vec<String>,
    pub synced_at: i64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveNoteInput {
    pub note_id: String,
    pub content: String,
    pub expected_hash: String,
    pub force: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveNoteAsInput {
    pub note_id: String,
    pub new_relative_path: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveResult {
    pub note: NoteSummary,
    pub content_hash: String,
    pub mtime: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VirtualCategoryMapping {
    pub root_canonical_path: String,
    pub relative_path: String,
    pub note_title: String,
    pub category_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VirtualCategoriesExport {
    pub version: u32,
    pub exported_at: i64,
    pub mappings: Vec<VirtualCategoryMapping>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenNoteRequest {
    pub note_id: String,
    pub line: Option<usize>,
    pub requested_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteAnnotation {
    pub id: String,
    pub note_id: String,
    pub note_title: String,
    pub relative_path: String,
    pub root_name: String,
    pub kind: String,
    pub quote: String,
    pub prefix: String,
    pub suffix: String,
    pub start_offset: usize,
    pub end_offset: usize,
    pub heading: String,
    pub start_line: usize,
    pub comment: String,
    pub resolved: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateAnnotationInput {
    pub note_id: String,
    pub kind: String,
    pub quote: String,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub suffix: String,
    #[serde(default)]
    pub start_offset: usize,
    #[serde(default)]
    pub end_offset: usize,
    #[serde(default)]
    pub heading: String,
    #[serde(default)]
    pub start_line: usize,
    #[serde(default)]
    pub comment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateAnnotationInput {
    pub id: String,
    pub kind: Option<String>,
    pub comment: Option<String>,
    pub resolved: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ListAnnotationsFilter {
    pub note_id: Option<String>,
    pub root_id: Option<String>,
    pub kind: Option<String>,
    pub unresolved_only: Option<bool>,
    pub query: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteReadingState {
    pub note_id: String,
    pub status: String,
    pub updated_at: i64,
}
