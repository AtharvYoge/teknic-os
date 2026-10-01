//! Credential and completion commands. The key is stored and read only in this process.

use tauri::async_runtime::spawn_blocking;

use crate::ai::{self, Completion, CompletionRequest, KeyringStore, SecretStore};
use crate::error::{HostError, HostResult};

fn store() -> KeyringStore {
    KeyringStore
}

#[tauri::command]
pub fn ai_credential_status() -> HostResult<bool> {
    match store().get() {
        Ok(Some(value)) if !value.is_empty() => Ok(true),
        Ok(_) => Ok(false),
        Err(_) => Err(HostError::unavailable("unavailable")),
    }
}

#[tauri::command]
pub fn ai_credential_set(secret: String) -> HostResult<()> {
    let accepted = ai::accept_secret(&secret)?;
    store()
        .set(accepted)
        .map_err(|_| HostError::unavailable("unavailable"))
}

#[tauri::command]
pub fn ai_credential_clear() -> HostResult<()> {
    store()
        .clear()
        .map_err(|_| HostError::unavailable("unavailable"))
}

#[tauri::command]
pub async fn ai_complete(request: CompletionRequest) -> HostResult<Completion> {
    spawn_blocking(move || ai::complete(&store(), &request))
        .await
        .map_err(|_| HostError::unavailable("unavailable"))?
}
