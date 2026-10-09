//! Moving the company data to another folder (owner only).
//!
//! validate → hold the webview connection idle → copy the database (SQLite backup API) and the
//! data folders → verify hashes, sizes, integrity and row counts → test a write → point
//! bootstrap.json at the new folder → close the old connection until the app restarts.
//!
//! The old folder is never modified or deleted. Until bootstrap.json is replaced, any failure
//! leaves the app on the old folder exactly as before; the partial copy is removed.
//! Logs stay in the per-user log folder and secrets stay in the OS credential store: neither is
//! company data.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;

use super::paths::{
    ensure_directories, layout, resolve_root, AppPaths, RootSource, BOOTSTRAP_FILE,
};
use crate::backup::{copy_tree, sha256_file, snapshot_database, ManifestFile};
use crate::database::{maintenance, migrations, open_connection, Database};
use crate::error::{HostError, HostResult};

/// Folders copied under the new root. The database is copied separately.
const DATA_FOLDERS: &[&str] = &[
    "documents",
    "originals",
    "generated",
    "Customers",
    "backups",
];
const PROBE_FILE: &str = ".teknic-write-test";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RelocationReport {
    pub previous_root: PathBuf,
    pub new_root: PathBuf,
    pub files_copied: usize,
    pub bytes_copied: u64,
}

fn refuse(code: &str, detail: impl Into<String>) -> HostError {
    HostError::invalid_argument(format!("storage.{code}: {}", detail.into()))
}

fn is_inside(path: &Path, parent: &Path) -> bool {
    path == parent || path.starts_with(parent)
}

fn folder_bytes(path: &Path) -> HostResult<u64> {
    if !path.exists() {
        return Ok(0);
    }
    let mut total = 0;
    let mut pending = vec![path.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file() {
                total += entry.metadata()?.len();
            }
        }
    }
    Ok(total)
}

#[cfg(windows)]
fn free_bytes(path: &Path) -> Option<u64> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut free = 0_u64;
    let name = HSTRING::from(path.as_os_str());
    unsafe { GetDiskFreeSpaceExW(&name, Some(&mut free), None, None) }.ok()?;
    Some(free)
}

#[cfg(not(windows))]
fn free_bytes(_path: &Path) -> Option<u64> {
    None
}

/// The destination must be an empty (or new), writable folder outside the current data folder,
/// and the current data folder must not be inside it.
pub fn validate_target(paths: &AppPaths, destination: &Path) -> HostResult<PathBuf> {
    if !destination.is_absolute() {
        return Err(refuse(
            "destination",
            "choose a full folder path, for example D:\\TEKNIC OS",
        ));
    }
    if destination.exists() {
        if !destination.is_dir() {
            return Err(refuse(
                "destination",
                "the destination is a file, not a folder",
            ));
        }
        if fs::read_dir(destination)?.next().is_some() {
            return Err(refuse("destination", "choose an empty folder"));
        }
    }
    let root = fs::canonicalize(&paths.root)?;
    let created = !destination.exists();
    fs::create_dir_all(destination).map_err(|error| {
        refuse(
            "destination",
            format!("the folder cannot be created: {error}"),
        )
    })?;
    let target = fs::canonicalize(destination)?;
    let checked = check_target(paths, &root, &target);
    if checked.is_err() && created {
        let _ = fs::remove_dir(&target);
    }
    checked.map(|()| target)
}

fn check_target(paths: &AppPaths, root: &Path, target: &Path) -> HostResult<()> {
    let root = root.to_path_buf();
    let target = target.to_path_buf();
    if is_inside(&target, &root) || is_inside(&root, &target) {
        return Err(refuse(
            "destination",
            "the new folder cannot be inside the current data folder or contain it",
        ));
    }
    let probe = target.join(PROBE_FILE);
    fs::write(&probe, b"teknic")
        .and_then(|()| fs::read(&probe))
        .and_then(|bytes| {
            fs::remove_file(&probe)?;
            Ok(bytes)
        })
        .ok()
        .filter(|bytes| bytes == b"teknic")
        .ok_or_else(|| refuse("destination", "TEKNIC OS cannot write to that folder"))?;
    let needed = fs::metadata(&paths.database_file)
        .map(|m| m.len())
        .unwrap_or(0)
        + DATA_FOLDERS
            .iter()
            .map(|name| folder_bytes(&paths.root.join(name)))
            .sum::<HostResult<u64>>()?;
    if let Some(free) = free_bytes(&target) {
        if free < needed + needed / 10 + 50 * 1024 * 1024 {
            return Err(refuse(
                "space",
                "there is not enough free space on that drive",
            ));
        }
    }
    Ok(())
}

