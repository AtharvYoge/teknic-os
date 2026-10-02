//! Read-only access to a folder the user selected for historical import.
//!
//! The commands never delete, rename, move or write a file. A path is accepted only after
//! it canonicalizes to something inside the selected folder.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;

use crate::error::{HostError, HostResult};

const MAX_FILES: usize = 10_000;
const MAX_DEPTH: usize = 20;
const MAX_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedFile {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at: String,
}

fn io_error(error: std::io::Error) -> HostError {
    HostError::Io {
        message: error.to_string(),
    }
}

fn canonical_dir(root: &Path) -> HostResult<PathBuf> {
    let canon = fs::canonicalize(root).map_err(io_error)?;
    if !canon.is_dir() {
        return Err(HostError::invalid_argument("not a folder"));
    }
    Ok(canon)
}

fn inside(root: &Path, path: &Path) -> HostResult<PathBuf> {
    let canon = fs::canonicalize(path).map_err(io_error)?;
    if !canon.starts_with(root) {
        return Err(HostError::invalid_argument("outside the selected folder"));
    }
    Ok(canon)
}

/// UTC timestamp with millisecond precision. No extra date crate.
fn iso8601(time: SystemTime) -> String {
    let Ok(duration) = time.duration_since(UNIX_EPOCH) else {
        return "1970-01-01T00:00:00.000Z".to_string();
    };
    let secs = duration.as_secs() as i64;
    let millis = duration.subsec_millis();
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!(
        "{year:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        tod / 3600,
        (tod % 3600) / 60,
        tod % 60
    )
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<ListedFile>) -> HostResult<()> {
    if out.len() >= MAX_FILES || depth > MAX_DEPTH {
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(io_error)?;
    for entry in entries {
        if out.len() >= MAX_FILES {
            break;
        }
        let entry = entry.map_err(io_error)?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let file_type = entry.file_type().map_err(io_error)?;
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            walk(&path, depth + 1, out)?;
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let meta = entry.metadata().map_err(io_error)?;
        out.push(ListedFile {
            path: path.to_string_lossy().to_string(),
            name,
            size: meta.len(),
            modified_at: meta
                .modified()
                .map(iso8601)
                .unwrap_or_else(|_| iso8601(UNIX_EPOCH)),
        });
    }
    Ok(())
}

pub fn list_folder(root: &Path) -> HostResult<Vec<ListedFile>> {
    let canon = canonical_dir(root)?;
    let mut files = Vec::new();
    walk(&canon, 0, &mut files)?;
    Ok(files)
}

pub fn read_confined(root: &Path, path: &Path) -> HostResult<Vec<u8>> {
    let canon = canonical_dir(root)?;
    let file = inside(&canon, path)?;
    let meta = fs::metadata(&file).map_err(io_error)?;
    if !meta.is_file() {
        return Err(HostError::invalid_argument("not a file"));
    }
    if meta.len() > MAX_BYTES {
        return Err(HostError::invalid_argument("too_large"));
    }
    fs::read(&file).map_err(io_error)
}

/// Lists files under `root`. Hidden files and symbolic links are skipped.
/// The walk runs off the UI thread.
#[tauri::command]
pub async fn historical_list_files(root: String) -> HostResult<Vec<ListedFile>> {
    tauri::async_runtime::spawn_blocking(move || list_folder(Path::new(&root)))
        .await
        .map_err(|error| HostError::unavailable(error.to_string()))?
}

/// Returns the file bytes as base64. The path must stay inside `root`.
#[tauri::command]
pub async fn historical_read_file(root: String, path: String) -> HostResult<String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_confined(Path::new(&root), Path::new(&path))
    })
    .await
    .map_err(|error| HostError::unavailable(error.to_string()))??;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_a_nested_file_and_refuses_a_path_outside_the_folder() {
        let root = tempfile::tempdir().expect("temp");
        let nested = root.path().join("invoices");
        fs::create_dir(&nested).expect("dir");
        fs::write(nested.join("PI-102.txt"), b"Type: Quotation\n").expect("write");
        let listed = list_folder(root.path()).expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "PI-102.txt");
        let outside = tempfile::tempdir().expect("outside");
        let foreign = outside.path().join("secret.txt");
        fs::write(&foreign, b"nope").expect("write");
        let error = read_confined(root.path(), &foreign).expect_err("confined");
        assert!(matches!(
            error,
            HostError::InvalidArgument { .. } | HostError::Io { .. }
        ));
        let bytes = read_confined(root.path(), Path::new(&listed[0].path)).expect("read");
        assert_eq!(bytes, b"Type: Quotation\n");
    }
}
