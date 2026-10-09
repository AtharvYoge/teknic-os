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

use crate::error::{HostError, HostResult};

pub const DATA_ROOT_ENV: &str = "TEKNIC_OS_DATA_ROOT";
pub const BOOTSTRAP_FILE: &str = "bootstrap.json";
const COMPANY_FOLDER: &str = "TEKNIC OS";
const DATABASE_FILE: &str = "teknic.db";

/// The machine-wide folder that holds `bootstrap.json` and, unless relocated, the company data.
///
/// Windows: `%ProgramData%\TEKNIC OS` (the installer grants the local Users group modify rights).
/// macOS (development): `/Users/Shared/TEKNIC OS`. Other platforms: the per-user fallback.
pub fn machine_root(per_user_fallback: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let _ = per_user_fallback;
        std::env::var_os("ProgramData")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"))
            .join(COMPANY_FOLDER)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = per_user_fallback;
        PathBuf::from("/Users/Shared").join(COMPANY_FOLDER)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        per_user_fallback
    }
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
        let root = machine_root(per_user.clone());
        #[cfg(windows)]
        {
            let program_data = std::env::var_os("ProgramData")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
            assert_eq!(root, program_data.join("TEKNIC OS"));
        }
        #[cfg(target_os = "macos")]
        assert_eq!(root, PathBuf::from("/Users/Shared/TEKNIC OS"));
        #[cfg(not(any(windows, target_os = "macos")))]
        assert_eq!(root, per_user);
        let _ = per_user;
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
