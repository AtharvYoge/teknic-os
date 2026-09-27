//! Database IPC commands. Async so they run off the main (UI) thread.

use serde_json::Value as JsonValue;
use tauri::State;

use crate::database::{Database, ExecuteResult};
use crate::error::HostResult;

#[tauri::command]
pub async fn db_select(
    database: State<'_, Database>,
    sql: String,
    params: Vec<JsonValue>,
) -> HostResult<Vec<JsonValue>> {
    database.select(&sql, &params)
}

#[tauri::command]
pub async fn db_execute(
    database: State<'_, Database>,
    sql: String,
    params: Vec<JsonValue>,
) -> HostResult<ExecuteResult> {
    database.execute(&sql, &params)
}

#[tauri::command]
pub async fn db_execute_script(database: State<'_, Database>, sql: String) -> HostResult<()> {
    database.execute_script(&sql)
}

#[tauri::command]
pub async fn db_reset_session(database: State<'_, Database>) -> HostResult<()> {
    if database.reset_session()? {
        log::warn!("Rolled back a transaction left open by a previous session");
    }
    Ok(())
}
