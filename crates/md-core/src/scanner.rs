use crate::error::{CoreError, CoreResult};
use crate::models::{RootFolder, SyncReport};
use crate::parser::{compute_sha256, parse_markdown_document, ParsedMarkdown};
use chrono::Utc;
use globset::{Glob, GlobSet, GlobSetBuilder};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};
use uuid::Uuid;
use walkdir::WalkDir;

pub const MAX_NOTE_SIZE_BYTES: u64 = 10 * 1024 * 1024; // 10 MB

pub fn build_exclude_globset(patterns: &[String]) -> GlobSet {
    let mut builder = GlobSetBuilder::new();
    for pat in patterns {
        let trimmed = pat.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(g) = Glob::new(trimmed) {
            builder.add(g);
        }
        if !trimmed.contains('/') {
            if let Ok(g2) = Glob::new(&format!("**/{trimmed}")) {
                builder.add(g2);
            }
            if let Ok(g3) = Glob::new(&format!("**/{trimmed}/**")) {
                builder.add(g3);
            }
        }
    }
    builder.build().unwrap_or_else(|_| GlobSet::empty())
}

pub fn is_excluded_path(rel_path: &str, file_name: &str, globset: &GlobSet) -> bool {
    if file_name == ".env"
        || file_name.starts_with(".env.")
        || file_name.ends_with(".pem")
        || file_name.ends_with(".key")
    {
        return true;
    }
    globset.is_match(rel_path) || globset.is_match(file_name)
}

