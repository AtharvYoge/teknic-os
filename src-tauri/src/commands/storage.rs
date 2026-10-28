//! Moving the company data folder (owner only). See `filesystem::relocate`.

use std::path::PathBuf;

use tauri::{AppHandle, Manager, State};

use crate::database::Database;
use crate::error::{HostError, HostResult};
use crate::filesystem::relocate::{self, RelocationReport};
use crate::filesystem::{machine_root, DATA_ROOT_ENV};
use crate::StartupState;

#[tauri::command]
pub async fn storage_move(
    app: AppHandle,
    startup: State<'_, StartupState>,
    database: State<'_, Database>,
    destination: String,
) -> HostResult<RelocationReport> {
    database.require_owner()?;
    let paths = match &startup.0 {
        Ok(report) => report.paths.clone(),
        Err(_) => return Err(HostError::unavailable("storage is not ready")),
    };
    let per_user = app
        .path()
        .app_local_data_dir()
        .map_err(|error| HostError::Io {
            message: error.to_string(),
        })?;
    let config_dir = machine_root(per_user)?;
    let environment = std::env::var(DATA_ROOT_ENV).is_ok_and(|value| !value.trim().is_empty());
    relocate::relocate(
        &database,
        &paths,
        &config_dir,
        environment,
        PathBuf::from(destination).as_path(),
    )
}

/// After a move the old connection is closed; a restart opens the database in the new folder.
#[tauri::command]
pub fn app_restart(app: AppHandle) {
    app.restart();
}
