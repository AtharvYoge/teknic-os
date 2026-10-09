//! PDF commands. Called by the webview after a document was finalized, outside any transaction.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::database::Database;
use crate::error::{HostError, HostResult};
use crate::filesystem::customers;
use crate::filesystem::AppPaths;
use crate::pdf::{self, PdfRequest};
use crate::StartupState;

fn storage(startup: &StartupState) -> HostResult<AppPaths> {
    match &startup.0 {
        Ok(report) => Ok(report.paths.clone()),
        Err(_) => Err(HostError::unavailable("storage is not ready")),
    }
}

/// The canonical PDF, and its copy in the customer's folder. A failed copy is reported, never
/// raised: the document and the canonical PDF are already complete.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedPdf {
    pub path: PathBuf,
    pub export_path: Option<PathBuf>,
    pub export_error: Option<String>,
}

fn payload_identity(data: &str) -> HostResult<(String, String)> {
    let value: serde_json::Value = serde_json::from_str(data).map_err(|error| {
        HostError::invalid_argument(format!("document data is not JSON: {error}"))
    })?;
    let field = |name: &str| {
        value
            .get(name)
            .and_then(|v| v.as_str())
            .map(str::to_owned)
            .ok_or_else(|| HostError::invalid_argument(format!("{name} is missing")))
    };
    Ok((field("documentId")?, field("number")?))
}

fn export(
    database: &Database,
    paths: &AppPaths,
    request: &PdfRequest,
    generated_pdf: &Path,
) -> HostResult<PathBuf> {
    let (document_id, number) = payload_identity(&request.data)?;
    database.read_signed_in(|connection| {
        customers::export_document(
            connection,
            &paths.customers,
            &document_id,
            &number,
            generated_pdf,
            &request.file_name,
        )
    })
}

/// Renders the finalized document under `generated/`, then copies it into
/// `Customers/<customer>/<type>/` for the customer the document is linked to in the database.
#[tauri::command]
pub async fn render_document_pdf(
    startup: State<'_, StartupState>,
    database: State<'_, Database>,
    request: PdfRequest,
) -> HostResult<RenderedPdf> {
    let paths = storage(&startup)?;
    let path = pdf::write_generated(&paths.generated, &request)?;
    log::info!("Rendered {}", path.display());
    let (export_path, export_error) = match export(&database, &paths, &request, &path) {
        Ok(copy) => {
            log::info!("Exported {}", copy.display());
            (Some(copy), None)
        }
        Err(error) => {
            log::warn!("Customer folder export failed: {error}");
            (None, Some(error.to_string()))
        }
    };
    Ok(RenderedPdf {
        path,
        export_path,
        export_error,
    })
}

fn reveal(target: &Path) -> HostResult<()> {
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = std::process::Command::new("xdg-open");
    command.arg(target).spawn()?;
    Ok(())
}

/// Opens a generated PDF, or its customer-folder copy, in the system's default viewer.
#[tauri::command]
pub async fn open_generated_pdf(startup: State<'_, StartupState>, path: PathBuf) -> HostResult<()> {
    let paths = storage(&startup)?;
    let target = pdf::checked_generated_path(&paths.generated, &path)
        .or_else(|_| pdf::checked_generated_path(&paths.customers, &path))?;
    reveal(&target)
}

/// Creates the customer's folder (and its three document-type folders) if it does not exist yet.
#[tauri::command]
pub async fn customer_folder_provision(
    startup: State<'_, StartupState>,
    database: State<'_, Database>,
    customer_id: String,
) -> HostResult<PathBuf> {
    let paths = storage(&startup)?;
    database.read_signed_in(|connection| {
        customers::folder_for_customer(connection, &paths.customers, &customer_id)
    })
}

/// Opens the customer's folder in the file manager, creating it first when needed.
#[tauri::command]
pub async fn customer_folder_open(
    startup: State<'_, StartupState>,
    database: State<'_, Database>,
    customer_id: String,
) -> HostResult<()> {
    let paths = storage(&startup)?;
    let folder = database.read_signed_in(|connection| {
        customers::folder_for_customer(connection, &paths.customers, &customer_id)
    })?;
    reveal(&folder)
}