fn table_counts(connection: &Connection) -> HostResult<Vec<(String, i64)>> {
    let names: Vec<String> = connection
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    names
        .into_iter()
        .map(|name| {
            let count: i64 =
                connection.query_row(&format!("SELECT COUNT(*) FROM \"{name}\""), [], |row| {
                    row.get(0)
                })?;
            Ok((name, count))
        })
        .collect()
}

fn verify_database(source: &Path, copy: &Path) -> HostResult<()> {
    let source = open_connection(source)?;
    let copy = open_connection(copy)?;
    maintenance::integrity_check(&copy).map_err(|error| refuse("verify", error.to_string()))?;
    if migrations::schema_version(&source)? != migrations::schema_version(&copy)? {
        return Err(refuse(
            "verify",
            "the copied database has a different schema version",
        ));
    }
    if table_counts(&source)? != table_counts(&copy)? {
        return Err(refuse(
            "verify",
            "the copied database has different row counts",
        ));
    }
    copy.execute_batch("BEGIN IMMEDIATE; ROLLBACK;")
        .map_err(|error| {
            refuse(
                "verify",
                format!("the copied database is not writable: {error}"),
            )
        })?;
    Ok(())
}

fn verify_files(old_root: &Path, files: &[ManifestFile]) -> HostResult<()> {
    for file in files {
        let source = file
            .path
            .split('/')
            .fold(old_root.to_path_buf(), |path, part| path.join(part));
        if fs::metadata(&source)?.len() != file.bytes || sha256_file(&source)? != file.sha256 {
            return Err(refuse(
                "verify",
                format!("{} did not copy correctly", file.path),
            ));
        }
    }
    Ok(())
}

/// Replaces bootstrap.json in one rename, so a crash leaves either the old or the new file.
fn write_bootstrap(config_dir: &Path, root: &Path) -> HostResult<()> {
    fs::create_dir_all(config_dir)?;
    let temporary = config_dir.join(format!("{BOOTSTRAP_FILE}.tmp"));
    let text = serde_json::json!({ "dataRoot": root }).to_string();
    fs::write(&temporary, text)?;
    fs::rename(&temporary, config_dir.join(BOOTSTRAP_FILE))?;
    Ok(())
}

fn copy_and_verify(
    paths: &AppPaths,
    target: &Path,
    after_copy: &dyn Fn(&AppPaths) -> HostResult<()>,
) -> HostResult<RelocationReport> {
    let new_paths = layout(
        target.to_path_buf(),
        RootSource::BootstrapFile,
        paths.logs.clone(),
    );
    ensure_directories(&new_paths)?;
    snapshot_database(&paths.database_file, &new_paths.database_file)?;
    let mut files = Vec::new();
    for name in DATA_FOLDERS {
        copy_tree(&paths.root.join(name), &target.join(name), name, &mut files)?;
    }
    after_copy(&new_paths)?;
    for file in &files {
        let copied = file
            .path
            .split('/')
            .fold(target.to_path_buf(), |path, part| path.join(part));
        if fs::metadata(&copied)?.len() != file.bytes || sha256_file(&copied)? != file.sha256 {
            return Err(refuse(
                "verify",
                format!("{} did not copy correctly", file.path),
            ));
        }
    }
    verify_files(&paths.root, &files)?;
    verify_database(&paths.database_file, &new_paths.database_file)?;
    Ok(RelocationReport {
        previous_root: paths.root.clone(),
        new_root: target.to_path_buf(),
        files_copied: files.len() + 1,
        bytes_copied: files.iter().map(|file| file.bytes).sum::<u64>()
            + fs::metadata(&new_paths.database_file)?.len(),
    })
}

fn clear_partial_copy(target: &Path) {
    if let Ok(entries) = fs::read_dir(target) {
        for entry in entries.flatten() {
            let path = entry.path();
            let _ = if path.is_dir() {
                fs::remove_dir_all(&path)
            } else {
                fs::remove_file(&path)
            };
        }
    }
}

