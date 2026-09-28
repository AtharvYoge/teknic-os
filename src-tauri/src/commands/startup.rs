use tauri::State;

use crate::error::HostResult;
use crate::startup::StartupReport;
use crate::StartupState;

/// Storage locations and schema version, or the reason startup failed.
#[tauri::command]
pub fn startup_status(startup: State<'_, StartupState>) -> HostResult<StartupReport> {
    startup.0.clone()
}
