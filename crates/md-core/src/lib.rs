pub mod db;
pub mod error;
pub mod models;
pub mod parser;
pub mod scanner;
pub mod search;
pub mod watcher;

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use chrono::Utc;
use db::{default_db_path, open_connection, open_connection_configured};
use error::{CoreError, CoreResult};
use models::*;
use parser::compute_sha256;
use rusqlite::{params, params_from_iter, types::Value as SqlValue, Connection, OptionalExtension};
use scanner::{
    build_exclude_globset, cleanup_orphan_categories, ensure_category, index_single_note_file,
    is_excluded_path, normalize_rel_path, sync_changed_paths as run_sync_changed_paths,
    sync_changed_paths_with_roots as run_sync_changed_paths_with_roots, sync_roots,
    MAX_NOTE_SIZE_BYTES,
};
use search::execute_search;
use std::collections::{HashMap, HashSet};
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;
use uuid::Uuid;

const MAX_IDLE_CONNECTIONS: usize = 8;

struct PooledConn {
    conn: Option<Connection>,
    pool: Arc<Mutex<Vec<Connection>>>,
}

impl Deref for PooledConn {
    type Target = Connection;

    fn deref(&self) -> &Self::Target {
        self.conn.as_ref().expect("connection active")
    }
}

impl DerefMut for PooledConn {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.conn.as_mut().expect("connection active")
    }
}