/// `after_copy` lets tests simulate a failed or corrupted copy. Production passes a no-op.
pub fn relocate_with(
    database: &Database,
    paths: &AppPaths,
    config_dir: &Path,
    environment_override: bool,
    destination: &Path,
    after_copy: &dyn Fn(&AppPaths) -> HostResult<()>,
) -> HostResult<RelocationReport> {
    if environment_override || paths.root_source == RootSource::Environment {
        return Err(refuse(
            "environment",
            "the data folder is set by the TEKNIC_OS_DATA_ROOT variable; change it there",
        ));
    }
    let target = validate_target(paths, destination)?;
    let reason = format!(
        "TEKNIC OS must restart: company data moved to {}",
        target.display()
    );
    database.quiesce_then_close(&reason, |_| {
        let report = match copy_and_verify(paths, &target, after_copy) {
            Ok(report) => report,
            Err(error) => {
                clear_partial_copy(&target);
                return Err(error);
            }
        };
        if let Err(error) = write_bootstrap(config_dir, &target) {
            clear_partial_copy(&target);
            return Err(error);
        }
        let (resolved, _) = resolve_root(paths.root.clone(), config_dir, None)?;
        if resolved != target {
            return Err(refuse(
                "verify",
                "bootstrap.json does not point at the new folder",
            ));
        }
        log::info!(
            "Company data moved from {} to {}",
            report.previous_root.display(),
            report.new_root.display()
        );
        Ok(report)
    })
}

