//! Credential and completion commands. The key is stored and read only in this process.

use serde::Serialize;
use tauri::async_runtime::spawn_blocking;
use tauri::State;

use crate::ai::{self, Completion, CompletionRequest, KeyringStore, SecretStore};
use crate::database::Database;
use crate::error::{HostError, HostResult};

fn store() -> KeyringStore {
    KeyringStore::ai()
}

/// Whether a key exists, never the key. `storeAvailable` is false when the OS credential store
/// cannot be reached, which is a different problem from "no key saved".
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    pub key_configured: bool,
    pub store_available: bool,
}

pub fn credential_status(store: &dyn SecretStore) -> CredentialStatus {
    match store.get() {
        Ok(value) => CredentialStatus {
            key_configured: value.is_some_and(|value| !value.is_empty()),
            store_available: true,
        },
        Err(_) => CredentialStatus {
            key_configured: false,
            store_available: false,
        },
    }
}

#[tauri::command]
pub fn ai_credential_status() -> HostResult<CredentialStatus> {
    Ok(credential_status(&store()))
}

#[tauri::command]
pub fn ai_credential_set(database: State<'_, Database>, secret: String) -> HostResult<()> {
    database.require_owner()?;
    let accepted = ai::accept_secret(&secret)?;
    store()
        .set(accepted)
        .map_err(|_| HostError::unavailable("store"))
}

#[tauri::command]
pub fn ai_credential_clear(database: State<'_, Database>) -> HostResult<()> {
    database.require_owner()?;
    store().clear().map_err(|_| HostError::unavailable("store"))
}

#[tauri::command]
pub async fn ai_complete(request: CompletionRequest) -> HostResult<Completion> {
    spawn_blocking(move || ai::complete(&store(), &request))
        .await
        .map_err(|_| HostError::unavailable("unavailable"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::MemoryStore;

    #[test]
    fn status_reports_a_saved_key_without_returning_it() {
        let store = MemoryStore::new();
        assert_eq!(
            credential_status(&store),
            CredentialStatus {
                key_configured: false,
                store_available: true
            }
        );
        store.set("local-test-value").unwrap();
        let status = credential_status(&store);
        assert!(status.key_configured);
        assert!(!serde_json::to_string(&status)
            .unwrap()
            .contains("local-test-value"));
    }
}
