use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Item not found: {0}")]
    NotFound(String),

    #[error("Invalid path: {0}")]
    InvalidPath(String),

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Duplicate or overlapping root folder: {0}")]
    DuplicateRoot(String),

    #[error("Security violation: {0}")]
    SecurityViolation(String),

    #[error("Root folder is read-only: {0}")]
    ReadOnlyRoot(String),

    #[error("File conflict detected: file was modified externally (expected {expected_hash}, found {actual_hash})")]
    Conflict {
        note_id: String,
        expected_hash: String,
        actual_hash: String,
        disk_content: String,
        disk_mtime: i64,
    },

    #[error("File watcher error: {0}")]
    Watcher(String),
}

#[derive(Debug, Clone, Serialize)]
pub struct ErrorPayload {
    pub code: String,
    pub message: String,
    pub conflict: Option<ConflictPayload>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConflictPayload {
    pub note_id: String,
    pub expected_hash: String,
    pub actual_hash: String,
    pub disk_content: String,
    pub disk_mtime: i64,
}

impl CoreError {
    pub fn to_payload(&self) -> ErrorPayload {
        match self {
            CoreError::Conflict {
                note_id,
                expected_hash,
                actual_hash,
                disk_content,
                disk_mtime,
            } => ErrorPayload {
                code: "CONFLICT".to_string(),
                message: self.to_string(),
                conflict: Some(ConflictPayload {
                    note_id: note_id.clone(),
                    expected_hash: expected_hash.clone(),
                    actual_hash: actual_hash.clone(),
                    disk_content: disk_content.clone(),
                    disk_mtime: *disk_mtime,
                }),
            },
            CoreError::NotFound(_) => ErrorPayload {
                code: "NOT_FOUND".to_string(),
                message: self.to_string(),
                conflict: None,
            },
            CoreError::InvalidPath(_) => ErrorPayload {
                code: "INVALID_PATH".to_string(),
                message: self.to_string(),
                conflict: None,
            },
            CoreError::InvalidInput(_) => ErrorPayload {
                code: "INVALID_INPUT".to_string(),
                message: self.to_string(),
                conflict: None,
            },
            CoreError::DuplicateRoot(_) => ErrorPayload {
                code: "DUPLICATE_ROOT".to_string(),
                message: self.to_string(),
                conflict: None,
            },
            CoreError::SecurityViolation(_) => ErrorPayload {
                code: "SECURITY_VIOLATION".to_string(),
                message: self.to_string(),
                conflict: None,
            },
            CoreError::ReadOnlyRoot(_) => ErrorPayload {
                code: "READ_ONLY_ROOT".to_string(),
                message: self.to_string(),
                conflict: None,
            },
            _ => ErrorPayload {
                code: "INTERNAL_ERROR".to_string(),
                message: self.to_string(),
                conflict: None,
            },
        }
    }
}

pub type CoreResult<T> = Result<T, CoreError>;
