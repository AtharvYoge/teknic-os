use serde::Serialize;

/// Error returned to the frontend. Mirrors `hostErrorSchema` in src/core/platform/host-error.ts.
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
    /// Startup could not bring storage or the database into a usable state.
    #[error("startup failed ({stage:?}): {message}")]
    Startup {
        stage: StartupStage,
        message: String,
        /// Files or folders the UI shows next to the message (e.g. the database file).
        #[serde(skip_serializing_if = "Vec::is_empty")]
        paths: Vec<String>,
    },
}

/// Where startup stopped. The UI shows a specific explanation for each.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StartupStage {
    Storage,
    Database,
    IntegrityCheck,
    Backup,
    MigrationInvalid,
    MigrationChecksum,
    SchemaNewer,
    MigrationFailed,
    /// Company data exists in more than one candidate folder; startup will not pick one.
    DataFolderConflict,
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

    pub fn startup(stage: StartupStage, message: impl Into<String>) -> Self {
        Self::Startup {
            stage,
            message: message.into(),
            paths: Vec::new(),
        }
    }

    /// Attaches paths to a startup error so the UI can show them. Other errors are unchanged.
    pub fn with_paths(self, paths: Vec<String>) -> Self {
        match self {
            Self::Startup { stage, message, .. } => Self::Startup {
                stage,
                message,
                paths,
            },
            other => other,
        }
    }

    /// Re-labels a lower-level failure as a startup failure at `stage`, keeping an existing stage.
    pub fn at_stage(self, stage: StartupStage) -> Self {
        match self {
            Self::Startup { .. } => self,
            other => Self::startup(stage, other.to_string()),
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
