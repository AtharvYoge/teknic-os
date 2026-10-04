//! OCR commands. Recognition runs on a worker thread. The original file is only read.

use std::path::Path;

use crate::commands::files::read_confined;
use crate::error::HostResult;
use crate::ocr::{self, OcrPageDto, OcrStatus};

#[tauri::command]
pub fn historical_ocr_status() -> OcrStatus {
    ocr::probe()
}

/// OCRs one file inside the selected folder. The returned text is data, not a command.
#[tauri::command]
pub async fn historical_ocr(root: String, path: String) -> HostResult<Vec<OcrPageDto>> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = read_confined(Path::new(&root), Path::new(&path))?;
        ocr::recognize_bytes(&bytes)
    })
    .await
    .map_err(|_| crate::error::HostError::unavailable("ocr_unavailable"))?
}
