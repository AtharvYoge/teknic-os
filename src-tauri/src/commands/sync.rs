//! LAN sync commands. Only the owner may pair, unpair or resolve; any signed-in user may see the
//! status and start an exchange.

use std::sync::Arc;

use tauri::State;

use crate::database::Database;
use crate::error::{HostError, HostResult};
use crate::sync::{Engine, SyncStatus};

/// The running sync engine, or why it is not running.
pub struct SyncState(pub Result<Arc<Engine>, String>);

fn engine(state: &SyncState) -> HostResult<Arc<Engine>> {
    state
        .0
        .as_ref()
        .map(Arc::clone)
        .map_err(|reason| HostError::unavailable(format!("sync_unavailable: {reason}")))
}

fn signed_in(database: &Database) -> HostResult<()> {
    database.require_signed_in().map(|_| ())
}

#[tauri::command]
pub async fn sync_status(
    state: State<'_, SyncState>,
    database: State<'_, Database>,
) -> HostResult<SyncStatus> {
    signed_in(&database)?;
    engine(&state)?.status()
}

#[tauri::command]
pub async fn sync_now(
    state: State<'_, SyncState>,
    database: State<'_, Database>,
) -> HostResult<()> {
    signed_in(&database)?;
    let engine = engine(&state)?;
    tauri::async_runtime::spawn_blocking(move || engine.sync_all())
        .await
        .map_err(|e| HostError::unavailable(e.to_string()))?
}

#[tauri::command]
pub async fn sync_pair_start(
    state: State<'_, SyncState>,
    database: State<'_, Database>,
) -> HostResult<String> {
    database.require_owner()?;
    engine(&state)?.pair_start()
}

#[tauri::command]
pub async fn sync_pair_cancel(
    state: State<'_, SyncState>,
    database: State<'_, Database>,
) -> HostResult<()> {
    database.require_owner()?;
    engine(&state)?.pair_cancel();
    Ok(())
}

#[tauri::command]
pub async fn sync_pair_join(
    state: State<'_, SyncState>,
    database: State<'_, Database>,
    address: String,
    code: String,
) -> HostResult<String> {
    database.require_owner()?;
    let engine = engine(&state)?;
    tauri::async_runtime::spawn_blocking(move || engine.pair_join(&address, &code))
        .await
        .map_err(|e| HostError::unavailable(e.to_string()))?
}

#[tauri::command]
pub async fn sync_unpair(
    state: State<'_, SyncState>,
    database: State<'_, Database>,
    device_id: String,
) -> HostResult<()> {
    database.require_owner()?;
    engine(&state)?.unpair(&device_id)
}

#[tauri::command]
pub async fn sync_resolve(
    state: State<'_, SyncState>,
    database: State<'_, Database>,
    kind: String,
    id: i64,
) -> HostResult<()> {
    database.require_owner()?;
    engine(&state)?.resolve(&kind, id)
}