pub fn sync_roots(conn: &mut Connection, roots: &[RootFolder]) -> CoreResult<SyncReport> {
    let started = Instant::now();
    let mut report = SyncReport {
        scanned_roots: 0,
        total_files: 0,
        indexed_notes: 0,
        updated_notes: 0,
        removed_notes: 0,
        skipped_files: 0,
        warnings: Vec::new(),
        synced_at: Utc::now().timestamp(),
        elapsed_ms: 0,
    };

    for root in roots {
        if !root.enabled {
            continue;
        }
        sync_single_root(conn, root, &mut report)?;
        report.scanned_roots += 1;
    }

    if report.removed_notes > 0 || report.updated_notes > 0 {
        cleanup_orphan_categories(conn)?;
    }
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

/// Incrementally sync only the specific filesystem paths reported by the file watcher.
/// Falls back to syncing only the affected root(s) if a directory event or unmappable path occurs.
pub fn sync_changed_paths(
    conn: &mut Connection,
    roots: &[RootFolder],
    changed_paths: &[PathBuf],
) -> CoreResult<SyncReport> {
    sync_changed_paths_with_roots(conn, roots, changed_paths).map(|(report, _)| report)
}

/// Incrementally sync only the specific filesystem paths reported by the file watcher,
/// also returning the list of root IDs that had actual index additions, updates, or removals.
pub fn sync_changed_paths_with_roots(
    conn: &mut Connection,
    roots: &[RootFolder],
    changed_paths: &[PathBuf],
) -> CoreResult<(SyncReport, Vec<String>)> {
    if changed_paths.is_empty() {
        return Ok((
            SyncReport {
                scanned_roots: 0,
                total_files: 0,
                indexed_notes: 0,
                updated_notes: 0,
                removed_notes: 0,
                skipped_files: 0,
                warnings: Vec::new(),
                synced_at: Utc::now().timestamp(),
                elapsed_ms: 0,
            },
            Vec::new(),
        ));
    }

    let started = Instant::now();
    let mut report = SyncReport {
        scanned_roots: 0,
        total_files: 0,
        indexed_notes: 0,
        updated_notes: 0,
        removed_notes: 0,
        skipped_files: 0,
        warnings: Vec::new(),
        synced_at: Utc::now().timestamp(),
        elapsed_ms: 0,
    };

    let mut canonical_roots: Vec<(&RootFolder, PathBuf)> = Vec::new();
    for root in roots {
        if !root.enabled {
            continue;
        }
        if let Ok(canon) = std::fs::canonicalize(&root.canonical_path) {
            canonical_roots.push((root, canon));
        }
    }

    let mut paths_by_root: HashMap<String, Vec<PathBuf>> = HashMap::new();
    let mut fallback_roots: HashSet<String> = HashSet::new();

    for raw_path in changed_paths {
        // Resolve the path if it exists; otherwise resolve its parent directory to match against canonical_root.
        let resolved = if raw_path.exists() {
            std::fs::canonicalize(raw_path).unwrap_or_else(|_| raw_path.clone())
        } else if let (Some(parent), Some(name)) = (raw_path.parent(), raw_path.file_name()) {
            std::fs::canonicalize(parent)
                .map(|p| p.join(name))
                .unwrap_or_else(|_| raw_path.clone())
        } else {
            raw_path.clone()
        };

        for (root, canon_root) in &canonical_roots {
            if resolved.starts_with(canon_root) {
                if resolved.is_dir() {
                    fallback_roots.insert(root.id.clone());
                } else {
                    paths_by_root
                        .entry(root.id.clone())
                        .or_default()
                        .push(resolved);
                }
                break;
            }
        }
    }

    let mut touched_roots: HashSet<String> = HashSet::new();
    let mut changed_root_ids: Vec<String> = Vec::new();

    for (root, canon_root) in &canonical_roots {
        let before_indexed = report.indexed_notes;
        let before_updated = report.updated_notes;
        let before_removed = report.removed_notes;

        if fallback_roots.contains(&root.id) {
            sync_single_root(conn, root, &mut report)?;
            touched_roots.insert(root.id.clone());
            if report.indexed_notes > before_indexed
                || report.updated_notes > before_updated
                || report.removed_notes > before_removed
            {
                changed_root_ids.push(root.id.clone());
            }
            continue;
        }

        let Some(paths) = paths_by_root.get(&root.id) else {
            continue;
        };
        touched_roots.insert(root.id.clone());
        let globset = build_exclude_globset(&root.exclude_globs);

        let mut category_cache = load_category_cache(conn)?;
        let tx = conn.transaction()?;

        for file_path in paths {
            let Ok(rel_os) = file_path.strip_prefix(canon_root) else {
                continue;
            };
            let rel_path = normalize_rel_path(rel_os);
            let file_name = file_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();

            if is_excluded_path(&rel_path, &file_name, &globset) {
                continue;
            }

            let ext = file_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if ext != "md" && ext != "markdown" {
                continue;
            }

            let existing: Option<ExistingNoteMeta> = tx
                .prepare_cached(
                    "SELECT id, mtime, size, content_hash FROM notes WHERE root_id = ?1 AND relative_path = ?2",
                )?
                .query_row(params![&root.id, &rel_path], |row| {
                    Ok(ExistingNoteMeta {
                        id: row.get(0)?,
                        mtime: row.get(1)?,
                        size: row.get::<_, i64>(2)? as u64,
                        content_hash: row.get(3)?,
                    })
                })
                .optional()?;

            if !file_path.exists() {
                if let Some(ex) = existing {
                    tx.prepare_cached("DELETE FROM fts_sections WHERE note_id = ?1")?
                        .execute(params![&ex.id])?;
                    tx.prepare_cached("DELETE FROM notes WHERE id = ?1")?
                        .execute(params![&ex.id])?;
                    report.removed_notes += 1;
                }
                continue;
            }

            let canonical_file = match std::fs::canonicalize(file_path) {
                Ok(p) if p.starts_with(canon_root) => p,
                _ => {
                    report.skipped_files += 1;
                    continue;
                }
            };

            let Ok(metadata) = std::fs::metadata(&canonical_file) else {
                report.skipped_files += 1;
                continue;
            };
            if !metadata.is_file() {
                continue;
            }

            report.total_files += 1;
            let mtime = metadata
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let size = metadata.len();

            let stem = Path::new(&rel_path)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| rel_path.clone());

            if size > MAX_NOTE_SIZE_BYTES {
                if existing.as_ref().is_some_and(|ex| ex.content_hash == "oversized" && ex.mtime == mtime && ex.size == size) {
                    continue;
                }
                let warn_msg = format!(
                    "File exceeds maximum size limit ({} bytes > 10MB)",
                    size
                );
                report.warnings.push(format!("{rel_path}: {warn_msg}"));
                let note_id = existing
                    .as_ref()
                    .map(|e| e.id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                upsert_warning_note(
                    &tx,
                    &note_id,
                    &root.id,
                    &rel_path,
                    &stem,
                    mtime,
                    size,
                    "oversized",
                    &[warn_msg],
                    existing.is_some(),
                )?;
                if existing.is_some() { report.updated_notes += 1; } else { report.indexed_notes += 1; }
                report.skipped_files += 1;
                continue;
            }

            let Ok(bytes) = std::fs::read(&canonical_file) else {
                report.skipped_files += 1;
                continue;
            };
            // Watch events may describe two same-size writes in the same timestamp second.
            let hash = compute_sha256(&bytes);
            if let Some(ex) = existing.as_ref().filter(|ex| ex.content_hash == hash) {
                if ex.mtime != mtime || ex.size != size {
                    tx.prepare_cached("UPDATE notes SET mtime = ?1, size = ?2 WHERE id = ?3")?
                        .execute(params![mtime, size as i64, &ex.id])?;
                    report.updated_notes += 1;
                }
                continue;
            }
            let Ok(raw_text) = std::str::from_utf8(&bytes) else {
                let warn_msg = "Non-UTF-8 encoding detected; skipped full-text indexing".to_string();
                report.warnings.push(format!("{rel_path}: {warn_msg}"));
                let note_id = existing
                    .as_ref()
                    .map(|e| e.id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                upsert_warning_note(
                    &tx,
                    &note_id,
                    &root.id,
                    &rel_path,
                    &stem,
                    mtime,
                    size,
                    &hash,
                    &[warn_msg],
                    existing.is_some(),
                )?;
                if existing.is_some() { report.updated_notes += 1; } else { report.indexed_notes += 1; }
                report.skipped_files += 1;
                continue;
            };

            let parsed = crate::parser::parse_markdown_with_hash(raw_text, &stem, hash);
            let is_update = existing.is_some();
            let note_id = existing
                .map(|e| e.id)
                .unwrap_or_else(|| Uuid::new_v4().to_string());

            index_parsed_note_cached(
                &tx,
                &note_id,
                &root.id,
                &rel_path,
                mtime,
                size,
                &parsed,
                is_update,
                is_update,
                &mut category_cache,
            )?;

            if is_update {
                report.updated_notes += 1;
            } else {
                report.indexed_notes += 1;
            }
        }

        let root_changed = report.indexed_notes > before_indexed
            || report.updated_notes > before_updated
            || report.removed_notes > before_removed;
        if root_changed {
            let now = Utc::now().timestamp();
            tx.prepare_cached("UPDATE roots SET last_synced_at = ?1 WHERE id = ?2")?
                .execute(params![now, &root.id])?;
            changed_root_ids.push(root.id.clone());
        }
        tx.commit()?;
    }

    report.scanned_roots = touched_roots.len();
    if report.removed_notes > 0 || report.updated_notes > 0 {
        cleanup_orphan_categories(conn)?;
    }
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok((report, changed_root_ids))
}

#[derive(Debug, Clone)]
struct ExistingNoteMeta {
    id: String,
    mtime: i64,
    size: u64,
    content_hash: String,
}

struct DiscoveredFile {
    rel_path: String,
    abs_path: PathBuf,
    mtime: i64,
    size: u64,
}

enum PreparedFile {
    Oversized {
        file: DiscoveredFile,
        stem: String,
        warn_msg: String,
    },
    ReadError {
        rel_path: String,
        err_msg: String,
    },
    NonUtf8 {
        file: DiscoveredFile,
        stem: String,
        content_hash: String,
        warn_msg: String,
    },
    Parsed {
        file: DiscoveredFile,
        parsed: ParsedMarkdown,
    },
}

fn prepare_file_for_indexing(file: DiscoveredFile) -> PreparedFile {
    let stem = Path::new(&file.rel_path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| file.rel_path.clone());

    if file.size > MAX_NOTE_SIZE_BYTES {
        let warn_msg = format!(
            "File exceeds maximum size limit ({} bytes > 10MB)",
            file.size
        );
        return PreparedFile::Oversized {
            file,
            stem,
            warn_msg,
        };
    }

    let bytes = match std::fs::read(&file.abs_path) {
        Ok(b) => b,
        Err(err) => {
            return PreparedFile::ReadError {
                rel_path: file.rel_path,
                err_msg: err.to_string(),
            };
        }
    };

    let raw_text = match std::str::from_utf8(&bytes) {
        Ok(s) => s,
        Err(_) => {
            let warn_msg = "Non-UTF-8 encoding detected; skipped full-text indexing".to_string();
            let content_hash = compute_sha256(&bytes);
            return PreparedFile::NonUtf8 {
                file,
                stem,
                content_hash,
                warn_msg,
            };
        }
    };

    let parsed = parse_markdown_document(raw_text, &stem);
    PreparedFile::Parsed { file, parsed }
}

fn prepare_files_parallel(files: Vec<DiscoveredFile>) -> Vec<PreparedFile> {
    if files.len() < 16 {
        return files.into_iter().map(prepare_file_for_indexing).collect();
    }

    let num_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8)
        .min(files.len());

    let chunk_size = files.len().div_ceil(num_threads);
    let mut chunks: Vec<Vec<DiscoveredFile>> = Vec::with_capacity(num_threads);
    let mut iter = files.into_iter();
    loop {
        let chunk: Vec<DiscoveredFile> = iter.by_ref().take(chunk_size).collect();
        if chunk.is_empty() {
            break;
        }
        chunks.push(chunk);
    }

    let mut out = Vec::new();
    std::thread::scope(|scope| {
        let handles: Vec<_> = chunks
            .into_iter()
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .into_iter()
                        .map(prepare_file_for_indexing)
                        .collect::<Vec<_>>()
                })
            })
            .collect();

        for handle in handles {
            if let Ok(mut part) = handle.join() {
                out.append(&mut part);
            }
        }
    });
    out
}