impl Drop for PooledConn {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            if let Ok(mut guard) = self.pool.lock() {
                if guard.len() < MAX_IDLE_CONNECTIONS {
                    guard.push(conn);
                }
            }
        }
    }
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_path(raw: &str) -> String {
    if !raw.contains('%') {
        return raw.to_string();
    }
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

fn resolve_candidate_inside_root(
    canonical_root: &Path,
    note_dir: &Path,
    cleaned: &str,
) -> Option<PathBuf> {
    let decoded = percent_decode_path(cleaned);
    let mut candidates = Vec::with_capacity(2);
    candidates.push(decoded.as_str());
    if decoded != cleaned {
        candidates.push(cleaned);
    }

    for cand in candidates {
        let normalized = cand.replace('\\', "/");
        // Avoid Path::join("/...") resetting the base path to the filesystem root.
        let joined = if normalized.starts_with('/') {
            canonical_root.join(normalized.trim_start_matches('/'))
        } else {
            note_dir.join(&normalized)
        };
        if let Ok(canon) = std::fs::canonicalize(&joined) {
            return Some(canon);
        }
    }
    None
}

fn clamp_chars(raw: &str, max_chars: usize) -> String {
    raw.chars().take(max_chars).collect()
}

fn validate_annotation_kind(kind: &str) -> CoreResult<&str> {
    match kind.trim() {
        "important" => Ok("important"),
        "question" => Ok("question"),
        "insight" => Ok("insight"),
        "reference" => Ok("reference"),
        other => Err(CoreError::InvalidInput(format!(
            "Unsupported annotation kind: {other}"
        ))),
    }
}

fn validate_reading_status(status: &str) -> CoreResult<&str> {
    match status.trim() {
        "unread" => Ok("unread"),
        "reading" => Ok("reading"),
        "review" => Ok("review"),
        "understood" => Ok("understood"),
        other => Err(CoreError::InvalidInput(format!(
            "Unsupported reading status: {other}"
        ))),
    }
}

fn escape_like_pattern(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn row_to_annotation(row: &rusqlite::Row<'_>) -> rusqlite::Result<NoteAnnotation> {
    Ok(NoteAnnotation {
        id: row.get(0)?,
        note_id: row.get(1)?,
        note_title: row.get(2)?,
        relative_path: row.get(3)?,
        root_name: row.get(4)?,
        kind: row.get(5)?,
        quote: row.get(6)?,
        prefix: row.get(7)?,
        suffix: row.get(8)?,
        start_offset: row.get::<_, i64>(9)?.max(0) as usize,
        end_offset: row.get::<_, i64>(10)?.max(0) as usize,
        heading: row.get(11)?,
        start_line: row.get::<_, i64>(12)?.max(1) as usize,
        comment: row.get(13)?,
        resolved: row.get::<_, i64>(14)? != 0,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

#[derive(Clone)]
pub struct AppCore {
    save_lock: Arc<Mutex<()>>,
    db_path: PathBuf,
    pool: Arc<Mutex<Vec<Connection>>>,
}

impl std::fmt::Debug for AppCore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppCore")
            .field("db_path", &self.db_path)
            .finish()
    }
}

impl AppCore {
    pub fn new(db_path: PathBuf) -> CoreResult<Self> {
        let initial_conn = open_connection(&db_path)?;
        Ok(Self {
            db_path,
            pool: Arc::new(Mutex::new(vec![initial_conn])),
            save_lock: Arc::default(),
        })
    }

    pub fn with_default_db() -> CoreResult<Self> {
        Self::new(default_db_path())
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    fn conn(&self) -> CoreResult<PooledConn> {
        let existing = self.pool.lock().ok().and_then(|mut guard| guard.pop());
        let conn = match existing {
            Some(c) => c,
            None => open_connection_configured(&self.db_path)?,
        };
        Ok(PooledConn {
            conn: Some(conn),
            pool: Arc::clone(&self.pool),
        })
    }

    // =========================================================================
    // Root Management (F-01)
    // =========================================================================

    fn row_to_root(row: &rusqlite::Row<'_>) -> rusqlite::Result<RootFolder> {
        let globs_json: String = row.get(6)?;
        let exclude_globs: Vec<String> = serde_json::from_str(&globs_json).unwrap_or_else(|_| {
            DEFAULT_EXCLUDE_GLOBS
                .iter()
                .map(|s| (*s).to_string())
                .collect()
        });
        Ok(RootFolder {
            id: row.get(0)?,
            display_name: row.get(1)?,
            canonical_path: row.get(2)?,
            enabled: row.get::<_, i64>(3)? != 0,
            read_only: row.get::<_, i64>(4)? != 0,
            mcp_exposed: row.get::<_, i64>(5)? != 0,
            exclude_globs,
            created_at: row.get(7)?,
            last_synced_at: row.get(8)?,
            note_count: row.get::<_, i64>(9)? as usize,
        })
    }

    fn list_roots_with_conn(&self, conn: &Connection) -> CoreResult<Vec<RootFolder>> {
        let mut stmt = conn.prepare_cached(
            r#"
            SELECT
                r.id,
                r.display_name,
                r.canonical_path,
                r.enabled,
                r.read_only,
                r.mcp_exposed,
                r.exclude_globs,
                r.created_at,
                r.last_synced_at,
                (SELECT COUNT(*) FROM notes n WHERE n.root_id = r.id) AS note_count
            FROM roots r
            ORDER BY r.created_at ASC
            "#,
        )?;

        let rows = stmt.query_map([], Self::row_to_root)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    fn get_root_with_conn(&self, conn: &Connection, root_id: &str) -> CoreResult<RootFolder> {
        let mut stmt = conn.prepare_cached(
            r#"
            SELECT
                r.id,
                r.display_name,
                r.canonical_path,
                r.enabled,
                r.read_only,
                r.mcp_exposed,
                r.exclude_globs,
                r.created_at,
                r.last_synced_at,
                (SELECT COUNT(*) FROM notes n WHERE n.root_id = r.id) AS note_count
            FROM roots r
            WHERE r.id = ?1
            "#,
        )?;
        stmt.query_row(params![root_id], Self::row_to_root)
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Root not found: {root_id}")))
    }

    pub fn list_roots(&self) -> CoreResult<Vec<RootFolder>> {
        let conn = self.conn()?;
        self.list_roots_with_conn(&conn)
    }

    pub fn get_root(&self, root_id: &str) -> CoreResult<RootFolder> {
        let conn = self.conn()?;
        self.get_root_with_conn(&conn, root_id)
    }

    pub fn add_root(&self, input: CreateRootInput) -> CoreResult<(RootFolder, SyncReport)> {
        let raw_path = PathBuf::from(input.path.trim());
        if !raw_path.exists() {
            return Err(CoreError::InvalidPath(format!(
                "Directory does not exist: {}",
                input.path
            )));
        }
        if !raw_path.is_dir() {
            return Err(CoreError::InvalidPath(format!(
                "Path is not a directory: {}",
                input.path
            )));
        }

        let canonical = std::fs::canonicalize(&raw_path).map_err(|e| {
            CoreError::InvalidPath(format!("Failed to canonicalize {}: {}", input.path, e))
        })?;
        let canonical_str = canonical.to_string_lossy().to_string();

        // Check existing roots for duplicate or parent/child overlap
        let existing_roots = self.list_roots()?;
        for existing in &existing_roots {
            let ex_path = Path::new(&existing.canonical_path);
            if ex_path == canonical {
                // Reopening a registered folder preserves its permissions and identity.
                let report = self.sync_root(&existing.id)?;
                return Ok((self.get_root(&existing.id)?, report));
            }
            if canonical.starts_with(ex_path) {
                return Err(CoreError::DuplicateRoot(format!(
                    "Folder is inside already-registered root '{}' ({})",
                    existing.display_name, existing.canonical_path
                )));
            }
            if ex_path.starts_with(&canonical) {
                return Err(CoreError::DuplicateRoot(format!(
                    "Folder contains already-registered root '{}' ({})",
                    existing.display_name, existing.canonical_path
                )));
            }
        }

        let display_name = input
            .display_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                canonical
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
            })
            .unwrap_or_else(|| canonical_str.clone());

        let read_only = input.read_only.unwrap_or(false);
        let mcp_exposed = input.mcp_exposed.unwrap_or(true);
        let exclude_globs = input.exclude_globs.unwrap_or_else(|| {
            DEFAULT_EXCLUDE_GLOBS
                .iter()
                .map(|s| (*s).to_string())
                .collect()
        });

        let id = Uuid::new_v4().to_string();
        let created_at = Utc::now().timestamp();
        let globs_json = serde_json::to_string(&exclude_globs)?;

        let mut conn = self.conn()?;
        conn.execute(
            r#"
            INSERT INTO roots (id, display_name, canonical_path, read_only, enabled, mcp_exposed, exclude_globs, created_at)
            VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7)
            "#,
            params![
                &id,
                &display_name,
                &canonical_str,
                if read_only { 1 } else { 0 },
                if mcp_exposed { 1 } else { 0 },
                &globs_json,
                created_at,
            ],
        )?;

        let root = self.get_root(&id)?;
        let report = sync_roots(&mut conn, std::slice::from_ref(&root))?;
        let updated_root = self.get_root(&id)?;
        Ok((updated_root, report))
    }

    pub fn update_root(&self, input: UpdateRootInput) -> CoreResult<RootFolder> {
        let current = self.get_root(&input.id)?;
        let display_name = input
            .display_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(current.display_name);
        let enabled = input.enabled.unwrap_or(current.enabled);
        let read_only = input.read_only.unwrap_or(current.read_only);
        let mcp_exposed = input.mcp_exposed.unwrap_or(current.mcp_exposed);
        let exclude_globs = input.exclude_globs.unwrap_or(current.exclude_globs);
        let globs_json = serde_json::to_string(&exclude_globs)?;

        let conn = self.conn()?;
        conn.execute(
            r#"
            UPDATE roots
            SET display_name = ?1,
                enabled = ?2,
                read_only = ?3,
                mcp_exposed = ?4,
                exclude_globs = ?5
            WHERE id = ?6
            "#,
            params![
                &display_name,
                if enabled { 1 } else { 0 },
                if read_only { 1 } else { 0 },
                if mcp_exposed { 1 } else { 0 },
                &globs_json,
                &input.id,
            ],
        )?;

        self.get_root(&input.id)
    }

    pub fn remove_root(&self, root_id: &str) -> CoreResult<()> {
        let conn = self.conn()?;
        // Clean up fts_sections for notes in this root
        conn.execute(
            "DELETE FROM fts_sections WHERE note_id IN (SELECT id FROM notes WHERE root_id = ?1)",
            params![root_id],
        )?;
        let affected = conn.execute("DELETE FROM roots WHERE id = ?1", params![root_id])?;
        if affected == 0 {
            return Err(CoreError::NotFound(format!("Root not found: {root_id}")));
        }
        cleanup_orphan_categories(&conn)?;
        Ok(())
    }

    // =========================================================================
    // Synchronization / Indexing
    // =========================================================================

    pub fn sync_all_roots(&self) -> CoreResult<SyncReport> {
        let mut conn = self.conn()?;
        let roots = self.list_roots_with_conn(&conn)?;
        sync_roots(&mut conn, &roots)
    }

    pub fn sync_root(&self, root_id: &str) -> CoreResult<SyncReport> {
        let mut conn = self.conn()?;
        let root = self.get_root_with_conn(&conn, root_id)?;
        sync_roots(&mut conn, &[root])
    }

    pub fn sync_changed_paths(&self, changed_paths: &[PathBuf]) -> CoreResult<SyncReport> {
        let mut conn = self.conn()?;
        let roots = self.list_roots_with_conn(&conn)?;
        run_sync_changed_paths(&mut conn, &roots, changed_paths)
    }

    pub fn sync_changed_paths_with_roots(
        &self,
        changed_paths: &[PathBuf],
    ) -> CoreResult<(SyncReport, Vec<String>)> {
        let mut conn = self.conn()?;
        let roots = self.list_roots_with_conn(&conn)?;
        run_sync_changed_paths_with_roots(&mut conn, &roots, changed_paths)
    }

    // =========================================================================
    // Search (F-04)
    // =========================================================================

    pub fn search_notes(&self, query: &SearchQuery) -> CoreResult<SearchResponse> {
        let conn = self.conn()?;
        execute_search(&conn, query)
    }

    // =========================================================================
    // Notes Listing, Reading, Metadata & Related Notes (F-02, F-07, F-08)
    // =========================================================================

    /// Indexed YAML fields, without loading document bodies from disk.
    pub fn list_metadata(&self) -> CoreResult<Vec<serde_json::Value>> {
        self.list_metadata_for_root(None)
    }

    /// Indexed YAML fields scoped to a specific root when provided, without loading document bodies.
    pub fn list_metadata_for_root(
        &self,
        root_id: Option<&str>,
    ) -> CoreResult<Vec<serde_json::Value>> {
        let conn = self.conn()?;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<serde_json::Value> {
            let id: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let fields: serde_json::Value =
                serde_json::from_str(&raw).unwrap_or(serde_json::json!({}));
            Ok(serde_json::json!({"id": id, "fields": fields}))
        };
        if let Some(rid) = root_id.map(str::trim).filter(|s| !s.is_empty()) {
            let mut stmt =
                conn.prepare_cached("SELECT id, frontmatter_json FROM notes WHERE root_id = ?1")?;
            let rows = stmt.query_map(params![rid], map_row)?;
            return Ok(rows.collect::<Result<Vec<_>, _>>()?);
        }
        let mut stmt = conn.prepare_cached("SELECT id, frontmatter_json FROM notes")?;
        let rows = stmt.query_map([], map_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_notes(&self, filter: &ListNotesFilter) -> CoreResult<Vec<NoteSummary>> {
        let conn = self.conn()?;
        let limit = filter.limit.unwrap_or(500).clamp(1, 50_000);

        let mut sql = String::from(
            r#"
            SELECT
                n.id,
                n.root_id,
                r.display_name,
                r.canonical_path,
                r.read_only,
                n.relative_path,
                n.title,
                n.mtime,
                n.size,
                n.content_hash,
                n.warnings_json
            FROM notes n
            JOIN roots r ON r.id = n.root_id
            WHERE r.enabled = 1
            "#,
        );

        let mut params: Vec<SqlValue> = Vec::new();
        if filter.mcp_only {
            sql.push_str(" AND r.mcp_exposed = 1 ");
        }
        if let Some(rid) = &filter.root_id {
            if !rid.trim().is_empty() {
                sql.push_str(" AND n.root_id = ? ");
                params.push(SqlValue::Text(rid.trim().to_string()));
            }
        }
        if let Some(cid) = &filter.category_id {
            if !cid.trim().is_empty() {
                sql.push_str(" AND EXISTS (SELECT 1 FROM note_categories nc WHERE nc.note_id = n.id AND nc.category_id = ?) ");
                params.push(SqlValue::Text(cid.trim().to_string()));
            }
        }
        if let Some(cat_name) = &filter.category {
            if !cat_name.trim().is_empty() {
                sql.push_str(
                    " AND EXISTS (
                        SELECT 1 FROM note_categories nc
                        JOIN categories c ON c.id = nc.category_id
                        WHERE nc.note_id = n.id AND LOWER(c.name) = LOWER(?)
                    ) ",
                );
                params.push(SqlValue::Text(cat_name.trim().to_string()));
            }
        }
        if let Some(prefix) = &filter.path_prefix {
            let cleaned = prefix.trim().trim_start_matches('/');
            if !cleaned.is_empty() {
                sql.push_str(" AND LOWER(n.relative_path) LIKE LOWER(?) ");
                params.push(SqlValue::Text(format!("{cleaned}%")));
            }
        }

        match filter.sort.as_deref() {
            Some("title") => sql.push_str(" ORDER BY LOWER(n.title) ASC, n.mtime DESC "),
            Some("path") => sql.push_str(" ORDER BY n.relative_path ASC "),
            _ => sql.push_str(" ORDER BY n.mtime DESC, LOWER(n.title) ASC "),
        }

        sql.push_str(", n.id ASC LIMIT ? OFFSET ? ");
        params.push(SqlValue::Integer(limit as i64));
        params.push(SqlValue::Integer(i64::try_from(filter.offset).unwrap_or(i64::MAX)));

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(params), |row| {
            let root_canonical: String = row.get(3)?;
            let rel_path: String = row.get(5)?;
            let abs_path = Path::new(&root_canonical)
                .join(&rel_path)
                .to_string_lossy()
                .to_string();
            let warnings_str: String = row.get(10)?;
            let warnings: Vec<String> = serde_json::from_str(&warnings_str).unwrap_or_default();

            Ok(NoteSummary {
                id: row.get(0)?,
                root_id: row.get(1)?,
                root_name: row.get(2)?,
                relative_path: rel_path,
                absolute_path: abs_path,
                title: row.get(6)?,
                mtime: row.get(7)?,
                size: row.get::<_, i64>(8)? as u64,
                content_hash: row.get(9)?,
                read_only: row.get::<_, i64>(4)? != 0,
                categories: Vec::new(),
                warnings,
            })
        })?;

        let mut notes = Vec::new();
        for r in rows {
            notes.push(r?);
        }

        self.attach_categories_to_notes(&conn, &mut notes)?;
        Ok(notes)
    }

    fn get_note_summary_with_conn(
        &self,
        conn: &Connection,
        note_id: &str,
        mcp_only: bool,
    ) -> CoreResult<NoteSummary> {
        let mut stmt = conn.prepare_cached(
            r#"
            SELECT
                n.id,
                n.root_id,
                r.display_name,
                r.canonical_path,
                r.read_only,
                r.mcp_exposed,
                n.relative_path,
                n.title,
                n.mtime,
                n.size,
                n.content_hash,
                n.warnings_json
            FROM notes n
            JOIN roots r ON r.id = n.root_id
            WHERE n.id = ?1
            "#,
        )?;

        let (mut summary, mcp_exposed) = stmt
            .query_row(params![note_id], |row| {
                let root_canonical: String = row.get(3)?;
                let read_only = row.get::<_, i64>(4)? != 0;
                let mcp_exposed = row.get::<_, i64>(5)? != 0;
                let rel_path: String = row.get(6)?;
                let abs_path = Path::new(&root_canonical)
                    .join(&rel_path)
                    .to_string_lossy()
                    .to_string();
                let warnings_str: String = row.get(11)?;
                let warnings: Vec<String> = serde_json::from_str(&warnings_str).unwrap_or_default();

                Ok((
                    NoteSummary {
                        id: row.get(0)?,
                        root_id: row.get(1)?,
                        root_name: row.get(2)?,
                        relative_path: rel_path,
                        absolute_path: abs_path,
                        title: row.get(7)?,
                        mtime: row.get(8)?,
                        size: row.get::<_, i64>(9)? as u64,
                        content_hash: row.get(10)?,
                        read_only,
                        categories: Vec::new(),
                        warnings,
                    },
                    mcp_exposed,
                ))
            })
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Note not found: {note_id}")))?;

        if mcp_only && !mcp_exposed {
            return Err(CoreError::SecurityViolation(
                "This note belongs to a root folder that is not exposed to MCP".to_string(),
            ));
        }

        self.attach_categories_to_notes(conn, std::slice::from_mut(&mut summary))?;
        Ok(summary)
    }

    pub fn get_note_summary(&self, note_id: &str, mcp_only: bool) -> CoreResult<NoteSummary> {
        let conn = self.conn()?;
        self.get_note_summary_with_conn(&conn, note_id, mcp_only)
    }

    pub fn read_note(
        &self,
        note_id: &str,
        section_id: Option<&str>,
        max_chars: Option<usize>,
        mcp_only: bool,
    ) -> CoreResult<NoteDetail> {
        let conn = self.conn()?;
        let (mut summary, root_canonical, mcp_exposed, fm_str) = {
            let mut stmt = conn.prepare_cached(
                r#"
                SELECT
                    n.id,
                    n.root_id,
                    r.display_name,
                    r.canonical_path,
                    r.read_only,
                    r.mcp_exposed,
                    n.relative_path,
                    n.title,
                    n.mtime,
                    n.size,
                    n.content_hash,
                    n.warnings_json,
                    n.frontmatter_json
                FROM notes n
                JOIN roots r ON r.id = n.root_id
                WHERE n.id = ?1
                "#,
            )?;
            stmt.query_row(params![note_id], |row| {
                let root_canonical: String = row.get(3)?;
                let read_only = row.get::<_, i64>(4)? != 0;
                let mcp_exposed = row.get::<_, i64>(5)? != 0;
                let rel_path: String = row.get(6)?;
                let abs_path = Path::new(&root_canonical)
                    .join(&rel_path)
                    .to_string_lossy()
                    .to_string();
                let warnings_str: String = row.get(11)?;
                let warnings: Vec<String> = serde_json::from_str(&warnings_str).unwrap_or_default();
                let fm_str: String = row.get(12)?;

                Ok((
                    NoteSummary {
                        id: row.get(0)?,
                        root_id: row.get(1)?,
                        root_name: row.get(2)?,
                        relative_path: rel_path,
                        absolute_path: abs_path,
                        title: row.get(7)?,
                        mtime: row.get(8)?,
                        size: row.get::<_, i64>(9)? as u64,
                        content_hash: row.get(10)?,
                        read_only,
                        categories: Vec::new(),
                        warnings,
                    },
                    root_canonical,
                    mcp_exposed,
                    fm_str,
                ))
            })
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Note not found: {note_id}")))?
        };

        if mcp_only && !mcp_exposed {
            return Err(CoreError::SecurityViolation(
                "This note belongs to a root folder that is not exposed to MCP".to_string(),
            ));
        }

        self.attach_categories_to_notes(&conn, std::slice::from_mut(&mut summary))?;
        let frontmatter: serde_json::Value =
            serde_json::from_str(&fm_str).unwrap_or_else(|_| serde_json::json!({}));
        let sections = self.list_note_sections(&conn, note_id)?;

        // Security check: verify file on disk is still inside canonical root
        let canonical_root = std::fs::canonicalize(&root_canonical)?;
        let file_path = canonical_root.join(&summary.relative_path);
        let canonical_file = std::fs::canonicalize(&file_path).map_err(|_| {
            CoreError::NotFound(format!(
                "Note file missing on disk: {}",
                summary.absolute_path
            ))
        })?;
        if !canonical_file.starts_with(&canonical_root) {
            return Err(CoreError::SecurityViolation(
                "Note file escapes registered root boundary".to_string(),
            ));
        }

        let mut content = if let Some(sec_id) = section_id.filter(|s| !s.trim().is_empty()) {
            let sec_body: Option<(String, String)> = conn
                .prepare_cached("SELECT heading, body FROM sections WHERE id = ?1 AND note_id = ?2")?
                .query_row(params![sec_id, note_id], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            match sec_body {
                Some((heading, body)) => format!("## {heading}\n\n{body}"),
                None => std::fs::read_to_string(&canonical_file)?,
            }
        } else {
            std::fs::read_to_string(&canonical_file)?
        };

        if let Some(max_c) = max_chars {
            if content.chars().count() > max_c {
                content = content.chars().take(max_c).collect::<String>();
                content.push_str("\n\n... [truncated]");
            }
        }

        // Refresh hash from current disk content if reading full note
        if section_id.is_none() && max_chars.is_none() {
            summary.content_hash = compute_sha256(content.as_bytes());
        }

        let read_only = summary.read_only;
        Ok(NoteDetail {
            note: summary,
            content,
            frontmatter,
            sections,
            read_only,
        })
    }

    pub fn get_note_metadata(&self, note_id: &str, mcp_only: bool) -> CoreResult<NoteMetadata> {
        let conn = self.conn()?;
        let summary = self.get_note_summary_with_conn(&conn, note_id, mcp_only)?;
        let fm_str: String = conn
            .prepare_cached("SELECT frontmatter_json FROM notes WHERE id = ?1")?
            .query_row(params![note_id], |r| r.get(0))?;
        let frontmatter: serde_json::Value =
            serde_json::from_str(&fm_str).unwrap_or_else(|_| serde_json::json!({}));
        let sections = self.list_note_sections(&conn, note_id)?;
        let read_only = summary.read_only;

        Ok(NoteMetadata {
            note: summary,
            frontmatter,
            sections,
            read_only,
        })
    }

    pub fn get_related_notes(
        &self,
        note_id: &str,
        limit: usize,
        mcp_only: bool,
    ) -> CoreResult<Vec<NoteSummary>> {
        self.get_related_notes_scoped(note_id, limit, mcp_only, false)
    }

    pub fn get_related_notes_scoped(
        &self,
        note_id: &str,
        limit: usize,
        mcp_only: bool,
        same_root_only: bool,
    ) -> CoreResult<Vec<NoteSummary>> {
        let conn = self.conn()?;
        let target = self.get_note_summary_with_conn(&conn, note_id, mcp_only)?;
        let limit = limit.clamp(1, 50);

        let map_summary_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<NoteSummary> {
            let root_canonical: String = row.get(3)?;
            let rel_path: String = row.get(5)?;
            let abs_path = Path::new(&root_canonical)
                .join(&rel_path)
                .to_string_lossy()
                .to_string();
            let warnings_str: String = row.get(10)?;
            let warnings: Vec<String> = serde_json::from_str(&warnings_str).unwrap_or_default();

            Ok(NoteSummary {
                id: row.get(0)?,
                root_id: row.get(1)?,
                root_name: row.get(2)?,
                relative_path: rel_path,
                absolute_path: abs_path,
                title: row.get(6)?,
                mtime: row.get(7)?,
                size: row.get::<_, i64>(8)? as u64,
                content_hash: row.get(9)?,
                read_only: row.get::<_, i64>(4)? != 0,
                categories: Vec::new(),
                warnings,
            })
        };

        // Phase 1: Indexed lookup of notes sharing at least one category (avoids O(N*K) Cartesian product)
        let mut shared_sql = String::from(
            r#"
            WITH shared AS (
                SELECT nc2.note_id, COUNT(*) AS shared_cats
                FROM note_categories nc1
                JOIN note_categories nc2
                  ON nc2.category_id = nc1.category_id
                 AND nc2.note_id != ?1
                WHERE nc1.note_id = ?1
                GROUP BY nc2.note_id
            )
            SELECT
                n.id,
                n.root_id,
                r.display_name,
                r.canonical_path,
                r.read_only,
                n.relative_path,
                n.title,
                n.mtime,
                n.size,
                n.content_hash,
                n.warnings_json
            FROM shared sh
            JOIN notes n ON n.id = sh.note_id
            JOIN roots r ON r.id = n.root_id
            WHERE r.enabled = 1
            "#,
        );
        if mcp_only {
            shared_sql.push_str(" AND r.mcp_exposed = 1 ");
        }
        if same_root_only {
            shared_sql.push_str(" AND n.root_id = ?2 ");
        }
        shared_sql.push_str(
            " ORDER BY sh.shared_cats DESC, (n.root_id = ?2) DESC, n.mtime DESC LIMIT ?3 ",
        );

        let mut notes = Vec::with_capacity(limit);
        {
            let mut stmt = conn.prepare_cached(&shared_sql)?;
            let rows = stmt.query_map(
                params![note_id, &target.root_id, limit as i64],
                map_summary_row,
            )?;
            for r in rows {
                notes.push(r?);
            }
        }

        // Phase 2: If fewer than `limit` notes share categories, fill remaining slots with recent notes
        if notes.len() < limit {
            let remaining = limit - notes.len();
            let mut excluded: Vec<SqlValue> = Vec::with_capacity(notes.len() + 4);
            excluded.push(SqlValue::Text(note_id.to_string()));
            for n in &notes {
                excluded.push(SqlValue::Text(n.id.clone()));
            }

            let mut fill_sql = String::from(
                r#"
                SELECT
                    n.id,
                    n.root_id,
                    r.display_name,
                    r.canonical_path,
                    r.read_only,
                    n.relative_path,
                    n.title,
                    n.mtime,
                    n.size,
                    n.content_hash,
                    n.warnings_json
                FROM notes n
                JOIN roots r ON r.id = n.root_id
                WHERE r.enabled = 1 AND n.id NOT IN (
                "#,
            );
            for i in 0..excluded.len() {
                if i > 0 {
                    fill_sql.push(',');
                }
                fill_sql.push('?');
            }
            fill_sql.push(')');
            if mcp_only {
                fill_sql.push_str(" AND r.mcp_exposed = 1 ");
            }
            if same_root_only {
                fill_sql.push_str(" AND n.root_id = ? ");
                excluded.push(SqlValue::Text(target.root_id.clone()));
            }
            fill_sql.push_str(" ORDER BY (n.root_id = ?) DESC, n.mtime DESC LIMIT ? ");
            excluded.push(SqlValue::Text(target.root_id.clone()));
            excluded.push(SqlValue::Integer(remaining as i64));

            let mut stmt = conn.prepare(&fill_sql)?;
            let rows = stmt.query_map(params_from_iter(excluded), map_summary_row)?;
            for r in rows {
                notes.push(r?);
            }
        }

        self.attach_categories_to_notes(&conn, &mut notes)?;
        Ok(notes)
    }

    fn list_note_sections(
        &self,
        conn: &Connection,
        note_id: &str,
    ) -> CoreResult<Vec<SectionHeading>> {
        let mut stmt = conn.prepare_cached(
            r#"
            SELECT id, section_index, heading, heading_level, start_line, end_line
            FROM sections
            WHERE note_id = ?1
            ORDER BY section_index ASC
            "#,
        )?;
        let rows = stmt.query_map(params![note_id], |row| {
            Ok(SectionHeading {
                id: row.get(0)?,
                section_index: row.get::<_, i64>(1)? as usize,
                heading: row.get(2)?,
                heading_level: row.get::<_, i64>(3)? as u8,
                start_line: row.get::<_, i64>(4)? as usize,
                end_line: row.get::<_, i64>(5)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    fn attach_categories_to_notes(
        &self,
        conn: &Connection,
        notes: &mut [NoteSummary],
    ) -> CoreResult<()> {
        if notes.is_empty() {
            return Ok(());
        }

        let mut unique_ids: Vec<&str> = Vec::with_capacity(notes.len());
        let mut seen: HashSet<&str> = HashSet::with_capacity(notes.len());
        for note in notes.iter() {
            if seen.insert(note.id.as_str()) {
                unique_ids.push(note.id.as_str());
            }
        }

        let mut by_note: HashMap<String, Vec<CategoryBadge>> =
            HashMap::with_capacity(unique_ids.len());

        for chunk in unique_ids.chunks(500) {
            let mut sql = String::from(
                r#"
                SELECT nc.note_id, c.id, c.name, c.kind
                FROM note_categories nc
                JOIN categories c ON c.id = nc.category_id
                WHERE nc.note_id IN (
                "#,
            );
            for i in 0..chunk.len() {
                if i > 0 {
                    sql.push(',');
                }
                sql.push('?');
            }
            sql.push_str(
                r#"
                )
                ORDER BY nc.note_id, CASE c.kind WHEN 'virtual' THEN 0 WHEN 'frontmatter' THEN 1 ELSE 2 END, c.name ASC
                "#,
            );

            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter().copied()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    CategoryBadge {
                        id: row.get(1)?,
                        name: row.get(2)?,
                        kind: row.get(3)?,
                    },
                ))
            })?;
            for r in rows {
                let (note_id, badge) = r?;
                by_note.entry(note_id).or_default().push(badge);
            }
        }

        for note in notes.iter_mut() {
            if let Some(badges) = by_note.get(&note.id) {
                note.categories = badges.clone();
            }
        }
        Ok(())
    }

    // =========================================================================
    // Safe Relative Asset & Note Resolution (F-02 / Section 6)
    // =========================================================================

    fn resolve_relative_target(
        &self,
        conn: &Connection,
        note_id: &str,
        raw_rel_path: &str,
        not_found_prefix: &str,
    ) -> CoreResult<(String, PathBuf, PathBuf, String)> {
        let cleaned = raw_rel_path
            .trim()
            .split('#')
            .next()
            .unwrap_or("")
            .split('?')
            .next()
            .unwrap_or("")
            .trim();

        if cleaned.is_empty() {
            return Err(CoreError::InvalidPath("Empty relative path".to_string()));
        }

        // Reject external or dangerous schemes
        let lower = cleaned.to_ascii_lowercase();
        if lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("javascript:")
            || lower.starts_with("data:")
            || lower.starts_with("file:")
            || lower.starts_with("mailto:")
            || lower.starts_with("tel:")
        {
            return Err(CoreError::SecurityViolation(format!(
                "Disallowed scheme in relative path resolver: {cleaned}"
            )));
        }

        let (root_id, canonical_root_str, rel_path): (String, String, String) = conn
            .prepare_cached(
                r#"
                SELECT r.id, r.canonical_path, n.relative_path
                FROM notes n
                JOIN roots r ON r.id = n.root_id
                WHERE n.id = ?1
                "#,
            )?
            .query_row(params![note_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("Note not found: {note_id}")))?;

        let canonical_root = std::fs::canonicalize(&canonical_root_str)?;
        let note_abs_path = canonical_root.join(&rel_path);
        let note_dir = note_abs_path.parent().unwrap_or(&canonical_root);

        let canonical_target = resolve_candidate_inside_root(&canonical_root, note_dir, cleaned)
            .ok_or_else(|| CoreError::NotFound(format!("{not_found_prefix}: {cleaned}")))?;

        // Enforce strict boundary inside canonical_root
        if !canonical_target.starts_with(&canonical_root) {
            return Err(CoreError::SecurityViolation(format!(
                "Relative path escapes registered root folder: {cleaned}"
            )));
        }

        Ok((root_id, canonical_root, canonical_target, cleaned.to_string()))
    }

    pub fn resolve_relative_asset(&self, note_id: &str, asset_rel_path: &str) -> CoreResult<String> {
        let canonical_asset = {
            let conn = self.conn()?;
            let (_, _, target, _) = self.resolve_relative_target(
                &conn,
                note_id,
                asset_rel_path,
                "Relative asset not found",
            )?;
            target
        };

        let meta = std::fs::metadata(&canonical_asset)?;
        if meta.len() > 15 * 1024 * 1024 {
            return Err(CoreError::InvalidPath(
                "Asset exceeds 15MB inline limit".to_string(),
            ));
        }

        let ext = canonical_asset
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        let mime = match ext.as_str() {
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "bmp" => "image/bmp",
            "avif" => "image/avif",
            _ => {
                return Err(CoreError::SecurityViolation(format!(
                    "Unsupported asset file extension: .{ext}"
                )))
            }
        };

        let bytes = std::fs::read(&canonical_asset)?;
        let encoded = BASE64_STANDARD.encode(&bytes);
        Ok(format!("data:{mime};base64,{encoded}"))
    }

    /// Resolve a relative Markdown link from `note_id` within the same root and return its `note_id`.
    /// Indexes newly added Markdown files inside the root on demand when not yet in SQLite.
    pub fn resolve_relative_note(&self, note_id: &str, note_rel_path: &str) -> CoreResult<String> {
        let mut conn = self.conn()?;
        let (root_id, canonical_root, canonical_target, cleaned) = self.resolve_relative_target(
            &conn,
            note_id,
            note_rel_path,
            "リンク先のノートが見つかりません",
        )?;

        let is_markdown = canonical_target
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"));
        if !canonical_target.is_file() || !is_markdown {
            return Err(CoreError::InvalidPath(format!(
                "Markdownファイルではありません: {cleaned}"
            )));
        }

        let target_rel = normalize_rel_path(
            canonical_target
                .strip_prefix(&canonical_root)
                .map_err(|_| CoreError::SecurityViolation("Target path outside root".to_string()))?,
        );

        let existing_id: Option<String> = conn
            .prepare_cached("SELECT id FROM notes WHERE root_id = ?1 AND relative_path = ?2")?
            .query_row(params![&root_id, &target_rel], |r| r.get(0))
            .optional()?;
        if let Some(id) = existing_id {
            return Ok(id);
        }

        let root = self.get_root_with_conn(&conn, &root_id)?;
        let file_name = canonical_target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let globset = build_exclude_globset(&root.exclude_globs);
        if is_excluded_path(&target_rel, &file_name, &globset) {
            return Err(CoreError::SecurityViolation(format!(
                "リンク先は除外パターンに一致するため開けません: {cleaned}"
            )));
        }

        let meta = std::fs::metadata(&canonical_target)?;
        if meta.len() > MAX_NOTE_SIZE_BYTES {
            return Err(CoreError::InvalidPath(format!(
                "ファイルサイズが上限(10MB)を超えています: {cleaned}"
            )));
        }

        index_single_note_file(&mut conn, &root, &target_rel)
    }

    // =========================================================================
    // Safe Editing & Conflict Detection (F-09)
    // =========================================================================

    pub fn save_note(&self, input: &SaveNoteInput) -> CoreResult<SaveResult> {
        // All desktop windows share this core. Keep the hash check, write and reindex together.
        let _guard = self.save_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut conn = self.conn()?;
        let summary = self.get_note_summary_with_conn(&conn, &input.note_id, false)?;
        let root = self.get_root_with_conn(&conn, &summary.root_id)?;
        if root.read_only {
            return Err(CoreError::ReadOnlyRoot(format!(
                "Root '{}' is configured as read-only. Enable writing in folder settings to save changes.",
                root.display_name
            )));
        }

        let canonical_root = std::fs::canonicalize(&root.canonical_path)?;
        let target_path = canonical_root.join(&summary.relative_path);
        let canonical_file = std::fs::canonicalize(&target_path)?;
        if !canonical_file.starts_with(&canonical_root) {
            return Err(CoreError::SecurityViolation(
                "Target file escapes registered root".to_string(),
            ));
        }

        let current_bytes = std::fs::read(&canonical_file)?;
        let current_hash = compute_sha256(&current_bytes);

        if !input.force && current_hash != input.expected_hash {
            let disk_content = String::from_utf8_lossy(&current_bytes).to_string();
            let disk_mtime = std::fs::metadata(&canonical_file)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            return Err(CoreError::Conflict {
                note_id: input.note_id.clone(),
                expected_hash: input.expected_hash.clone(),
                actual_hash: current_hash,
                disk_content,
                disk_mtime,
            });
        }

        // Write atomically via temporary file in the same directory
        let parent_dir = canonical_file.parent().unwrap_or(&canonical_root);
        let tmp_name = format!(".fastmarkdown-tmp-{}", Uuid::new_v4());
        let tmp_path = parent_dir.join(tmp_name);
        std::fs::write(&tmp_path, input.content.as_bytes())?;
        std::fs::rename(&tmp_path, &canonical_file)?;

        index_single_note_file(&mut conn, &root, &summary.relative_path)?;
        let updated = self.get_note_summary_with_conn(&conn, &input.note_id, false)?;

        Ok(SaveResult {
            content_hash: updated.content_hash.clone(),
            mtime: updated.mtime,
            note: updated,
        })
    }

    pub fn save_note_as(&self, input: &SaveNoteAsInput) -> CoreResult<SaveResult> {
        let _guard = self.save_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut conn = self.conn()?;
        let summary = self.get_note_summary_with_conn(&conn, &input.note_id, false)?;
        let root = self.get_root_with_conn(&conn, &summary.root_id)?;
        if root.read_only {
            return Err(CoreError::ReadOnlyRoot(format!(
                "Root '{}' is read-only",
                root.display_name
            )));
        }

        let canonical_root = std::fs::canonicalize(&root.canonical_path)?;
        let mut rel = input.new_relative_path.trim().trim_start_matches('/').to_string();
        if !rel.ends_with(".md") && !rel.ends_with(".markdown") {
            rel.push_str(".md");
        }
        if rel.contains("..") {
            return Err(CoreError::SecurityViolation(
                "Relative path cannot contain '..'".to_string(),
            ));
        }

        let target_path = canonical_root.join(&rel);
        if let Some(parent) = target_path.parent() {
            std::fs::create_dir_all(parent)?;
            let canonical_parent = std::fs::canonicalize(parent)?;
            if !canonical_parent.starts_with(&canonical_root) {
                return Err(CoreError::SecurityViolation(
                    "Target directory escapes root boundary".to_string(),
                ));
            }
        }

        let mut tmp = tempfile::NamedTempFile::new_in(target_path.parent().unwrap_or(&canonical_root))?;
        std::io::Write::write_all(&mut tmp, input.content.as_bytes())?;
        tmp.persist_noclobber(&target_path).map_err(|err| {
            if err.error.kind() == std::io::ErrorKind::AlreadyExists {
                CoreError::InvalidPath(format!("「{rel}」は既に存在します。別のファイル名を指定してください。"))
            } else {
                CoreError::Io(err.error)
            }
        })?;

        let normalized_rel = normalize_rel_path(Path::new(&rel));
        let new_note_id = index_single_note_file(&mut conn, &root, &normalized_rel)?;
        let new_summary = self.get_note_summary_with_conn(&conn, &new_note_id, false)?;

        Ok(SaveResult {
            content_hash: new_summary.content_hash.clone(),
            mtime: new_summary.mtime,
            note: new_summary,
        })
    }

    // =========================================================================
    // Categories & Virtual Categories (F-05)
    // =========================================================================

    pub fn list_categories(
        &self,
        root_id: Option<&str>,
        mcp_only: bool,
    ) -> CoreResult<Vec<CategoryInfo>> {
        let conn = self.conn()?;
        let mut sql = String::from(
            r#"
            SELECT
                c.id,
                c.name,
                c.kind,
                COUNT(DISTINCT n.id) AS note_count
            FROM categories c
            JOIN note_categories nc ON nc.category_id = c.id
            JOIN notes n ON n.id = nc.note_id
            JOIN roots r ON r.id = n.root_id
            WHERE r.enabled = 1
            "#,
        );
        let mut params: Vec<SqlValue> = Vec::new();
        if mcp_only {
            sql.push_str(" AND r.mcp_exposed = 1 ");
        }
        if let Some(rid) = root_id.filter(|s| !s.trim().is_empty()) {
            sql.push_str(" AND n.root_id = ? ");
            params.push(SqlValue::Text(rid.trim().to_string()));
        }
        sql.push_str(
            " GROUP BY c.id HAVING note_count > 0 ORDER BY CASE c.kind WHEN 'virtual' THEN 0 WHEN 'frontmatter' THEN 1 ELSE 2 END, c.name ASC ",
        );

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(params), |row| {
            Ok(CategoryInfo {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                note_count: row.get::<_, i64>(3)? as usize,
            })
        })?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn add_virtual_category(
        &self,
        note_id: &str,
        category_name: &str,
    ) -> CoreResult<NoteSummary> {
        let trimmed = category_name.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidPath(
                "Category name cannot be empty".to_string(),
            ));
        }
        let conn = self.conn()?;
        let _ = self.get_note_summary_with_conn(&conn, note_id, false)?;
        let cat_id = ensure_category(&conn, trimmed, "virtual")?;
        conn.prepare_cached(
            "INSERT OR IGNORE INTO note_categories (note_id, category_id, source) VALUES (?1, ?2, 'virtual')",
        )?
        .execute(params![note_id, cat_id])?;
        self.get_note_summary_with_conn(&conn, note_id, false)
    }

    pub fn remove_virtual_category(
        &self,
        note_id: &str,
        category_id_or_name: &str,
    ) -> CoreResult<NoteSummary> {
        let conn = self.conn()?;
        conn.prepare_cached(
            r#"
            DELETE FROM note_categories
            WHERE note_id = ?1
              AND source = 'virtual'
              AND category_id IN (
                  SELECT id FROM categories WHERE (id = ?2 OR LOWER(name) = LOWER(?2)) AND kind = 'virtual'
              )
            "#,
        )?
        .execute(params![note_id, category_id_or_name.trim()])?;
        cleanup_orphan_categories(&conn)?;
        self.get_note_summary_with_conn(&conn, note_id, false)
    }

    pub fn export_virtual_categories(&self) -> CoreResult<VirtualCategoriesExport> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            r#"
            SELECT r.canonical_path, n.relative_path, n.title, c.name
            FROM note_categories nc
            JOIN categories c ON c.id = nc.category_id
            JOIN notes n ON n.id = nc.note_id
            JOIN roots r ON r.id = n.root_id
            WHERE nc.source = 'virtual' AND c.kind = 'virtual'
            ORDER BY r.canonical_path, n.relative_path, c.name
            "#,
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(VirtualCategoryMapping {
                root_canonical_path: row.get(0)?,
                relative_path: row.get(1)?,
                note_title: row.get(2)?,
                category_name: row.get(3)?,
            })
        })?;
        let mut mappings = Vec::new();
        for r in rows {
            mappings.push(r?);
        }
        Ok(VirtualCategoriesExport {
            version: 1,
            exported_at: Utc::now().timestamp(),
            mappings,
        })
    }

    pub fn import_virtual_categories(
        &self,
        export: &VirtualCategoriesExport,
    ) -> CoreResult<usize> {
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let mut restored = 0usize;
        for m in &export.mappings {
            let note_id: Option<String> = tx
                .prepare_cached(
                    r#"
                    SELECT n.id
                    FROM notes n
                    JOIN roots r ON r.id = n.root_id
                    WHERE r.canonical_path = ?1 AND n.relative_path = ?2
                    "#,
                )?
                .query_row(params![&m.root_canonical_path, &m.relative_path], |row| {
                    row.get(0)
                })
                .optional()?;

            if let Some(nid) = note_id {
                let cat_id = ensure_category(&tx, &m.category_name, "virtual")?;
                let changed = tx
                    .prepare_cached(
                        "INSERT OR IGNORE INTO note_categories (note_id, category_id, source) VALUES (?1, ?2, 'virtual')",
                    )?
                    .execute(params![nid, cat_id])?;
                restored += changed;
            }
        }
        tx.commit()?;
        Ok(restored)
    }

    // =========================================================================
    // Settings / UI State / Open Note Bridge
    // =========================================================================

    pub fn get_setting(&self, key: &str) -> CoreResult<Option<String>> {
        let conn = self.conn()?;
        let val = conn
            .prepare_cached("SELECT value FROM app_settings WHERE key = ?1")?
            .query_row(params![key], |r| r.get(0))
            .optional()?;
        Ok(val)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> CoreResult<()> {
        let conn = self.conn()?;
        conn.prepare_cached(
            r#"
            INSERT INTO app_settings (key, value) VALUES (?1, ?2)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            "#,
        )?
        .execute(params![key, value])?;
        Ok(())
    }

    pub fn toggle_bookmark(&self, note_id: &str) -> CoreResult<Vec<String>> {
        self.update_bookmarks(note_id, false)
    }

    pub fn update_bookmarks(&self, note_id: &str, only_if_uninitialized: bool) -> CoreResult<Vec<String>> {
        let mut conn = self.conn()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let existing_raw: Option<String> = tx
            .prepare_cached("SELECT value FROM app_settings WHERE key = 'bookmarks_v1'")?
            .query_row([], |r| r.get(0))
            .optional()?;
        if only_if_uninitialized {
            if let Some(raw) = &existing_raw {
                return Ok(serde_json::from_str(raw)?);
            }
        }
        let mut bookmarks: Vec<String> = existing_raw
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if let Some(pos) = bookmarks.iter().position(|id| id == note_id) {
            bookmarks.remove(pos);
        } else {
            bookmarks.push(note_id.to_string());
        }
        let serialized = serde_json::to_string(&bookmarks)?;
        tx.prepare_cached(
            r#"
            INSERT INTO app_settings (key, value) VALUES ('bookmarks_v1', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            "#,
        )?
        .execute(params![serialized])?;
        tx.commit()?;
        Ok(bookmarks)
    }

    pub fn get_note_root_id(&self, note_id: &str) -> CoreResult<Option<String>> {
        let conn = self.conn()?;
        let root_id: Option<String> = conn
            .prepare_cached("SELECT root_id FROM notes WHERE id = ?1")?
            .query_row(params![note_id], |r| r.get(0))
            .optional()?;
        Ok(root_id)
    }

    pub fn request_open_note(
        &self,
        note_id: &str,
        line: Option<usize>,
    ) -> CoreResult<OpenNoteRequest> {
        let conn = self.conn()?;
        let summary = self.get_note_summary_with_conn(&conn, note_id, false)?;
        let req = OpenNoteRequest {
            note_id: summary.id,
            line,
            requested_at: Utc::now().timestamp_millis(),
        };
        let json_str = serde_json::to_string(&req)?;
        conn.prepare_cached(
            r#"
            INSERT INTO app_settings (key, value) VALUES ('pending_open_note', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            "#,
        )?
        .execute(params![&json_str])?;
        Ok(req)
    }

    pub fn consume_open_note_request(&self) -> CoreResult<Option<OpenNoteRequest>> {
        let conn = self.conn()?;
        let val: Option<String> = conn
            .prepare_cached("SELECT value FROM app_settings WHERE key = 'pending_open_note'")?
            .query_row([], |r| r.get(0))
            .optional()?;
        if let Some(json_str) = val {
            let taken = conn.prepare_cached(
                "DELETE FROM app_settings WHERE key = 'pending_open_note' AND value = ?1",
            )?.execute([&json_str])?;
            if taken == 0 { return Ok(None); }
            let parsed: OpenNoteRequest = serde_json::from_str(&json_str)?;
            return Ok(Some(parsed));
        }
        Ok(None)
    }

    // =========================================================================
    // Study Annotations & Reading States (Non-destructive SQLite persistence)
    // =========================================================================

    fn get_annotation_with_conn(
        &self,
        conn: &Connection,
        annotation_id: &str,
    ) -> CoreResult<NoteAnnotation> {
        conn.prepare_cached(
            r#"
            SELECT
                a.id,
                a.note_id,
                n.title,
                n.relative_path,
                r.display_name,
                a.kind,
                a.quote,
                a.prefix,
                a.suffix,
                a.start_offset,
                a.end_offset,
                a.heading,
                a.start_line,
                a.comment,
                a.resolved,
                a.created_at,
                a.updated_at
            FROM note_annotations a
            JOIN notes n ON n.id = a.note_id
            JOIN roots r ON r.id = n.root_id
            WHERE a.id = ?1 AND r.enabled = 1
            "#,
        )?
        .query_row(params![annotation_id], row_to_annotation)
        .optional()?
        .ok_or_else(|| CoreError::NotFound(format!("Annotation not found: {annotation_id}")))
    }

    pub fn list_annotations(
        &self,
        filter: &ListAnnotationsFilter,
    ) -> CoreResult<Vec<NoteAnnotation>> {
        let conn = self.conn()?;
        let mut sql = String::from(
            r#"
            SELECT
                a.id,
                a.note_id,
                n.title,
                n.relative_path,
                r.display_name,
                a.kind,
                a.quote,
                a.prefix,
                a.suffix,
                a.start_offset,
                a.end_offset,
                a.heading,
                a.start_line,
                a.comment,
                a.resolved,
                a.created_at,
                a.updated_at
            FROM note_annotations a
            JOIN notes n ON n.id = a.note_id
            JOIN roots r ON r.id = n.root_id
            WHERE r.enabled = 1
            "#,
        );
        let mut params: Vec<SqlValue> = Vec::new();

        if let Some(note_id) = filter.note_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
        {
            sql.push_str(" AND a.note_id = ? ");
            params.push(SqlValue::Text(note_id.to_string()));
        }
        if let Some(root_id) = filter.root_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
        {
            sql.push_str(" AND n.root_id = ? ");
            params.push(SqlValue::Text(root_id.to_string()));
        }
        if let Some(kind) = filter.kind.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let valid_kind = validate_annotation_kind(kind)?;
            sql.push_str(" AND a.kind = ? ");
            params.push(SqlValue::Text(valid_kind.to_string()));
        }
        if filter.unresolved_only == Some(true) {
            sql.push_str(" AND a.resolved = 0 ");
        }
        if let Some(query) = filter.query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let like_pat = format!("%{}%", escape_like_pattern(query));
            sql.push_str(
                " AND (
                    LOWER(a.quote) LIKE LOWER(?) ESCAPE '\\'
                    OR LOWER(a.comment) LIKE LOWER(?) ESCAPE '\\'
                    OR LOWER(a.heading) LIKE LOWER(?) ESCAPE '\\'
                    OR LOWER(n.title) LIKE LOWER(?) ESCAPE '\\'
                ) ",
            );
            for _ in 0..4 {
                params.push(SqlValue::Text(like_pat.clone()));
            }
        }

        if filter.note_id.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            sql.push_str(" ORDER BY a.start_offset ASC, a.created_at ASC ");
        } else {
            sql.push_str(" ORDER BY a.resolved ASC, a.updated_at DESC ");
        }

        let limit = filter.limit.unwrap_or(500).clamp(1, 2000);
        sql.push_str(" LIMIT ? ");
        params.push(SqlValue::Integer(limit as i64));

        let mut stmt = conn.prepare_cached(&sql)?;
        let rows = stmt.query_map(params_from_iter(params), row_to_annotation)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn create_annotation(&self, input: &CreateAnnotationInput) -> CoreResult<NoteAnnotation> {
        let kind = validate_annotation_kind(&input.kind)?;
        if input.quote.trim().is_empty() {
            return Err(CoreError::InvalidInput(
                "Annotation quote cannot be empty".to_string(),
            ));
        }

        let conn = self.conn()?;
        let _ = self.get_note_summary_with_conn(&conn, &input.note_id, false)?;

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp_millis();
        let quote = clamp_chars(&input.quote, 4000);
        let prefix = clamp_chars(&input.prefix, 128);
        let suffix = clamp_chars(&input.suffix, 128);
        let heading = clamp_chars(&input.heading, 300);
        let comment = clamp_chars(input.comment.trim(), 10000);
        let start_offset = input.start_offset;
        let end_offset = input.end_offset.max(start_offset);
        let start_line = input.start_line.max(1);

        conn.prepare_cached(
            r#"
            INSERT INTO note_annotations (
                id, note_id, kind, quote, prefix, suffix,
                start_offset, end_offset, heading, start_line,
                comment, resolved, created_at, updated_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, ?12, ?12)
            "#,
        )?
        .execute(params![
            &id,
            &input.note_id,
            kind,
            &quote,
            &prefix,
            &suffix,
            start_offset as i64,
            end_offset as i64,
            &heading,
            start_line as i64,
            &comment,
            now,
        ])?;

        self.get_annotation_with_conn(&conn, &id)
    }

    pub fn update_annotation(&self, input: &UpdateAnnotationInput) -> CoreResult<NoteAnnotation> {
        let conn = self.conn()?;
        let existing = self.get_annotation_with_conn(&conn, &input.id)?;

        let next_kind = match &input.kind {
            Some(k) => validate_annotation_kind(k)?.to_string(),
            None => existing.kind,
        };
        let next_comment = match &input.comment {
            Some(c) => clamp_chars(c.trim(), 10000),
            None => existing.comment,
        };
        let next_resolved = input.resolved.unwrap_or(existing.resolved);
        let now = Utc::now().timestamp_millis();

        conn.prepare_cached(
            r#"
            UPDATE note_annotations
            SET kind = ?1, comment = ?2, resolved = ?3, updated_at = ?4
            WHERE id = ?5
            "#,
        )?
        .execute(params![
            &next_kind,
            &next_comment,
            if next_resolved { 1i64 } else { 0i64 },
            now,
            &input.id,
        ])?;

        self.get_annotation_with_conn(&conn, &input.id)
    }

    pub fn delete_annotation(&self, annotation_id: &str) -> CoreResult<String> {
        let conn = self.conn()?;
        let note_id: Option<String> = conn
            .prepare_cached("SELECT note_id FROM note_annotations WHERE id = ?1")?
            .query_row(params![annotation_id], |r| r.get(0))
            .optional()?;
        let Some(note_id) = note_id else {
            return Err(CoreError::NotFound(format!(
                "Annotation not found: {annotation_id}"
            )));
        };
        conn.prepare_cached("DELETE FROM note_annotations WHERE id = ?1")?
            .execute(params![annotation_id])?;
        Ok(note_id)
    }

    pub fn list_reading_states(
        &self,
        root_id: Option<&str>,
    ) -> CoreResult<Vec<NoteReadingState>> {
        let conn = self.conn()?;
        let mut sql = String::from(
            r#"
            SELECT rs.note_id, rs.status, rs.updated_at
            FROM note_reading_states rs
            JOIN notes n ON n.id = rs.note_id
            JOIN roots r ON r.id = n.root_id
            WHERE r.enabled = 1
            "#,
        );
        let mut params: Vec<SqlValue> = Vec::new();
        if let Some(rid) = root_id.map(str::trim).filter(|s| !s.is_empty()) {
            sql.push_str(" AND n.root_id = ? ");
            params.push(SqlValue::Text(rid.to_string()));
        }
        sql.push_str(" ORDER BY rs.updated_at DESC ");

        let mut stmt = conn.prepare_cached(&sql)?;
        let rows = stmt.query_map(params_from_iter(params), |row| {
            Ok(NoteReadingState {
                note_id: row.get(0)?,
                status: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn set_reading_state(&self, note_id: &str, status: &str) -> CoreResult<NoteReadingState> {
        let valid_status = validate_reading_status(status)?;
        let conn = self.conn()?;
        let _ = self.get_note_summary_with_conn(&conn, note_id, false)?;
        let now = Utc::now().timestamp_millis();

        conn.prepare_cached(
            r#"
            INSERT INTO note_reading_states (note_id, status, updated_at)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(note_id) DO UPDATE SET
                status = excluded.status,
                updated_at = excluded.updated_at
            "#,
        )?
        .execute(params![note_id, valid_status, now])?;

        Ok(NoteReadingState {
            note_id: note_id.to_string(),
            status: valid_status.to_string(),
            updated_at: now,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn desktop_queries_allow_omitted_mcp_filter() {
        let search: SearchQuery = serde_json::from_value(serde_json::json!({
            "query": "研究", "limit": 80
        })).unwrap();
        assert!(!search.mcp_only);
        let list: ListNotesFilter = serde_json::from_value(serde_json::json!({
            "sort": "mtime", "limit": 1000
        })).unwrap();
        assert!(!list.mcp_only);
        let exposed: SearchQuery = serde_json::from_value(serde_json::json!({
            "query": "研究", "mcp_only": true
        })).unwrap();
        assert!(exposed.mcp_only);
    }

    #[test]
    fn reopening_root_refreshes_notes_and_preserves_permissions() {
        let tmp = TempDir::new().unwrap();
        let folder = tmp.path().join("notes");
        fs::create_dir_all(&folder).unwrap();
        let core = AppCore::new(tmp.path().join("test.sqlite3")).unwrap();
        let input = CreateRootInput {
            path: folder.to_string_lossy().to_string(),
            display_name: Some("My notes".into()),
            read_only: Some(true),
            mcp_exposed: Some(false),
            exclude_globs: None,
        };
        let (original, _) = core.add_root(input.clone()).unwrap();
        fs::write(folder.join("new.md"), "# New note").unwrap();
        let (reopened, _) = core.add_root(CreateRootInput {
            read_only: Some(false),
            mcp_exposed: Some(true),
            ..input
        }).unwrap();
        assert_eq!(original.id, reopened.id);
        assert_eq!(core.list_roots().unwrap().len(), 1);
        assert_eq!(reopened.note_count, 1);
        assert!(reopened.read_only);
        assert!(!reopened.mcp_exposed);
    }

    #[test]
    fn metadata_list_preserves_yaml_types_without_reading_bodies() {
        let tmp = TempDir::new().unwrap();
        let folder = tmp.path().join("notes");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("research.md");
        fs::write(&path, "---\npublish_date: \"2026-11-07\"\nmaturity_score: 1.4000\nis_multimodal: 0.0000\ncategory: reasoning_looped_transformers\n---\n# Research").unwrap();
        let core = AppCore::new(tmp.path().join("metadata.sqlite3")).unwrap();
        core.add_root(CreateRootInput {
            path: folder.to_string_lossy().to_string(), display_name: None,
            read_only: None, mcp_exposed: None, exclude_globs: None,
        }).unwrap();
        fs::remove_file(path).unwrap();
        let rows = core.list_metadata().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["fields"]["publish_date"], "2026-11-07");
        assert_eq!(rows[0]["fields"]["maturity_score"], 1.4);
        assert_eq!(rows[0]["fields"]["is_multimodal"], 0.0);
    }

    #[test]
    fn test_m0_m3_end_to_end_indexing_japanese_trigram_and_short_fallback() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("test.sqlite3");
        let root_dir = tmp.path().join("research");
        fs::create_dir_all(root_dir.join("TTS")).unwrap();

        let md_content = r#"---
title: Matcha-TTS と Flow Matching
category: speech_synthesis
tags: [TTS, ODE]
---

# Matcha-TTS の概要

ニューラルネットワークで速度場を学習し、確率分布間の輸送をモデル化する。

$$
\mathcal{L}_{\mathrm{CFM}} = \mathbb{E}_{t,x_0,x_1}\left[\|v_\theta(x_t,t)-(x_1-x_0)\|^2\right]
$$

## CPU推論速度

CPUでの推論速度は非常に高速であり、リアルタイム合成が可能である。
"#;
        fs::write(root_dir.join("TTS/Matcha.md"), md_content).unwrap();

        let core = AppCore::new(db_path).unwrap();
        let (root, report) = core
            .add_root(CreateRootInput {
                path: root_dir.to_string_lossy().to_string(),
                display_name: Some("Research".to_string()),
                read_only: Some(false),
                mcp_exposed: Some(true),
                exclude_globs: None,
            })
            .unwrap();

        assert_eq!(report.indexed_notes, 1);
        assert_eq!(root.note_count, 1);

        // 1. 3+ char Japanese FTS5 trigram search
        let res_trigram = core
            .search_notes(&SearchQuery {
                query: "CPU推論速度".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(res_trigram.strategy, "fts5_trigram");
        assert!(!res_trigram.results.is_empty());
        assert_eq!(res_trigram.results[0].heading, "CPU推論速度");
        assert!(res_trigram.results[0].line >= 15);

        // 2. 1-2 char Japanese fallback search ("推論" = 2 chars, "速度" = 2 chars)
        let res_short = core
            .search_notes(&SearchQuery {
                query: "推論".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(res_short.strategy, "short_query_fallback");
        assert!(!res_short.results.is_empty());

        // 2b. Mixed long (>=3 chars) + short (1-2 chars) query uses indexed FTS5 hybrid search
        let res_hybrid = core
            .search_notes(&SearchQuery {
                query: "リアルタイム 高速".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(res_hybrid.strategy, "fts5_trigram_hybrid");
        assert_eq!(res_hybrid.results.len(), 1);
        assert_eq!(res_hybrid.results[0].heading, "CPU推論速度");

        // 3. Category filtering
        let res_cat = core
            .search_notes(&SearchQuery {
                query: "Flow Matching".to_string(),
                category: Some("speech_synthesis".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(res_cat.results.len(), 1);

        // 4. Virtual category addition & export
        let note_id = res_cat.results[0].note_id.clone();
        let updated_note = core.add_virtual_category(&note_id, "お気に入り論文").unwrap();
        assert!(updated_note
            .categories
            .iter()
            .any(|c| c.name == "お気に入り論文" && c.kind == "virtual"));

        let exported = core.export_virtual_categories().unwrap();
        assert_eq!(exported.mappings.len(), 1);
    }

    #[test]
    fn test_security_overlapping_roots_and_conflict_detection() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("sec.sqlite3");
        let parent_dir = tmp.path().join("workspace");
        let child_dir = parent_dir.join("sub");
        fs::create_dir_all(&child_dir).unwrap();
        fs::write(parent_dir.join("note.md"), "# Original\n\nInitial text.").unwrap();

        let core = AppCore::new(db_path).unwrap();
        let (_root, _) = core
            .add_root(CreateRootInput {
                path: parent_dir.to_string_lossy().to_string(),
                display_name: Some("Workspace".to_string()),
                read_only: Some(false),
                mcp_exposed: Some(true),
                exclude_globs: None,
            })
            .unwrap();

        // Overlapping child root should be rejected
        let dup_err = core.add_root(CreateRootInput {
            path: child_dir.to_string_lossy().to_string(),
            display_name: Some("Child".to_string()),
            read_only: None,
            mcp_exposed: None,
            exclude_globs: None,
        });
        assert!(matches!(dup_err, Err(CoreError::DuplicateRoot(_))));

        // Path traversal in asset resolver should be rejected
        let notes = core.list_notes(&ListNotesFilter::default()).unwrap();
        let note = &notes[0];
        let asset_err = core.resolve_relative_asset(&note.id, "../../../etc/passwd");
        assert!(asset_err.is_err());

        // External file edit should trigger Conflict when saving with stale expected_hash
        let stale_hash = note.content_hash.clone();
        fs::write(parent_dir.join("note.md"), "# Modified by VS Code\n\nExternal change.").unwrap();

        let conflict_res = core.save_note(&SaveNoteInput {
            note_id: note.id.clone(),
            content: "# My UI Edit\n\nUI change.".to_string(),
            expected_hash: stale_hash,
            force: false,
        });
        assert!(matches!(conflict_res, Err(CoreError::Conflict { .. })));
    }

    #[test]
    fn incremental_sync_changed_paths_updates_skips_and_deletes() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("inc.sqlite3");
        let root_dir = tmp.path().join("vault");
        fs::create_dir_all(&root_dir).unwrap();
        let note_a = root_dir.join("a.md");
        let note_b = root_dir.join("b.md");
        fs::write(&note_a, "# Note A\n\nInitial alpha content.").unwrap();
        fs::write(&note_b, "# Note B\n\nInitial beta content.").unwrap();

        let core = AppCore::new(db_path).unwrap();
        core.add_root(CreateRootInput {
            path: root_dir.to_string_lossy().to_string(),
            display_name: Some("Vault".to_string()),
            read_only: Some(false),
            mcp_exposed: Some(true),
            exclude_globs: None,
        })
        .unwrap();

        // No-op incremental sync on unchanged file reports zero changes
        let noop = core.sync_changed_paths(&[note_a.clone()]).unwrap();
        assert_eq!(noop.indexed_notes, 0);
        assert_eq!(noop.updated_notes, 0);
        assert_eq!(noop.removed_notes, 0);

        // Update file A and sync only A
        fs::write(&note_a, "# Note A\n\nUpdated gamma keyword inside alpha.").unwrap();
        let updated = core.sync_changed_paths(&[note_a.clone()]).unwrap();
        assert_eq!(updated.updated_notes, 1);
        let hits = core
            .search_notes(&SearchQuery {
                query: "gamma".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(hits.results.len(), 1);

        // Delete file B and sync only B
        fs::remove_file(&note_b).unwrap();
        let removed = core.sync_changed_paths(&[note_b]).unwrap();
        assert_eq!(removed.removed_notes, 1);
        assert_eq!(core.list_notes(&ListNotesFilter::default()).unwrap().len(), 1);
    }

    #[test]
    fn related_notes_ranks_shared_categories_and_fills_recent_notes() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("rel.sqlite3");
        let root_dir = tmp.path().join("notes");
        fs::create_dir_all(&root_dir).unwrap();
        fs::write(
            root_dir.join("target.md"),
            "---\ntags: [rust, sqlite]\n---\n# Target",
        )
        .unwrap();
        fs::write(
            root_dir.join("two_shared.md"),
            "---\ntags: [rust, sqlite]\n---\n# Two Shared",
        )
        .unwrap();
        fs::write(
            root_dir.join("one_shared.md"),
            "---\ntags: [rust]\n---\n# One Shared",
        )
        .unwrap();
        fs::write(root_dir.join("none_shared.md"), "# None Shared").unwrap();

        let core = AppCore::new(db_path).unwrap();
        core.add_root(CreateRootInput {
            path: root_dir.to_string_lossy().to_string(),
            display_name: Some("Notes".to_string()),
            read_only: Some(false),
            mcp_exposed: Some(true),
            exclude_globs: None,
        })
        .unwrap();

        let notes = core.list_notes(&ListNotesFilter::default()).unwrap();
        let target = notes.iter().find(|n| n.title == "Target").unwrap();
        let related = core.get_related_notes(&target.id, 3, false).unwrap();
        assert_eq!(related.len(), 3);
        assert_eq!(related[0].title, "Two Shared");
        assert_eq!(related[1].title, "One Shared");
        assert_eq!(related[2].title, "None Shared");
    }

    #[test]
    fn resolve_relative_note_handles_relative_encoded_japanese_parent_and_unindexed() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("links.sqlite3");
        let root_dir = tmp.path().join("vault");
        let sub_dir = root_dir.join("sub");
        let assets_dir = sub_dir.join("assets");
        fs::create_dir_all(&assets_dir).unwrap();

        fs::write(root_dir.join("sibling.md"), "# Sibling").unwrap();
        fs::write(sub_dir.join("main.md"), "# Main").unwrap();
        fs::write(sub_dir.join("ノート一覧.md"), "# ノート一覧").unwrap();
        fs::write(sub_dir.join("child.md"), "# Child").unwrap();
        fs::write(sub_dir.join("nested.md"), "# Nested").unwrap();
        fs::write(sub_dir.join("plain.txt"), "not markdown").unwrap();
        fs::write(sub_dir.join(".env.md"), "# Secret").unwrap();
        fs::write(
            assets_dir.join("fig 1.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 10 10\"></svg>",
        )
        .unwrap();

        let core = AppCore::new(db_path).unwrap();
        core.add_root(CreateRootInput {
            path: root_dir.to_string_lossy().to_string(),
            display_name: Some("Vault".to_string()),
            read_only: Some(false),
            mcp_exposed: Some(true),
            exclude_globs: None,
        })
        .unwrap();

        let notes = core.list_notes(&ListNotesFilter::default()).unwrap();
        let find_id = |title: &str| notes.iter().find(|n| n.title == title).unwrap().id.clone();
        let main_id = find_id("Main");
        let index_id = find_id("ノート一覧");
        let child_id = find_id("Child");
        let sibling_id = find_id("Sibling");
        let nested_id = find_id("Nested");

        assert_eq!(
            core.resolve_relative_note(&main_id, "./ノート一覧.md").unwrap(),
            index_id
        );
        assert_eq!(
            core.resolve_relative_note(
                &main_id,
                "./%E3%83%8E%E3%83%BC%E3%83%88%E4%B8%80%E8%A6%A7.md"
            )
            .unwrap(),
            index_id
        );
        assert_eq!(
            core.resolve_relative_note(&main_id, "./child.md#section-1").unwrap(),
            child_id
        );
        assert_eq!(
            core.resolve_relative_note(&main_id, "../sibling.md").unwrap(),
            sibling_id
        );
        assert_eq!(
            core.resolve_relative_note(&main_id, "/sub/nested.md").unwrap(),
            nested_id
        );

        // Newly written unindexed Markdown file inside root should be indexed on demand
        fs::write(sub_dir.join("fresh.markdown"), "# Fresh Note").unwrap();
        let fresh_id = core.resolve_relative_note(&main_id, "./fresh.markdown").unwrap();
        assert_eq!(
            core.read_note(&fresh_id, None, None, false).unwrap().note.title,
            "Fresh Note"
        );

        // Percent-encoded SVG relative asset resolution
        let svg_uri = core.resolve_relative_asset(&main_id, "./assets/fig%201.svg").unwrap();
        assert!(svg_uri.starts_with("data:image/svg+xml;base64,"));

        // Rejections: escape, non-markdown, external scheme, excluded file, missing file
        assert!(matches!(
            core.resolve_relative_note(&main_id, "../../../etc/passwd"),
            Err(CoreError::SecurityViolation(_)) | Err(CoreError::NotFound(_))
        ));
        assert!(matches!(
            core.resolve_relative_note(&main_id, "./plain.txt"),
            Err(CoreError::InvalidPath(_))
        ));
        assert!(matches!(
            core.resolve_relative_note(&main_id, "https://example.com/a.md"),
            Err(CoreError::SecurityViolation(_))
        ));
        assert!(matches!(
            core.resolve_relative_note(&main_id, "./.env.md"),
            Err(CoreError::SecurityViolation(_))
        ));
        assert!(matches!(
            core.resolve_relative_note(&main_id, "./does-not-exist.md"),
            Err(CoreError::NotFound(_))
        ));
    }

    #[test]
    fn annotations_crud_filters_and_readonly_nondestructive() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("annotations.sqlite3");
        let root_dir = tmp.path().join("readonly_vault");
        fs::create_dir_all(&root_dir).unwrap();
        let note_path = root_dir.join("paper.md");
        let original_text = "# Flow Matching\n\nStraight trajectories allow few-step ODE sampling.\n\n## Details\n\nOptimal transport coupling reduces variance.\n";
        fs::write(&note_path, original_text).unwrap();
        let original_mtime = fs::metadata(&note_path).unwrap().modified().unwrap();

        let core = AppCore::new(db_path).unwrap();
        let (root, _) = core
            .add_root(CreateRootInput {
                path: root_dir.to_string_lossy().to_string(),
                display_name: Some("ReadOnly Papers".to_string()),
                read_only: Some(true),
                mcp_exposed: Some(true),
                exclude_globs: None,
            })
            .unwrap();
        assert!(root.read_only);

        let notes = core.list_notes(&ListNotesFilter::default()).unwrap();
        let note_id = notes[0].id.clone();

        // Create two annotations on a read-only root
        let created_q = core
            .create_annotation(&CreateAnnotationInput {
                note_id: note_id.clone(),
                kind: "question".to_string(),
                quote: "few-step ODE sampling".to_string(),
                prefix: "allow ".to_string(),
                suffix: ".".to_string(),
                start_offset: 30,
                end_offset: 51,
                heading: "Flow Matching".to_string(),
                start_line: 1,
                comment: "Why does midpoint method improve quality at NFE=4?".to_string(),
            })
            .unwrap();
        assert_eq!(created_q.kind, "question");
        assert!(!created_q.resolved);

        let created_i = core
            .create_annotation(&CreateAnnotationInput {
                note_id: note_id.clone(),
                kind: "important".to_string(),
                quote: "Optimal transport coupling".to_string(),
                prefix: String::new(),
                suffix: " reduces".to_string(),
                start_offset: 70,
                end_offset: 96,
                heading: "Details".to_string(),
                start_line: 5,
                comment: "Key variance reduction mechanism".to_string(),
            })
            .unwrap();

        // Update kind, comment, and resolved state
        let updated_q = core
            .update_annotation(&UpdateAnnotationInput {
                id: created_q.id.clone(),
                kind: Some("insight".to_string()),
                comment: Some("Resolved via Euler vs Midpoint ablation".to_string()),
                resolved: Some(true),
            })
            .unwrap();
        assert_eq!(updated_q.kind, "insight");
        assert!(updated_q.resolved);
        assert_eq!(
            updated_q.comment,
            "Resolved via Euler vs Midpoint ablation"
        );

        // Filters: unresolved_only, kind, query
        let unresolved = core
            .list_annotations(&ListAnnotationsFilter {
                unresolved_only: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(unresolved.len(), 1);
        assert_eq!(unresolved[0].id, created_i.id);

        let by_kind = core
            .list_annotations(&ListAnnotationsFilter {
                kind: Some("insight".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(by_kind.len(), 1);
        assert_eq!(by_kind[0].id, created_q.id);

        let by_query = core
            .list_annotations(&ListAnnotationsFilter {
                query: Some("ablation".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(by_query.len(), 1);
        assert_eq!(by_query[0].id, created_q.id);

        // Reading state CRUD
        let rs = core.set_reading_state(&note_id, "review").unwrap();
        assert_eq!(rs.status, "review");
        let states = core.list_reading_states(Some(&root.id)).unwrap();
        assert_eq!(states.len(), 1);
        assert_eq!(states[0].note_id, note_id);
        assert_eq!(states[0].status, "review");

        // Delete one annotation
        let deleted_note_id = core.delete_annotation(&created_q.id).unwrap();
        assert_eq!(deleted_note_id, note_id);
        let remaining = core
            .list_annotations(&ListAnnotationsFilter {
                note_id: Some(note_id),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, created_i.id);

        // Verify source file was never modified
        assert_eq!(fs::read_to_string(&note_path).unwrap(), original_text);
        assert_eq!(
            fs::metadata(&note_path).unwrap().modified().unwrap(),
            original_mtime
        );
    }

    #[test]
    fn annotations_survive_edit_rename_and_cascade_on_delete() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("cascade.sqlite3");
        let root_dir = tmp.path().join("vault");
        fs::create_dir_all(&root_dir).unwrap();
        let orig_path = root_dir.join("note.md");
        fs::write(&orig_path, "# Study Note\n\nAlpha paragraph.\n").unwrap();

        let core = AppCore::new(db_path).unwrap();
        core.add_root(CreateRootInput {
            path: root_dir.to_string_lossy().to_string(),
            display_name: Some("Vault".to_string()),
            read_only: Some(false),
            mcp_exposed: Some(true),
            exclude_globs: None,
        })
        .unwrap();

        let note_id = core.list_notes(&ListNotesFilter::default()).unwrap()[0]
            .id
            .clone();
        core.create_annotation(&CreateAnnotationInput {
            note_id: note_id.clone(),
            kind: "reference".to_string(),
            quote: "Alpha paragraph".to_string(),
            prefix: String::new(),
            suffix: ".".to_string(),
            start_offset: 14,
            end_offset: 29,
            heading: "Study Note".to_string(),
            start_line: 1,
            comment: "Baseline claim".to_string(),
        })
        .unwrap();
        core.set_reading_state(&note_id, "reading").unwrap();

        // 1. Edit file in place and incrementally sync
        let edited_text = "# Study Note\n\nIntro added above.\n\nAlpha paragraph.\n";
        fs::write(&orig_path, edited_text).unwrap();
        core.sync_changed_paths(&[orig_path.clone()]).unwrap();
        assert_eq!(
            core.list_annotations(&ListAnnotationsFilter {
                note_id: Some(note_id.clone()),
                ..Default::default()
            })
            .unwrap()
            .len(),
            1
        );
        assert_eq!(core.list_reading_states(None).unwrap().len(), 1);

        // 2. Rename file with identical content hash and full sync
        let renamed_path = root_dir.join("renamed_note.md");
        fs::rename(&orig_path, &renamed_path).unwrap();
        core.sync_all_roots().unwrap();
        let after_rename = core
            .list_annotations(&ListAnnotationsFilter {
                note_id: Some(note_id.clone()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(after_rename.len(), 1);
        assert_eq!(after_rename[0].relative_path, "renamed_note.md");
        assert_eq!(core.list_reading_states(None).unwrap().len(), 1);

        // 3. Delete file and sync -> ON DELETE CASCADE cleans up annotations & reading states
        fs::remove_file(&renamed_path).unwrap();
        core.sync_changed_paths(&[renamed_path]).unwrap();
        assert!(core
            .list_annotations(&ListAnnotationsFilter::default())
            .unwrap()
            .is_empty());
        assert!(core.list_reading_states(None).unwrap().is_empty());
    }

    #[test]
    fn annotations_reject_invalid_inputs() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("invalid.sqlite3");
        let root_dir = tmp.path().join("vault");
        fs::create_dir_all(&root_dir).unwrap();
        fs::write(root_dir.join("doc.md"), "# Doc\n\nBody text.").unwrap();

        let core = AppCore::new(db_path).unwrap();
        core.add_root(CreateRootInput {
            path: root_dir.to_string_lossy().to_string(),
            display_name: None,
            read_only: None,
            mcp_exposed: None,
            exclude_globs: None,
        })
        .unwrap();
        let note_id = core.list_notes(&ListNotesFilter::default()).unwrap()[0]
            .id
            .clone();

        let bad_kind = core.create_annotation(&CreateAnnotationInput {
            note_id: note_id.clone(),
            kind: "invalid_kind".to_string(),
            quote: "Body".to_string(),
            prefix: String::new(),
            suffix: String::new(),
            start_offset: 0,
            end_offset: 4,
            heading: String::new(),
            start_line: 1,
            comment: String::new(),
        });
        assert!(matches!(bad_kind, Err(CoreError::InvalidInput(_))));

        let empty_quote = core.create_annotation(&CreateAnnotationInput {
            note_id: note_id.clone(),
            kind: "important".to_string(),
            quote: "   ".to_string(),
            prefix: String::new(),
            suffix: String::new(),
            start_offset: 0,
            end_offset: 0,
            heading: String::new(),
            start_line: 1,
            comment: String::new(),
        });
        assert!(matches!(empty_quote, Err(CoreError::InvalidInput(_))));

        let missing_note = core.create_annotation(&CreateAnnotationInput {
            note_id: "does-not-exist".to_string(),
            kind: "important".to_string(),
            quote: "Body".to_string(),
            prefix: String::new(),
            suffix: String::new(),
            start_offset: 0,
            end_offset: 4,
            heading: String::new(),
            start_line: 1,
            comment: String::new(),
        });
        assert!(matches!(missing_note, Err(CoreError::NotFound(_))));

        let bad_status = core.set_reading_state(&note_id, "unknown_status");
        assert!(matches!(bad_status, Err(CoreError::InvalidInput(_))));
    }

    #[test]
    fn simultaneous_saves_preserve_one_version_and_report_a_conflict() {
        let tmp = TempDir::new().unwrap();
        let dir = tmp.path().join("notes");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("note.md"), "# Original").unwrap();
        let core = AppCore::new(tmp.path().join("index.db")).unwrap();
        core.add_root(CreateRootInput {
            path: dir.to_string_lossy().into_owned(),
            display_name: None, read_only: Some(false), mcp_exposed: None, exclude_globs: None,
        }).unwrap();
        let note = core.list_notes(&ListNotesFilter::default()).unwrap().remove(0);
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let threads = ["# First", "# Second"].map(|content| {
            let input = SaveNoteInput {
                note_id: note.id.clone(), content: content.into(),
                expected_hash: note.content_hash.clone(), force: false,
            };
            let core = core.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                core.save_note(&input)
            })
        });
        let results = threads.map(|t| t.join().unwrap());
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(results.iter().filter(|r| matches!(r, Err(CoreError::Conflict { .. }))).count(), 1);
        let winner = results.into_iter().find_map(Result::ok).unwrap();
        let save_as = SaveNoteAsInput {
            note_id: note.id, new_relative_path: "note.md".into(), content: "Other".into(),
        };
        assert!(core.save_note_as(&save_as).is_err());
        assert_eq!(compute_sha256(&fs::read(dir.join("note.md")).unwrap()), winner.content_hash);
    }

    #[test]
    fn scoped_metadata_related_sync_roots_and_atomic_bookmarks() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("scoped.sqlite3");
        let root_a_dir = tmp.path().join("root_a");
        let root_b_dir = tmp.path().join("root_b");
        fs::create_dir_all(&root_a_dir).unwrap();
        fs::create_dir_all(&root_b_dir).unwrap();

        let a1_path = root_a_dir.join("a1.md");
        let a2_path = root_a_dir.join("a2.md");
        let b1_path = root_b_dir.join("b1.md");
        fs::write(&a1_path, "---\ntags: [shared]\n---\n# A1\n\nAlpha").unwrap();
        fs::write(&a2_path, "---\ntags: [shared]\n---\n# A2\n\nBeta").unwrap();
        fs::write(&b1_path, "---\ntags: [shared]\n---\n# B1\n\nGamma").unwrap();

        let core = AppCore::new(db_path).unwrap();
        let (root_a, _) = core
            .add_root(CreateRootInput {
                path: root_a_dir.to_string_lossy().to_string(),
                display_name: Some("Root A".to_string()),
                read_only: Some(false),
                mcp_exposed: Some(true),
                exclude_globs: None,
            })
            .unwrap();
        let (root_b, _) = core
            .add_root(CreateRootInput {
                path: root_b_dir.to_string_lossy().to_string(),
                display_name: Some("Root B".to_string()),
                read_only: Some(false),
                mcp_exposed: Some(true),
                exclude_globs: None,
            })
            .unwrap();

        let notes_a = core
            .list_notes(&ListNotesFilter {
                root_id: Some(root_a.id.clone()),
                limit: Some(20_000),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(notes_a.len(), 2);
        let a1_id = notes_a.iter().find(|n| n.title == "A1").unwrap().id.clone();

        // 1. list_metadata_for_root filters strictly by root
        let meta_all = core.list_metadata().unwrap();
        assert_eq!(meta_all.len(), 3);
        let meta_a = core.list_metadata_for_root(Some(&root_a.id)).unwrap();
        assert_eq!(meta_a.len(), 2);
        let meta_b = core.list_metadata_for_root(Some(&root_b.id)).unwrap();
        assert_eq!(meta_b.len(), 1);

        // 2. get_related_notes_scoped excludes other roots when same_root_only=true
        let related_same_root = core.get_related_notes_scoped(&a1_id, 5, false, true).unwrap();
        assert_eq!(related_same_root.len(), 1);
        assert_eq!(related_same_root[0].root_id, root_a.id);

        let related_cross_root = core.get_related_notes_scoped(&a1_id, 5, false, false).unwrap();
        assert_eq!(related_cross_root.len(), 2);
        assert!(related_cross_root.iter().any(|n| n.root_id == root_b.id));

        // 3. get_note_root_id resolves owning root
        assert_eq!(core.get_note_root_id(&a1_id).unwrap(), Some(root_a.id.clone()));
        assert_eq!(core.get_note_root_id("missing").unwrap(), None);

        // 4. sync_changed_paths_with_roots returns only affected root IDs (empty on no-op)
        let (noop_rep, noop_roots) = core.sync_changed_paths_with_roots(&[a1_path.clone()]).unwrap();
        assert_eq!(noop_rep.updated_notes, 0);
        assert!(noop_roots.is_empty());

        let previous_mtime = fs::metadata(&b1_path).unwrap().modified().unwrap();
        fs::write(&b1_path, "---\ntags: [shared]\n---\n# B1\n\nDelta").unwrap();
        fs::File::options().write(true).open(&b1_path).unwrap().set_modified(previous_mtime).unwrap();
        let (upd_rep, upd_roots) = core.sync_changed_paths_with_roots(&[b1_path]).unwrap();
        assert_eq!(upd_rep.updated_notes, 1);
        assert_eq!(upd_roots, vec![root_b.id.clone()]);

        // 5. toggle_bookmark adds and removes atomically
        let bm1 = core.toggle_bookmark(&a1_id).unwrap();
        assert_eq!(bm1, vec![a1_id.clone()]);
        assert_eq!(core.update_bookmarks("another-note", true).unwrap(), bm1);
        let bm2 = core.toggle_bookmark(&a1_id).unwrap();
        assert!(bm2.is_empty());
        assert_eq!(core.get_setting("bookmarks_v1").unwrap().as_deref(), Some("[]"));
    }
}
