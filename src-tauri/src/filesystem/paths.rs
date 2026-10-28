//! Storage layout. Mirrors `appPathsSchema` in src/core/platform/startup.ts.
//!
//! Company data is shared by every Windows user of the PC, so the default root is machine-wide
//! (`%ProgramData%\TEKNIC OS`), never a per-user profile folder. See ARCHITECTURE.md → Storage.
//!
//! <root>/
//!   data/teknic.db   SQLite database
//!   documents/       working area for document files
//!   originals/       vault copies of imported files (source files are never moved or modified)
//!   generated/       PDFs produced by TEKNIC OS (the canonical copies)
//!   Customers/       per-customer copies of finalized PDFs (see `customers`)
//!   backups/         database backups (pre-migration copies in backups/pre-migration/)
//! Logs are per Windows user, in the OS log directory managed by the log plugin.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[cfg(any(target_os = "macos", test))]
use crate::error::StartupStage;
use crate::error::{HostError, HostResult};

pub const DATA_ROOT_ENV: &str = "TEKNIC_OS_DATA_ROOT";
pub const BOOTSTRAP_FILE: &str = "bootstrap.json";
#[cfg(any(windows, target_os = "macos"))]
const COMPANY_FOLDER: &str = "TEKNIC OS";
const DATABASE_FILE: &str = "teknic.db";

/// The machine-wide folder that holds `bootstrap.json` and, unless relocated, the company data.
///
/// Windows: `%ProgramData%\TEKNIC OS` (the installer grants the local Users group modify rights).
/// macOS: the app data folder (`~/Library/Application Support/com.teknic.os`); data left in the
/// old development folder `/Users/Shared/TEKNIC OS` is moved there once (see
/// [`adopt_legacy_root`]). Other platforms: the per-user fallback.
/// If both folders hold company data, startup stops with
/// [`StartupStage::DataFolderConflict`] instead of picking one (see [`data_in_both`]).
pub fn machine_root(per_user_fallback: PathBuf) -> HostResult<PathBuf> {
    #[cfg(windows)]
    {
        let _ = per_user_fallback;
        Ok(std::env::var_os("ProgramData")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"))
            .join(COMPANY_FOLDER))
    }
    #[cfg(target_os = "macos")]
    {
        let legacy = PathBuf::from("/Users/Shared").join(COMPANY_FOLDER);
        if let Some(conflict) = data_in_both(&legacy, &per_user_fallback) {
            return Err(conflict);
        }
        Ok(adopt_legacy_root(&legacy, &per_user_fallback))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(per_user_fallback)
    }
}

#[cfg(any(target_os = "macos", test))]
/// Company data in both the old and the new folder: refuse to choose, and name both folders so
/// the owner can move one aside. Nothing is moved, opened or deleted.
fn data_in_both(legacy: &Path, target: &Path) -> Option<HostError> {
    if !(holds_company_data(legacy) && holds_company_data(target)) {
        return None;
    }
    let message = format!(
        "company data found in both {} and {}; move one aside and restart",
        target.display(),
        legacy.display()
    );
    Some(
        HostError::startup(StartupStage::DataFolderConflict, message).with_paths(vec![
            target.display().to_string(),
            legacy.display().to_string(),
        ]),
    )
}

#[cfg(any(target_os = "macos", test))]
fn holds_company_data(root: &Path) -> bool {
    root.join("data").join(DATABASE_FILE).exists() || root.join(BOOTSTRAP_FILE).exists()
}

