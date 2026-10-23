//! Document Designer commands. Owner only, checked here: the webview cannot get around it.

use std::path::PathBuf;

use tauri::State;

use crate::database::Database;
use crate::design::assets::{self, DroppedImage};
use crate::design::store::{self, SaveReport, SaveRequest};
use crate::error::{HostError, HostResult};

/// Reads an image file dropped from the desktop onto the designer canvas, after checking its
/// type, size and signature. Off the UI thread.
#[tauri::command]
pub async fn design_read_image(
    database: State<'_, Database>,
    path: String,
) -> HostResult<DroppedImage> {
    database.require_owner()?;
    tauri::async_runtime::spawn_blocking(move || assets::read_dropped(&PathBuf::from(path)))
        .await
        .map_err(|error| HostError::unavailable(error.to_string()))?
}

/// Validates and stores the working design of one document type and layout, with its new images.
#[tauri::command]
pub async fn design_save(
    database: State<'_, Database>,
    request: SaveRequest,
) -> HostResult<SaveReport> {
    database.write_as_owner(|connection, actor| store::save(connection, actor, &request))
}