pub fn relocate(
    database: &Database,
    paths: &AppPaths,
    config_dir: &Path,
    environment_override: bool,
    destination: &Path,
) -> HostResult<RelocationReport> {
    relocate_with(
        database,
        paths,
        config_dir,
        environment_override,
        destination,
        &|_| Ok(()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::migrations::MIGRATIONS;
    use crate::startup::migrate_database;
    use crate::time::UtcTimestamp;

    struct Office {
        temp: tempfile::TempDir,
        paths: AppPaths,
        config: PathBuf,
        database: Database,
    }

    fn office() -> Office {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("machine");
        let paths = layout(
            temp.path().join("old-root"),
            RootSource::Default,
            temp.path().join("logs"),
        );
        ensure_directories(&paths).unwrap();
        migrate_database(&paths, MIGRATIONS, || {
            UtcTimestamp::from_unix_millis(1_700_000_000_000)
        })
        .unwrap();
        open_connection(&paths.database_file)
            .unwrap()
            .execute("INSERT INTO companies (id, legal_name) VALUES ('01TESTCOMPANY0000000000001', 'Sample Engineering')", [])
            .unwrap();
        fs::create_dir_all(paths.originals.join("2024")).unwrap();
        fs::write(
            paths.originals.join("2024").join("SYN-0001.pdf"),
            b"historical evidence",
        )
        .unwrap();
        fs::write(paths.generated.join("QTN-0001.pdf"), b"generated pdf").unwrap();
        let quotations = paths
            .customers
            .join("सॅम्पल Customer - 01TESTCUSTOMER000000000001")
            .join("Quotations");
        fs::create_dir_all(&quotations).unwrap();
        fs::write(quotations.join("QTN-0001.pdf"), b"generated pdf").unwrap();
        let database = Database::open(&paths.database_file).unwrap();
        Office {
            temp,
            paths,
            config,
            database,
        }
    }

    fn reopen_from_bootstrap(office: &Office) -> AppPaths {
        let (root, source) = resolve_root(office.paths.root.clone(), &office.config, None).unwrap();
        layout(root, source, office.paths.logs.clone())
    }

    #[test]
    fn moves_the_data_and_keeps_the_old_folder() {
        let office = office();
        let destination = office.temp.path().join("new-root");
        let report = relocate(
            &office.database,
            &office.paths,
            &office.config,
            false,
            &destination,
        )
        .unwrap();
        assert_eq!(report.new_root, fs::canonicalize(&destination).unwrap());
        assert!(report.files_copied >= 3);

        // The old connection is closed until restart, so nothing is written to the old copy.
        let closed = office
            .database
            .select("SELECT 1", &[])
            .unwrap_err()
            .to_string();
        assert!(closed.contains("must restart"), "{closed}");

        // "Restart": resolve the root again and open the database there.
        let moved = reopen_from_bootstrap(&office);
        assert_eq!(moved.root, report.new_root);
        assert_eq!(moved.root_source, RootSource::BootstrapFile);
        let reopened = Database::open(&moved.database_file).unwrap();
        let rows = reopened
            .select("SELECT legal_name FROM companies", &[])
            .unwrap();
        assert_eq!(rows[0]["legal_name"], "Sample Engineering");
        reopened
            .execute("UPDATE companies SET legal_name = 'Renamed' WHERE id = '01TESTCOMPANY0000000000001'", &[])
            .unwrap();
        assert_eq!(
            fs::read(moved.originals.join("2024").join("SYN-0001.pdf")).unwrap(),
            b"historical evidence"
        );
        assert_eq!(
            fs::read(moved.generated.join("QTN-0001.pdf")).unwrap(),
            b"generated pdf"
        );
        assert_eq!(
            fs::read(
                moved
                    .customers
                    .join("सॅम्पल Customer - 01TESTCUSTOMER000000000001")
                    .join("Quotations")
                    .join("QTN-0001.pdf")
            )
            .unwrap(),
            b"generated pdf"
        );

        // The old folder is untouched.
        assert!(office.paths.database_file.is_file());
        assert_eq!(
            fs::read(office.paths.originals.join("2024").join("SYN-0001.pdf")).unwrap(),
            b"historical evidence"
        );
        let old_name: String = open_connection(&office.paths.database_file)
            .unwrap()
            .query_row("SELECT legal_name FROM companies", [], |row| row.get(0))
            .unwrap();
        assert_eq!(old_name, "Sample Engineering");

        // A backup taken after the move reads the new folder.
        let backup = crate::backup::create_backup(
            &moved,
            &office.temp.path().join("usb"),
            "0.1.0",
            UtcTimestamp::from_unix_millis(1_700_000_900_000),
        )
        .unwrap();
        assert!(backup.path.join("manifest.json").is_file());
    }

    #[test]
    fn a_failed_copy_keeps_the_old_folder_in_use() {
        let office = office();
        let destination = office.temp.path().join("new-root");
        let error = relocate_with(
            &office.database,
            &office.paths,
            &office.config,
            false,
            &destination,
            &|_| {
                Err(HostError::Io {
                    message: "disk full".into(),
                })
            },
        )
        .unwrap_err();
        assert!(error.to_string().contains("disk full"));
        assert!(!office.config.join(BOOTSTRAP_FILE).exists());
        assert!(office
            .database
            .select("SELECT COUNT(*) AS n FROM companies", &[])
            .is_ok());
        assert_eq!(
            fs::read_dir(&destination).unwrap().count(),
            0,
            "partial copy left behind"
        );
        assert_eq!(reopen_from_bootstrap(&office).root, office.paths.root);
    }

    #[test]
    fn a_corrupted_copy_fails_verification() {
        let office = office();
        let destination = office.temp.path().join("new-root");
        let error = relocate_with(
            &office.database,
            &office.paths,
            &office.config,
            false,
            &destination,
            &|copy| {
                fs::write(copy.generated.join("QTN-0001.pdf"), b"tampered").map_err(HostError::from)
            },
        )
        .unwrap_err();
        assert!(error.to_string().contains("storage.verify"), "{error}");
        assert!(!office.config.join(BOOTSTRAP_FILE).exists());
        assert!(office
            .database
            .execute("UPDATE companies SET legal_name = 'Still here'", &[])
            .is_ok());
    }

    #[test]
    fn refuses_unsafe_destinations() {
        let office = office();
        let file = office.temp.path().join("a-file");
        fs::write(&file, b"x").unwrap();
        let busy = office.temp.path().join("busy");
        fs::create_dir_all(&busy).unwrap();
        fs::write(busy.join("other.txt"), b"x").unwrap();
        for destination in [
            PathBuf::from("relative/folder"),
            file,
            busy,
            office.paths.root.join("inside"),
            office.temp.path().to_path_buf(),
        ] {
            let error = relocate(
                &office.database,
                &office.paths,
                &office.config,
                false,
                &destination,
            )
            .unwrap_err();
            assert!(
                error.to_string().contains("storage."),
                "{}: {error}",
                destination.display()
            );
        }
        assert!(relocate(
            &office.database,
            &office.paths,
            &office.config,
            true,
            &office.temp.path().join("env")
        )
        .unwrap_err()
        .to_string()
        .contains("storage.environment"));
        assert!(office.database.select("SELECT 1", &[]).is_ok());
    }
}