#[cfg(any(target_os = "macos", test))]
/// Moves company data from `legacy` into `target` when `legacy` holds data and `target` does
/// not, and returns the root to use. Nothing is ever deleted or overwritten: if the move cannot
/// be completed, entries already moved are put back and `legacy` stays the root.
pub fn adopt_legacy_root(legacy: &Path, target: &Path) -> PathBuf {
    if !holds_company_data(legacy) || holds_company_data(target) {
        return target.to_path_buf();
    }
    let target_is_empty = fs::read_dir(target)
        .map(|mut d| d.next().is_none())
        .unwrap_or(true);
    if target_is_empty {
        if let Some(parent) = target.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::remove_dir(target);
        if fs::rename(legacy, target).is_ok() {
            return target.to_path_buf();
        }
    }
    if move_entries(legacy, target).is_ok() {
        target.to_path_buf()
    } else {
        legacy.to_path_buf()
    }
}

#[cfg(any(target_os = "macos", test))]
fn move_entries(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    let result = (|| {
        for entry in fs::read_dir(from)? {
            let source = entry?.path();
            let Some(name) = source.file_name() else {
                continue;
            };
            let dest = to.join(name);
            if dest.exists() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::AlreadyExists,
                    "exists",
                ));
            }
            fs::rename(&source, &dest)?;
            moved.push((source, dest));
        }
        Ok(())
    })();
    if result.is_err() {
        for (source, dest) in moved.into_iter().rev() {
            let _ = fs::rename(dest, source);
        }
    }
    result
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RootSource {
    Default,
    Environment,
    BootstrapFile,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub root: PathBuf,
    pub data: PathBuf,
    pub database_file: PathBuf,
    pub documents: PathBuf,
    pub originals: PathBuf,
    pub generated: PathBuf,
    pub customers: PathBuf,
    pub backups: PathBuf,
    pub logs: PathBuf,
    pub root_source: RootSource,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BootstrapConfig {
    data_root: Option<PathBuf>,
}

fn absolute(path: PathBuf, origin: &str) -> HostResult<PathBuf> {
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(HostError::invalid_argument(format!(
            "{origin}: data root must be an absolute path, got {}",
            path.display()
        )))
    }
}

/// Chooses the data root: environment variable, then `<config_dir>/bootstrap.json`, then the default.
///
/// `config_dir` is the machine root, so every Windows user resolves the same data root.
/// A present-but-invalid bootstrap.json is an error, never a silent fallback: falling back would
/// start the app on a new, empty database and hide the real company data.
pub fn resolve_root(
    default_root: PathBuf,
    config_dir: &Path,
    env_value: Option<String>,
) -> HostResult<(PathBuf, RootSource)> {
    if let Some(value) = env_value.filter(|v| !v.trim().is_empty()) {
        return Ok((
            absolute(PathBuf::from(value.trim()), DATA_ROOT_ENV)?,
            RootSource::Environment,
        ));
    }

    let bootstrap_path = config_dir.join(BOOTSTRAP_FILE);
    if bootstrap_path.exists() {
        let text = fs::read_to_string(&bootstrap_path)?;
        let config: BootstrapConfig = serde_json::from_str(&text).map_err(|error| {
            HostError::invalid_argument(format!("{}: {error}", bootstrap_path.display()))
        })?;
        if let Some(root) = config.data_root {
            return Ok((absolute(root, BOOTSTRAP_FILE)?, RootSource::BootstrapFile));
        }
    }

    Ok((default_root, RootSource::Default))
}

pub fn layout(root: PathBuf, root_source: RootSource, logs: PathBuf) -> AppPaths {
    let data = root.join("data");
    AppPaths {
        database_file: data.join(DATABASE_FILE),
        data,
        documents: root.join("documents"),
        originals: root.join("originals"),
        generated: root.join("generated"),
        customers: root.join(super::customers::CUSTOMERS_FOLDER),
        backups: root.join("backups"),
        logs,
        root,
        root_source,
    }
}

