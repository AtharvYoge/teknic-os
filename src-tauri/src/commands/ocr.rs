//! OCR commands. Recognition runs on a worker thread. The original file is only read.

use std::path::Path;

use crate::commands::files::{clean_root, read_confined};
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
        let bytes = read_confined(&clean_root(&root), Path::new(&path))?;
        ocr::isolated::recognize_isolated(&bytes)
    })
    .await
    .map_err(|_| crate::error::HostError::unavailable("ocr_unavailable"))?
}

/// The text layer of one PDF inside the selected folder, read in the worker process. An empty
/// list means the PDF has no text and may need OCR.
#[tauri::command]
pub async fn historical_pdf_text(root: String, path: String) -> HostResult<Vec<OcrPageDto>> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = read_confined(&clean_root(&root), Path::new(&path))?;
        ocr::isolated::pdf_text_isolated(&bytes)
    })
    .await
    .map_err(|_| crate::error::HostError::unavailable("pdf_text_unavailable"))?
}