fn load_category_cache(conn: &Connection) -> CoreResult<HashMap<(String, String), String>> {
    let mut cache = HashMap::new();
    let mut stmt = conn.prepare_cached("SELECT id, name, kind FROM categories")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    for r in rows {
        let (id, name, kind) = r?;
        cache.insert((name, kind), id);
    }
    Ok(cache)
}

fn delete_fts_for_note_ids(tx: &rusqlite::Transaction, note_ids: &[&str]) -> CoreResult<()> {
    if note_ids.is_empty() {
        return Ok(());
    }
    for chunk in note_ids.chunks(500) {
        let mut sql = String::from("DELETE FROM fts_sections WHERE note_id IN (");
        for i in 0..chunk.len() {
            if i > 0 {
                sql.push(',');
            }
            sql.push('?');
        }
        sql.push(')');
        tx.execute(&sql, params_from_iter(chunk.iter().copied()))?;
    }
    Ok(())
}

fn sync_single_root(
    conn: &mut Connection,
    root: &RootFolder,
    report: &mut SyncReport,
) -> CoreResult<()> {
    let root_path = PathBuf::from(&root.canonical_path);
    if !root_path.exists() || !root_path.is_dir() {
        report.warnings.push(format!(
            "Root folder does not exist or is not accessible: {}",
            root.canonical_path
        ));
        return Ok(());
    }

    let canonical_root = std::fs::canonicalize(&root_path).map_err(|e| {
        CoreError::InvalidPath(format!(
            "Cannot canonicalize root {}: {}",
            root.canonical_path, e
        ))
    })?;

    let globset = build_exclude_globset(&root.exclude_globs);

    // Load existing notes for this root
    let mut existing_by_path: HashMap<String, ExistingNoteMeta> = HashMap::new();
    {
        let mut stmt = conn.prepare_cached(
            "SELECT id, relative_path, mtime, size, content_hash FROM notes WHERE root_id = ?1",
        )?;
        let rows = stmt.query_map(params![&root.id], |row| {
            Ok((
                row.get::<_, String>(1)?,
                ExistingNoteMeta {
                    id: row.get(0)?,
                    mtime: row.get(2)?,
                    size: row.get::<_, i64>(3)? as u64,
                    content_hash: row.get(4)?,
                },
            ))
        })?;
        for r in rows {
            let (rel, meta) = r?;
            existing_by_path.insert(rel, meta);
        }
    }

    // Discover markdown files on disk.
    // Track symlinked directories so we only incur canonicalize() syscalls when a symlink is present.
    let mut discovered: Vec<DiscoveredFile> = Vec::new();
    let mut seen_rel_paths: HashSet<String> = HashSet::with_capacity(existing_by_path.len());
    let mut symlink_dirs: Vec<PathBuf> = Vec::new();

    let walker = WalkDir::new(&canonical_root).follow_links(true).into_iter();
    for entry_res in walker.filter_entry(|e| {
        if e.depth() == 0 {
            return true;
        }
        let name = e.file_name().to_string_lossy();
        let rel = e
            .path()
            .strip_prefix(&canonical_root)
            .map(normalize_rel_path)
            .unwrap_or_else(|_| name.to_string());
        if is_excluded_path(&rel, &name, &globset) {
            return false;
        }
        if e.file_type().is_dir() && e.path_is_symlink() {
            return std::fs::canonicalize(e.path())
                .map(|c| c.starts_with(&canonical_root))
                .unwrap_or(false);
        }
        true
    }) {
        let entry = match entry_res {
            Ok(e) => e,
            Err(err) => {
                report.warnings.push(format!("Walk error: {err}"));
                report.skipped_files += 1;
                continue;
            }
        };

        if entry.file_type().is_dir() {
            if entry.depth() > 0 && entry.path_is_symlink() {
                symlink_dirs.push(entry.path().to_path_buf());
            }
            continue;
        }

        if !entry.file_type().is_file() {
            continue;
        }

        let path = entry.path();
        let is_md = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("md") || s.eq_ignore_ascii_case("markdown"));
        if !is_md {
            continue;
        }

        let needs_canonicalize = entry.path_is_symlink()
            || (!symlink_dirs.is_empty() && symlink_dirs.iter().any(|d| path.starts_with(d)));

        let abs_path = if needs_canonicalize {
            let canonical_file = match std::fs::canonicalize(path) {
                Ok(p) => p,
                Err(err) => {
                    report
                        .warnings
                        .push(format!("Cannot canonicalize {:?}: {}", path, err));
                    report.skipped_files += 1;
                    continue;
                }
            };
            if !canonical_file.starts_with(&canonical_root) {
                report.warnings.push(format!(
                    "Skipped symlink escaping root boundary: {:?}",
                    path
                ));
                report.skipped_files += 1;
                continue;
            }
            canonical_file
        } else {
            path.to_path_buf()
        };

        let rel_path = match path.strip_prefix(&canonical_root) {
            Ok(rel) => normalize_rel_path(rel),
            Err(_) => {
                report.skipped_files += 1;
                continue;
            }
        };

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(err) => {
                report
                    .warnings
                    .push(format!("Metadata error on {}: {}", rel_path, err));
                report.skipped_files += 1;
                continue;
            }
        };

        let mtime = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let size = metadata.len();

        seen_rel_paths.insert(rel_path.clone());
        discovered.push(DiscoveredFile {
            rel_path,
            abs_path,
            mtime,
            size,
        });
    }

    report.total_files += discovered.len();

    // Identify disappeared notes (candidates for rename/move detection or deletion)
    let mut disappeared_by_hash: HashMap<String, Vec<ExistingNoteMeta>> = HashMap::new();
    let mut disappeared_ids: HashSet<String> = HashSet::new();
    for (rel_path, meta) in &existing_by_path {
        if !seen_rel_paths.contains(rel_path) {
            disappeared_ids.insert(meta.id.clone());
            disappeared_by_hash
                .entry(meta.content_hash.clone())
                .or_default()
                .push(meta.clone());
        }
    }

    // Filter out unchanged files before reading/parsing
    let files_to_process: Vec<DiscoveredFile> = discovered
        .into_iter()
        .filter(|file| {
            if let Some(ex) = existing_by_path.get(&file.rel_path) {
                if ex.mtime == file.mtime && ex.size == file.size && !ex.content_hash.is_empty() {
                    return false;
                }
            }
            true
        })
        .collect();

    if files_to_process.is_empty() && disappeared_ids.is_empty() {
        let now = Utc::now().timestamp();
        conn.prepare_cached("UPDATE roots SET last_synced_at = ?1 WHERE id = ?2")?
            .execute(params![now, &root.id])?;
        return Ok(());
    }

    // Read, hash, and parse changed/new files in parallel outside the SQLite write lock
    let prepared_files = prepare_files_parallel(files_to_process);

    // Resolve note IDs and classify which notes need FTS cleanup before writing
    enum WriteAction {
        UpdateMtimeOnly {
            note_id: String,
            mtime: i64,
            size: u64,
        },
        WarningNote {
            note_id: String,
            rel_path: String,
            stem: String,
            mtime: i64,
            size: u64,
            content_hash: String,
            warn_msg: String,
            had_existing: bool,
        },
        UpsertParsed {
            note_id: String,
            file: DiscoveredFile,
            parsed: ParsedMarkdown,
            is_update: bool,
        },
    }

    let mut actions: Vec<WriteAction> = Vec::with_capacity(prepared_files.len());
    let mut fts_ids_to_clear: Vec<String> = Vec::new();

    for prep in prepared_files {
        match prep {
            PreparedFile::ReadError { rel_path, err_msg } => {
                report
                    .warnings
                    .push(format!("Failed to read {}: {}", rel_path, err_msg));
                report.skipped_files += 1;
            }
            PreparedFile::Oversized {
                file,
                stem,
                warn_msg,
            } => {
                report.warnings.push(format!("{}: {}", file.rel_path, warn_msg));
                let existing = existing_by_path.get(&file.rel_path);
                let note_id = existing
                    .map(|e| e.id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                if existing.is_some() {
                    fts_ids_to_clear.push(note_id.clone());
                }
                actions.push(WriteAction::WarningNote {
                    note_id,
                    rel_path: file.rel_path,
                    stem,
                    mtime: file.mtime,
                    size: file.size,
                    content_hash: "oversized".to_string(),
                    warn_msg,
                    had_existing: existing.is_some(),
                });
                report.skipped_files += 1;
            }
            PreparedFile::NonUtf8 {
                file,
                stem,
                content_hash,
                warn_msg,
            } => {
                report.warnings.push(format!("{}: {}", file.rel_path, warn_msg));
                let existing = existing_by_path.get(&file.rel_path);
                let note_id = existing
                    .map(|e| e.id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                if existing.is_some() {
                    fts_ids_to_clear.push(note_id.clone());
                }
                actions.push(WriteAction::WarningNote {
                    note_id,
                    rel_path: file.rel_path,
                    stem,
                    mtime: file.mtime,
                    size: file.size,
                    content_hash,
                    warn_msg,
                    had_existing: existing.is_some(),
                });
                report.skipped_files += 1;
            }
            PreparedFile::Parsed { file, parsed } => {
                let existing = existing_by_path.get(&file.rel_path);
                if let Some(ex) = existing {
                    if ex.content_hash == parsed.content_hash {
                        actions.push(WriteAction::UpdateMtimeOnly {
                            note_id: ex.id.clone(),
                            mtime: file.mtime,
                            size: file.size,
                        });
                        continue;
                    }
                    fts_ids_to_clear.push(ex.id.clone());
                    actions.push(WriteAction::UpsertParsed {
                        note_id: ex.id.clone(),
                        file,
                        parsed,
                        is_update: true,
                    });
                } else if let Some(candidates) = disappeared_by_hash.get_mut(&parsed.content_hash) {
                    if let Some(reused) = candidates.pop() {
                        disappeared_ids.remove(&reused.id);
                        fts_ids_to_clear.push(reused.id.clone());
                        actions.push(WriteAction::UpsertParsed {
                            note_id: reused.id,
                            file,
                            parsed,
                            is_update: true,
                        });
                    } else {
                        actions.push(WriteAction::UpsertParsed {
                            note_id: Uuid::new_v4().to_string(),
                            file,
                            parsed,
                            is_update: false,
                        });
                    }
                } else {
                    actions.push(WriteAction::UpsertParsed {
                        note_id: Uuid::new_v4().to_string(),
                        file,
                        parsed,
                        is_update: false,
                    });
                }
            }
        }
    }

    for rem_id in &disappeared_ids {
        fts_ids_to_clear.push(rem_id.clone());
    }

    let mut category_cache = load_category_cache(conn)?;
    let tx = conn.transaction()?;

    // Batch-delete old FTS5 rows in one pass (avoids O(N^2) FTS5 unindexed column scans!)
    if !fts_ids_to_clear.is_empty() {
        let id_refs: Vec<&str> = fts_ids_to_clear.iter().map(String::as_str).collect();
        delete_fts_for_note_ids(&tx, &id_refs)?;
    }

    for action in actions {
        match action {
            WriteAction::UpdateMtimeOnly {
                note_id,
                mtime,
                size,
            } => {
                tx.prepare_cached("UPDATE notes SET mtime = ?1, size = ?2 WHERE id = ?3")?
                    .execute(params![mtime, size as i64, &note_id])?;
            }
            WriteAction::WarningNote {
                note_id,
                rel_path,
                stem,
                mtime,
                size,
                content_hash,
                warn_msg,
                had_existing,
            } => {
                upsert_warning_note(
                    &tx,
                    &note_id,
                    &root.id,
                    &rel_path,
                    &stem,
                    mtime,
                    size,
                    &content_hash,
                    &[warn_msg],
                    // FTS rows were already cleared in batch above
                    false,
                )?;
                if had_existing {
                    tx.prepare_cached("DELETE FROM sections WHERE note_id = ?1")?
                        .execute(params![&note_id])?;
                }
            }
            WriteAction::UpsertParsed {
                note_id,
                file,
                parsed,
                is_update,
            } => {
                index_parsed_note_cached(
                    &tx,
                    &note_id,
                    &root.id,
                    &file.rel_path,
                    file.mtime,
                    file.size,
                    &parsed,
                    is_update,
                    // FTS rows were already cleared in batch above
                    false,
                    &mut category_cache,
                )?;
                if is_update {
                    report.updated_notes += 1;
                } else {
                    report.indexed_notes += 1;
                }
            }
        }
    }

    // Remove notes that were deleted and not matched as renamed (FTS rows already deleted in batch)
    if !disappeared_ids.is_empty() {
        let mut del_note = tx.prepare_cached("DELETE FROM notes WHERE id = ?1")?;
        for rem_id in &disappeared_ids {
            del_note.execute(params![rem_id])?;
            report.removed_notes += 1;
        }
    }

    let now = Utc::now().timestamp();
    tx.prepare_cached("UPDATE roots SET last_synced_at = ?1 WHERE id = ?2")?
        .execute(params![now, &root.id])?;

    tx.commit()?;
    Ok(())
}

pub fn index_single_note_file(
    conn: &mut Connection,
    root: &RootFolder,
    rel_path: &str,
) -> CoreResult<String> {
    let canonical_root = std::fs::canonicalize(&root.canonical_path)?;
    let target_path = canonical_root.join(rel_path);
    let canonical_file = std::fs::canonicalize(&target_path)?;
    if !canonical_file.starts_with(&canonical_root) {
        return Err(CoreError::SecurityViolation(format!(
            "Path escapes root folder: {rel_path}"
        )));
    }

    let metadata = std::fs::metadata(&canonical_file)?;
    let mtime = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let size = metadata.len();
    let bytes = std::fs::read(&canonical_file)?;
    let raw_text = std::str::from_utf8(&bytes)
        .map_err(|_| CoreError::InvalidPath("File is not valid UTF-8".to_string()))?;

    let stem = Path::new(rel_path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| rel_path.to_string());
    let parsed = parse_markdown_document(raw_text, &stem);

    let existing_id: Option<String> = conn
        .prepare_cached("SELECT id FROM notes WHERE root_id = ?1 AND relative_path = ?2")?
        .query_row(params![&root.id, rel_path], |row| row.get(0))
        .optional()?;

    let is_update = existing_id.is_some();
    let note_id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let mut category_cache = load_category_cache(conn)?;
    let tx = conn.transaction()?;
    index_parsed_note_cached(
        &tx,
        &note_id,
        &root.id,
        rel_path,
        mtime,
        size,
        &parsed,
        is_update,
        is_update,
        &mut category_cache,
    )?;
    tx.commit()?;

    Ok(note_id)
}

#[allow(clippy::too_many_arguments)]
fn upsert_warning_note(
    tx: &rusqlite::Transaction,
    note_id: &str,
    root_id: &str,
    rel_path: &str,
    title: &str,
    mtime: i64,
    size: u64,
    content_hash: &str,
    warnings: &[String],
    clear_existing_rows: bool,
) -> CoreResult<()> {
    let warnings_json = serde_json::to_string(warnings).unwrap_or_else(|_| "[]".to_string());
    tx.prepare_cached(
        r#"
        INSERT INTO notes (id, root_id, relative_path, title, mtime, size, content_hash, frontmatter_json, warnings_json)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '{}', ?8)
        ON CONFLICT(id) DO UPDATE SET
            relative_path = excluded.relative_path,
            title = excluded.title,
            mtime = excluded.mtime,
            size = excluded.size,
            content_hash = excluded.content_hash,
            warnings_json = excluded.warnings_json
        "#,
    )?
    .execute(params![
        note_id,
        root_id,
        rel_path,
        title,
        mtime,
        size as i64,
        content_hash,
        warnings_json
    ])?;
    if clear_existing_rows {
        tx.prepare_cached("DELETE FROM sections WHERE note_id = ?1")?
            .execute(params![note_id])?;
        tx.prepare_cached("DELETE FROM fts_sections WHERE note_id = ?1")?
            .execute(params![note_id])?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn index_parsed_note_cached(
    tx: &rusqlite::Transaction,
    note_id: &str,
    root_id: &str,
    rel_path: &str,
    mtime: i64,
    size: u64,
    parsed: &ParsedMarkdown,
    is_update: bool,
    clear_fts_here: bool,
    category_cache: &mut HashMap<(String, String), String>,
) -> CoreResult<()> {
    let fm_json_str =
        serde_json::to_string(&parsed.frontmatter_json).unwrap_or_else(|_| "{}".to_string());

    tx.prepare_cached(
        r#"
        INSERT INTO notes (id, root_id, relative_path, title, mtime, size, content_hash, frontmatter_json, warnings_json)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '[]')
        ON CONFLICT(id) DO UPDATE SET
            root_id = excluded.root_id,
            relative_path = excluded.relative_path,
            title = excluded.title,
            mtime = excluded.mtime,
            size = excluded.size,
            content_hash = excluded.content_hash,
            frontmatter_json = excluded.frontmatter_json,
            warnings_json = '[]'
        "#,
    )?
    .execute(params![
        note_id,
        root_id,
        rel_path,
        &parsed.title,
        mtime,
        size as i64,
        &parsed.content_hash,
        fm_json_str,
    ])?;

    if is_update {
        tx.prepare_cached("DELETE FROM sections WHERE note_id = ?1")?
            .execute(params![note_id])?;
        if clear_fts_here {
            tx.prepare_cached("DELETE FROM fts_sections WHERE note_id = ?1")?
                .execute(params![note_id])?;
        }
        // Refresh non-virtual categories (folder & frontmatter) while keeping virtual categories intact
        tx.prepare_cached(
            "DELETE FROM note_categories WHERE note_id = ?1 AND source != 'virtual'",
        )?
        .execute(params![note_id])?;
    }

    {
        let mut insert_sec = tx.prepare_cached(
            r#"
            INSERT INTO sections (id, note_id, section_index, heading, heading_level, start_line, end_line, body)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            "#,
        )?;
        let mut insert_fts = tx.prepare_cached(
            r#"
            INSERT INTO fts_sections (section_id, note_id, title, heading, body)
            VALUES (?1, ?2, ?3, ?4, ?5)
            "#,
        )?;

        for sec in &parsed.sections {
            let sec_id = format!("{}:{}", note_id, sec.section_index);
            insert_sec.execute(params![
                &sec_id,
                note_id,
                sec.section_index as i64,
                &sec.heading,
                sec.heading_level as i64,
                sec.start_line as i64,
                sec.end_line as i64,
                &sec.body,
            ])?;

            let fts_title = if sec.section_index == 0 {
                parsed.title.as_str()
            } else {
                ""
            };

            insert_fts.execute(params![&sec_id, note_id, fts_title, &sec.heading, &sec.body])?;
        }
    }

    // 1. Folder-derived categories
    let folder_cats = derive_folder_categories(rel_path);
    if !folder_cats.is_empty() || !parsed.frontmatter_categories.is_empty() {
        for folder_cat in folder_cats {
            let cat_id = ensure_category_cached(tx, &folder_cat, "folder", category_cache)?;
            tx.prepare_cached(
                "INSERT OR IGNORE INTO note_categories (note_id, category_id, source) VALUES (?1, ?2, 'folder')",
            )?
            .execute(params![note_id, cat_id])?;
        }

        // 2. Frontmatter-derived categories
        for fm_cat in &parsed.frontmatter_categories {
            let cat_id = ensure_category_cached(tx, fm_cat, "frontmatter", category_cache)?;
            tx.prepare_cached(
                "INSERT OR IGNORE INTO note_categories (note_id, category_id, source) VALUES (?1, ?2, 'frontmatter')",
            )?
            .execute(params![note_id, cat_id])?;
        }
    }

    Ok(())
}

fn ensure_category_cached(
    conn: &Connection,
    name: &str,
    kind: &str,
    cache: &mut HashMap<(String, String), String>,
) -> CoreResult<String> {
    let key = (name.to_string(), kind.to_string());
    if let Some(id) = cache.get(&key) {
        return Ok(id.clone());
    }
    let id = ensure_category(conn, name, kind)?;
    cache.insert(key, id.clone());
    Ok(id)
}

pub fn ensure_category(conn: &Connection, name: &str, kind: &str) -> CoreResult<String> {
    if let Some(existing_id) = conn
        .prepare_cached("SELECT id FROM categories WHERE name = ?1 AND kind = ?2")?
        .query_row(params![name, kind], |row| row.get::<_, String>(0))
        .optional()?
    {
        return Ok(existing_id);
    }

    let id = Uuid::new_v4().to_string();
    conn.prepare_cached("INSERT INTO categories (id, name, kind) VALUES (?1, ?2, ?3)")?
        .execute(params![&id, name, kind])?;
    Ok(id)
}

pub fn cleanup_orphan_categories(conn: &Connection) -> CoreResult<()> {
    conn.execute(
        r#"
        DELETE FROM categories
        WHERE id NOT IN (SELECT DISTINCT category_id FROM note_categories)
        "#,
        [],
    )?;
    Ok(())
}

fn derive_folder_categories(rel_path: &str) -> Vec<String> {
    let parent = Path::new(rel_path).parent();
    let Some(p) = parent else {
        return Vec::new();
    };
    let s = normalize_rel_path(p);
    if s.is_empty() || s == "." {
        return Vec::new();
    }
    let mut out = Vec::new();
    let parts: Vec<&str> = s.split('/').filter(|seg| !seg.is_empty()).collect();
    if !parts.is_empty() {
        out.push(parts[0].to_string());
        if parts.len() > 1 {
            out.push(parts.join("/"));
        }
    }
    out
}

pub fn normalize_rel_path(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            std::path::Component::Normal(os) => Some(os.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}
