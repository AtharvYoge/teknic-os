//! Backup and restore commands. The webview sends a folder path and receives a summary.
//! Database bytes and document text are not returned.

use std::path::PathBuf;

use tauri::State;

use crate::auth::SignedInUser;
use crate::backup::{self, BackupActor, BackupReport, InspectedBackup, RestoreReport};
use crate::database::migrations::MIGRATIONS;
use crate::database::Database;
use crate::error::{HostError, HostResult};
use crate::filesystem::AppPaths;
use crate::time::UtcTimestamp;
use crate::StartupState;

fn ready(startup: &StartupState) -> HostResult<AppPaths> {
    match &startup.0 {
        Ok(report) => Ok(report.paths.clone()),
        Err(_) => Err(HostError::unavailable("storage is not ready")),
    }
}

fn schema_version() -> u32 {
    MIGRATIONS
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0)
}

fn actor_of(user: Option<SignedInUser>) -> Option<BackupActor> {
    user.map(|user| BackupActor {
        id: user.id,
        name: user.display_name,
    })
}

#[tauri::command]
pub async fn backup_create(
    startup: State<'_, StartupState>,
    database: State<'_, Database>,
    destination: String,
) -> HostResult<BackupReport> {
    let paths = ready(&startup)?;
    let actor = actor_of(database.require_owner()?);
    backup::create_backup_as(
        &paths,
        PathBuf::from(destination).as_path(),
        env!("CARGO_PKG_VERSION"),
        UtcTimestamp::now(),
        actor,
    )
}

#[tauri::command]
pub async fn backup_inspect(
    startup: State<'_, StartupState>,
    database: State<'_, Database>,
    path: String,
) -> HostResult<InspectedBackup> {
    let _ = ready(&startup)?;
    database.require_owner()?;
    backup::inspect_backup(PathBuf::from(path).as_path(), schema_version())
}

#[tauri::command]
pub async fn backup_restore(
    startup: State<'_, StartupState>,
    database: State<'_, Database>,
    path: String,
) -> HostResult<RestoreReport> {
    let paths = ready(&startup)?;
    database.require_owner()?;
    backup::restore_backup(
        &database,
        &paths,
        PathBuf::from(path).as_path(),
        MIGRATIONS,
        UtcTimestamp::now(),
        false,
    )
}