/// Creates missing folders. Never deletes or renames anything.
pub fn ensure_directories(paths: &AppPaths) -> HostResult<()> {
    for dir in [
        &paths.data,
        &paths.documents,
        &paths.originals,
        &paths.generated,
        &paths.customers,
        &paths.backups,
        &paths.logs,
    ] {
        fs::create_dir_all(dir)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dirs() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let default_root = temp.path().join("default-root");
        let config = temp.path().join("config");
        fs::create_dir_all(&config).unwrap();
        (temp, default_root, config)
    }

    #[test]
    fn the_machine_root_is_shared_not_per_user() {
        let per_user = PathBuf::from("per-user-fallback");
        let root = machine_root(per_user.clone()).unwrap();
        #[cfg(windows)]
        {
            let program_data = std::env::var_os("ProgramData")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
            assert_eq!(root, program_data.join("TEKNIC OS"));
        }
        #[cfg(target_os = "macos")]
        assert!(root == per_user || root == Path::new("/Users/Shared/TEKNIC OS"));
        #[cfg(not(any(windows, target_os = "macos")))]
        assert_eq!(root, per_user);
        let _ = per_user;
    }

    #[test]
    fn legacy_data_moves_into_an_empty_target() {
        let t = tempfile::tempdir().unwrap();
        let legacy = t.path().join("legacy");
        let target = t.path().join("app").join("com.example.fake");
        fs::create_dir_all(legacy.join("data")).unwrap();
        fs::write(legacy.join("data").join(DATABASE_FILE), b"fake").unwrap();
        fs::create_dir_all(&target).unwrap();
        assert_eq!(adopt_legacy_root(&legacy, &target), target);
        assert_eq!(
            fs::read(target.join("data").join(DATABASE_FILE)).unwrap(),
            b"fake"
        );
        assert!(!legacy.join("data").exists());
    }

    #[test]
    fn legacy_data_moves_entry_by_entry_into_a_non_empty_target() {
        let t = tempfile::tempdir().unwrap();
        let legacy = t.path().join("legacy");
        let target = t.path().join("target");
        fs::create_dir_all(legacy.join("data")).unwrap();
        fs::write(legacy.join("data").join(DATABASE_FILE), b"fake").unwrap();
        fs::create_dir_all(legacy.join("generated")).unwrap();
        fs::create_dir_all(target.join("logs")).unwrap();
        assert_eq!(adopt_legacy_root(&legacy, &target), target);
        assert!(target.join("data").join(DATABASE_FILE).exists());
        assert!(target.join("generated").exists() && target.join("logs").exists());
    }

    #[test]
    fn a_clash_rolls_back_and_keeps_the_legacy_root() {
        let t = tempfile::tempdir().unwrap();
        let legacy = t.path().join("legacy");
        let target = t.path().join("target");
        fs::create_dir_all(legacy.join("a")).unwrap();
        fs::write(legacy.join(BOOTSTRAP_FILE), b"{}").unwrap();
        fs::create_dir_all(legacy.join("z")).unwrap();
        fs::create_dir_all(target.join("z")).unwrap();
        assert_eq!(adopt_legacy_root(&legacy, &target), legacy);
        assert!(legacy.join(BOOTSTRAP_FILE).exists() && legacy.join("a").exists());
        assert!(!target.join("a").exists() && !target.join(BOOTSTRAP_FILE).exists());
    }

    #[test]
    fn data_in_both_folders_is_refused_with_both_paths_and_nothing_moves() {
        let t = tempfile::tempdir().unwrap();
        let legacy = t.path().join("legacy");
        let target = t.path().join("target");
        assert!(data_in_both(&legacy, &target).is_none());
        fs::create_dir_all(legacy.join("data")).unwrap();
        fs::write(legacy.join("data").join(DATABASE_FILE), b"old").unwrap();
        assert!(data_in_both(&legacy, &target).is_none());
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join(BOOTSTRAP_FILE), b"{}").unwrap();
        let error = data_in_both(&legacy, &target).unwrap();
        let HostError::Startup {
            stage,
            message,
            paths,
        } = error
        else {
            panic!("expected a startup error");
        };
        assert_eq!(stage, StartupStage::DataFolderConflict);
        let expected = vec![target.display().to_string(), legacy.display().to_string()];
        assert_eq!(paths, expected);
        assert!(message.contains(&expected[0]) && message.contains(&expected[1]));
        assert_eq!(
            fs::read(legacy.join("data").join(DATABASE_FILE)).unwrap(),
            b"old"
        );
        assert!(!target.join("data").exists());
    }

    #[test]
    fn existing_target_data_is_never_replaced() {
        let t = tempfile::tempdir().unwrap();
        let legacy = t.path().join("legacy");
        let target = t.path().join("target");
        fs::create_dir_all(legacy.join("data")).unwrap();
        fs::write(legacy.join("data").join(DATABASE_FILE), b"old").unwrap();
        fs::create_dir_all(target.join("data")).unwrap();
        fs::write(target.join("data").join(DATABASE_FILE), b"new").unwrap();
        assert_eq!(adopt_legacy_root(&legacy, &target), target);
        assert_eq!(
            fs::read(target.join("data").join(DATABASE_FILE)).unwrap(),
            b"new"
        );
        assert!(legacy.join("data").join(DATABASE_FILE).exists());
        let missing = t.path().join("missing");
        assert_eq!(adopt_legacy_root(&missing, &target), target);
    }

    #[test]
    fn uses_the_default_root_when_nothing_is_configured() {
        let (_t, default_root, config) = dirs();
        assert_eq!(
            resolve_root(default_root.clone(), &config, None).unwrap(),
            (default_root, RootSource::Default)
        );
    }

    #[test]
    fn environment_variable_takes_precedence() {
        let (t, default_root, config) = dirs();
        let custom = t.path().join("from-env");
        fs::write(
            config.join(BOOTSTRAP_FILE),
            r#"{ "dataRoot": "/elsewhere" }"#,
        )
        .unwrap();
        let resolved =
            resolve_root(default_root, &config, Some(custom.display().to_string())).unwrap();
        assert_eq!(resolved, (custom, RootSource::Environment));
    }

    #[test]
    fn reads_the_bootstrap_file() {
        let (t, default_root, config) = dirs();
        let custom = t.path().join("from-file");
        let json = serde_json::json!({ "dataRoot": custom }).to_string();
        fs::write(config.join(BOOTSTRAP_FILE), json).unwrap();
        assert_eq!(
            resolve_root(default_root, &config, None).unwrap(),
            (custom, RootSource::BootstrapFile)
        );
    }

    #[test]
    fn refuses_an_invalid_bootstrap_file_instead_of_falling_back() {
        let (_t, default_root, config) = dirs();
        for content in [
            "not json",
            r#"{ "dataRoot": "relative/path" }"#,
            r#"{ "dataroot": "/typo" }"#,
        ] {
            fs::write(config.join(BOOTSTRAP_FILE), content).unwrap();
            assert!(
                resolve_root(default_root.clone(), &config, None).is_err(),
                "accepted: {content}"
            );
        }
    }

    #[test]
    fn creates_the_folder_layout_without_touching_existing_files() {
        let (t, _default_root, _config) = dirs();
        let root = t.path().join("TEKNIC OS");
        let paths = layout(root.clone(), RootSource::Default, root.join("logs"));

        fs::create_dir_all(&paths.originals).unwrap();
        let existing = paths.originals.join("SYN-0001.pdf");
        fs::write(&existing, b"original").unwrap();

        ensure_directories(&paths).unwrap();
        ensure_directories(&paths).unwrap();

        assert_eq!(paths.database_file, root.join("data").join("teknic.db"));
        for dir in [
            &paths.data,
            &paths.documents,
            &paths.originals,
            &paths.generated,
            &paths.customers,
            &paths.backups,
            &paths.logs,
        ] {
            assert!(dir.is_dir(), "{} missing", dir.display());
        }
        assert_eq!(fs::read(&existing).unwrap(), b"original");
    }
}
