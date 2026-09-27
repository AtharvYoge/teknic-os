use tauri::State;

use crate::error::HostResult;
use crate::StorageState;

#[tauri::command]
pub fn app_paths(storage: State<'_, StorageState>) -> HostResult<crate::filesystem::AppPaths> {
    storage.0.clone()
}
