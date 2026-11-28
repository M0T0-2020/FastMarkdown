use crate::error::CoreResult;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub fn default_db_path() -> PathBuf {
    if let Ok(env_path) = std::env::var("MDNOTES_DB_PATH") {
        let p = PathBuf::from(env_path);
        if let Some(parent) = p.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        return p;
    }

    let base_dir = dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("FastMarkdown");
    let _ = std::fs::create_dir_all(&base_dir);
    base_dir.join("mdnotes_index.sqlite3")
}

pub fn open_connection_configured(db_path: &Path) -> CoreResult<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(db_path)?;
    conn.busy_timeout(Duration::from_millis(5000))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    let _ = conn.pragma_update(None, "temp_store", "MEMORY");
    let _ = conn.pragma_update(None, "cache_size", -16384i64);
    let _ = conn.pragma_update(None, "mmap_size", 67_108_864i64);
    Ok(conn)
}

pub fn open_connection(db_path: &Path) -> CoreResult<Connection> {
    let conn = open_connection_configured(db_path)?;
    init_schema(&conn)?;
    Ok(conn)
}

pub fn init_schema(conn: &Connection) -> CoreResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS roots (
            id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            canonical_path TEXT NOT NULL UNIQUE,
            read_only INTEGER NOT NULL DEFAULT 1,
            enabled INTEGER NOT NULL DEFAULT 1,
            mcp_exposed INTEGER NOT NULL DEFAULT 1,
            exclude_globs TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            last_synced_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY,
            root_id TEXT NOT NULL,
            relative_path TEXT NOT NULL,
            title TEXT NOT NULL,
            mtime INTEGER NOT NULL,
            size INTEGER NOT NULL,
            content_hash TEXT NOT NULL,
            frontmatter_json TEXT NOT NULL DEFAULT '{}',
            warnings_json TEXT NOT NULL DEFAULT '[]',
            UNIQUE(root_id, relative_path),
            FOREIGN KEY(root_id) REFERENCES roots(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_notes_root_id ON notes(root_id);
        CREATE INDEX IF NOT EXISTS idx_notes_mtime ON notes(mtime DESC);
        CREATE INDEX IF NOT EXISTS idx_notes_root_mtime ON notes(root_id, mtime DESC);
        CREATE INDEX IF NOT EXISTS idx_notes_title ON notes(title);
        CREATE INDEX IF NOT EXISTS idx_notes_hash ON notes(content_hash);

        CREATE TABLE IF NOT EXISTS sections (
            id TEXT PRIMARY KEY,
            note_id TEXT NOT NULL,
            section_index INTEGER NOT NULL,
            heading TEXT NOT NULL,
            heading_level INTEGER NOT NULL,
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            body TEXT NOT NULL,
            FOREIGN KEY(note_id) REFERENCES notes(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_sections_note_id ON sections(note_id, section_index);

        CREATE TABLE IF NOT EXISTS categories (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            UNIQUE(name, kind)
        );

        CREATE INDEX IF NOT EXISTS idx_categories_name ON categories(name);
        CREATE INDEX IF NOT EXISTS idx_categories_name_lower ON categories(LOWER(name));

        CREATE TABLE IF NOT EXISTS note_categories (
            note_id TEXT NOT NULL,
            category_id TEXT NOT NULL,
            source TEXT NOT NULL,
            PRIMARY KEY(note_id, category_id),
            FOREIGN KEY(note_id) REFERENCES notes(id) ON DELETE CASCADE,
            FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_note_categories_cat ON note_categories(category_id);

        CREATE VIRTUAL TABLE IF NOT EXISTS fts_sections USING fts5(
            section_id UNINDEXED,
            note_id UNINDEXED,
            title,
            heading,
            body,
            tokenize='trigram'
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS note_annotations (
            id TEXT PRIMARY KEY,
            note_id TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'important',
            quote TEXT NOT NULL,
            prefix TEXT NOT NULL DEFAULT '',
            suffix TEXT NOT NULL DEFAULT '',
            start_offset INTEGER NOT NULL DEFAULT 0,
            end_offset INTEGER NOT NULL DEFAULT 0,
            heading TEXT NOT NULL DEFAULT '',
            start_line INTEGER NOT NULL DEFAULT 1,
            comment TEXT NOT NULL DEFAULT '',
            resolved INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            FOREIGN KEY(note_id) REFERENCES notes(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_note_annotations_note ON note_annotations(note_id, start_offset);
        CREATE INDEX IF NOT EXISTS idx_note_annotations_updated ON note_annotations(updated_at DESC);

        CREATE TABLE IF NOT EXISTS note_reading_states (
            note_id TEXT PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'unread',
            updated_at INTEGER NOT NULL,
            FOREIGN KEY(note_id) REFERENCES notes(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_note_reading_states_status ON note_reading_states(status);
        "#,
    )?;
    Ok(())
}
