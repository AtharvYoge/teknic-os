//! PDF commands. Called by the webview after a document was finalized, outside any transaction.

use std::path::PathBuf;

use tauri::State;

use crate::error::{HostError, HostResult};
use crate::pdf::{self, PdfRequest};
use crate::StartupState;

fn generated_dir(startup: &StartupState) -> HostResult<PathBuf> {
    match &startup.0 {
        Ok(report) => Ok(report.paths.generated.clone()),
        Err(_) => Err(HostError::unavailable("storage is not ready")),
    }
}

/// Renders the finalized document and returns the path of the PDF under `generated/`.
#[tauri::command]
pub async fn render_document_pdf(
    startup: State<'_, StartupState>,
    request: PdfRequest,
) -> HostResult<PathBuf> {
    let generated = generated_dir(&startup)?;
    let path = pdf::write_generated(&generated, &request)?;
    log::info!("Rendered {}", path.display());
    Ok(path)
}

/// Opens a generated PDF in the system's default viewer.
#[tauri::command]
pub async fn open_generated_pdf(startup: State<'_, StartupState>, path: PathBuf) -> HostResult<()> {
    let generated = generated_dir(&startup)?;
    let target = pdf::checked_generated_path(&generated, &path)?;
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(&target).spawn()?;
    Ok(())
}
