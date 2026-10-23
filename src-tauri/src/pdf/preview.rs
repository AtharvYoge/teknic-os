//! Draft previews: rendered into a temporary folder of their own, never under `generated/` or a
//! customer folder. Nothing here reads or writes the database. The folder is emptied when the
//! viewer closes and when the app starts.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine;
use serde::Serialize;

use crate::error::{HostError, HostResult};
use crate::pdf::{render_preview, PdfRequest};

const FOLDER: &str = "TEKNIC OS preview";
static SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// The preview folder under the system temporary folder.
pub fn preview_dir() -> PathBuf {
    std::env::temp_dir().join(FOLDER)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFiles {
    pub path: PathBuf,
    /// One `data:image/png;base64,` URL per page.
    pub pages: Vec<String>,
    /// Design warnings (adjusted values, or the reason Classic was used instead).
    pub warnings: Vec<crate::design::Warning>,
}

/// Renders a draft preview into `dir`. A payload without its watermark is refused, so a preview
/// can never look like an issued document.
pub fn write_preview(
    dir: &Path,
    request: &PdfRequest,
    pixel_per_pt: f32,
) -> HostResult<PreviewFiles> {
    let value: serde_json::Value = serde_json::from_str(&request.data).map_err(|error| {
        HostError::invalid_argument(format!("document data is not JSON: {error}"))
    })?;
    let marked = value
        .get("watermark")
        .and_then(|mark| mark.as_str())
        .is_some_and(|mark| !mark.trim().is_empty());
    if !marked {
        return Err(HostError::invalid_argument(
            "a preview must carry its watermark",
        ));
    }
    let preview = render_preview(&request.data, &request.logos, &request.assets, pixel_per_pt)?;
    fs::create_dir_all(dir)?;
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("preview-{stamp}-{sequence}.pdf"));
    fs::write(&path, &preview.pdf)?;
    let pages = preview
        .pages
        .iter()
        .map(|png| {
            format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(png)
            )
        })
        .collect();
    Ok(PreviewFiles {
        path,
        pages,
        warnings: preview.warnings,
    })
}

/// Removes every preview file. Returns how many were removed; a missing folder is fine.
pub fn clear(dir: &Path) -> HostResult<usize> {
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut removed = 0;
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_file() {
            fs::remove_file(&path)?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGLISH: &str = include_str!("../../pdf/fixtures/payload-en.json");

    fn request(watermark: Option<&str>) -> PdfRequest {
        let mut value: serde_json::Value = serde_json::from_str(ENGLISH).unwrap();
        if let Some(mark) = watermark {
            value["watermark"] = mark.into();
        }
        PdfRequest {
            file_name: "ignored.pdf".into(),
            data: value.to_string(),
            logos: Vec::new(),
            assets: Vec::new(),
        }
    }

    #[test]
    fn previews_go_to_their_own_folder_with_page_images_and_are_cleaned() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join(FOLDER);
        let files = write_preview(&dir, &request(Some("DRAFT PREVIEW")), 1.0).unwrap();
        assert!(files.path.starts_with(&dir));
        assert!(fs::read(&files.path).unwrap().starts_with(b"%PDF-"));
        assert!(!files.pages.is_empty());
        assert!(files.pages[0].starts_with("data:image/png;base64,"));
        write_preview(&dir, &request(Some("DRAFT PREVIEW")), 1.0).unwrap();
        // Only the preview folder was written.
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        assert_eq!(clear(&dir).unwrap(), 2);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        assert_eq!(clear(&root.path().join("missing")).unwrap(), 0);
    }

    #[test]
    fn a_preview_without_its_watermark_is_refused() {
        let root = tempfile::tempdir().unwrap();
        assert!(write_preview(root.path(), &request(None), 1.0).is_err());
        assert!(write_preview(root.path(), &request(Some("  ")), 1.0).is_err());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
    }
}
