use serde::Serialize;

/// Error returned to the frontend. Mirrors `hostErrorSchema` in src/core/database/tauri-driver.ts.
/// Carries technical detail only; the frontend maps it to a human-readable, translated message.
#[derive(Debug, Clone, thiserror::Error, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HostError {
    #[error("sqlite error {extended_code}: {message}")]
    Sqlite { extended_code: i32, message: String },
    #[error("unavailable: {message}")]
    Unavailable { message: String },
    #[error("invalid argument: {message}")]
    InvalidArgument { message: String },
    #[error("io: {message}")]
    Io { message: String },
}

impl HostError {
    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::Unavailable {
            message: message.into(),
        }
    }

    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::InvalidArgument {
            message: message.into(),
        }
    }
}

impl From<rusqlite::Error> for HostError {
    fn from(error: rusqlite::Error) -> Self {
        match &error {
            rusqlite::Error::SqliteFailure(failure, message) => Self::Sqlite {
                extended_code: failure.extended_code,
                message: message.clone().unwrap_or_else(|| failure.to_string()),
            },
            // Bad parameter counts, type conversions, statements that return rows from execute, etc.
            _ => Self::InvalidArgument {
                message: error.to_string(),
            },
        }
    }
}

impl From<std::io::Error> for HostError {
    fn from(error: std::io::Error) -> Self {
        Self::Io {
            message: error.to_string(),
        }
    }
}

pub type HostResult<T> = Result<T, HostError>;
