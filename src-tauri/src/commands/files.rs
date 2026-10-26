//! Read-only access to a folder the user selected for historical import.
//!
//! The commands never delete, rename, move or write a file. A path is accepted only after
//! it canonicalizes to something inside the selected folder.

use std::collections::HashSet;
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

/// A path pasted from Explorer's "Copy as path" arrives wrapped in quotes, often with a
/// trailing space or newline. Strip both before touching the disk.
pub fn clean_root(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    let unquoted = trimmed
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .or_else(|| {
            trimmed
                .strip_prefix('\'')
                .and_then(|rest| rest.strip_suffix('\''))
        })
        .unwrap_or(trimmed);
    PathBuf::from(unquoted.trim())
}

fn canonical_dir(root: &Path) -> HostResult<PathBuf> {
    let canon = fs::canonicalize(root).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => HostError::invalid_argument("folder_not_found"),
        _ => io_error(error),
    })?;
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

/// Iterative walk. An unreadable folder or entry (permission denied, a locked file, a
/// OneDrive placeholder that fails to hydrate) is skipped and counted instead of failing the
/// whole scan. Visited folders are tracked by canonical path so a junction loop ends.
fn walk(root: &Path, out: &mut Vec<ListedFile>) -> usize {
    let mut skipped = 0;
    let mut visited = HashSet::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        if out.len() >= MAX_FILES {
            break;
        }
        let Ok(canon) = fs::canonicalize(&dir) else {
            skipped += 1;
            continue;
        };
        if !visited.insert(canon) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            skipped += 1;
            continue;
        };
        for entry in entries {
            if out.len() >= MAX_FILES {
                break;
            }
            let Ok(entry) = entry else {
                skipped += 1;
                continue;
            };
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(file_type) = entry.file_type() else {
                skipped += 1;
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                if depth < MAX_DEPTH {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            // A name that is not valid Unicode cannot round-trip through the UI path string.
            let (Some(path_text), Ok(meta)) = (path.to_str(), entry.metadata()) else {
                skipped += 1;
                continue;
            };
            out.push(ListedFile {
                path: path_text.to_string(),
                name,
                size: meta.len(),
                modified_at: meta
                    .modified()
                    .map(iso8601)
                    .unwrap_or_else(|_| iso8601(UNIX_EPOCH)),
            });
        }
    }
    skipped
}

pub fn list_folder(root: &Path) -> HostResult<Vec<ListedFile>> {
    let canon = canonical_dir(root)?;
    let mut files = Vec::new();
    let skipped = walk(&canon, &mut files);
    if skipped > 0 {
        log::warn!("vault scan skipped {skipped} unreadable entries");
    }
    if files.len() >= MAX_FILES {
        log::warn!("vault scan stopped at {MAX_FILES} files");
    }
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
    tauri::async_runtime::spawn_blocking(move || list_folder(&clean_root(&root)))
        .await
        .map_err(|error| HostError::unavailable(error.to_string()))?
}

/// Returns the file bytes as base64. The path must stay inside `root`.
#[tauri::command]
pub async fn historical_read_file(root: String, path: String) -> HostResult<String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_confined(&clean_root(&root), Path::new(&path))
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

    #[test]
    fn strips_pasted_quotes_and_whitespace() {
        assert_eq!(
            clean_root(" \"C:\\Docs\\Old\"\n"),
            PathBuf::from("C:\\Docs\\Old")
        );
        assert_eq!(clean_root("'/tmp/a b'"), PathBuf::from("/tmp/a b"));
        let root = tempfile::tempdir().expect("temp");
        fs::write(root.path().join("a.txt"), b"x").expect("write");
        let quoted = format!("\"{}\" ", root.path().display());
        assert_eq!(list_folder(&clean_root(&quoted)).expect("list").len(), 1);
    }

    #[test]
    fn a_missing_path_or_a_file_is_a_clear_error() {
        let root = tempfile::tempdir().expect("temp");
        let missing = list_folder(&root.path().join("nope")).expect_err("missing");
        assert!(matches!(missing, HostError::InvalidArgument { .. }));
        let file = root.path().join("a.txt");
        fs::write(&file, b"x").expect("write");
        let not_dir = list_folder(&file).expect_err("file");
        assert!(matches!(not_dir, HostError::InvalidArgument { .. }));
    }

    #[test]
    fn deep_trees_stop_at_the_depth_limit_and_many_files_at_the_cap() {
        let root = tempfile::tempdir().expect("temp");
        let mut dir = root.path().to_path_buf();
        for level in 0..(MAX_DEPTH + 5) {
            dir = dir.join(format!("d{level}"));
        }
        fs::create_dir_all(&dir).expect("deep");
        fs::write(dir.join("deep.txt"), b"x").expect("write");
        fs::write(root.path().join("top.txt"), b"x").expect("write");
        let listed = list_folder(root.path()).expect("list");
        assert_eq!(listed.len(), 1);
        let many = tempfile::tempdir().expect("temp");
        for index in 0..(MAX_FILES + 10) {
            fs::write(many.path().join(format!("{index}.txt")), b"").expect("write");
        }
        assert_eq!(list_folder(many.path()).expect("list").len(), MAX_FILES);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_loop_and_an_unreadable_folder_do_not_stop_the_scan() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().expect("temp");
        let inner = root.path().join("inner");
        fs::create_dir(&inner).expect("dir");
        std::os::unix::fs::symlink(root.path(), inner.join("loop")).expect("link");
        fs::write(inner.join("ok.txt"), b"x").expect("write");
        let locked = root.path().join("locked");
        fs::create_dir(&locked).expect("dir");
        fs::write(locked.join("hidden.txt"), b"x").expect("write");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).expect("chmod");
        let listed = list_folder(root.path());
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).expect("chmod");
        let names: Vec<_> = listed.expect("list").into_iter().map(|f| f.name).collect();
        assert!(names.contains(&"ok.txt".to_string()));
    }
}
