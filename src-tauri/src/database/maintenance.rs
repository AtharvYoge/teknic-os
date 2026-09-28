//! Rust-only database maintenance: integrity checks and consistent backups.

use std::fs;
use std::path::Path;
use std::time::Duration;

use rusqlite::backup::Backup;
use rusqlite::Connection;

use crate::error::{HostError, HostResult, StartupStage};

/// Runs `PRAGMA integrity_check`. Any result other than a single "ok" is a failure.
pub fn integrity_check(connection: &Connection) -> HostResult<()> {
    let mut statement = connection.prepare("PRAGMA integrity_check")?;
    let problems: Vec<String> = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<_, _>>()?;
    if problems == ["ok"] {
        Ok(())
    } else {
        Err(HostError::startup(
            StartupStage::IntegrityCheck,
            problems.join("; "),
        ))
    }
}

/// Copies the database to `destination` with SQLite's online backup API, then verifies the copy.
///
/// The copy is written to `<destination>.partial` and renamed only after it passes its own
/// integrity check, so a file with the final name is always a complete, verified backup.
/// Never overwrites an existing file.
pub fn backup_to(source: &Connection, destination: &Path) -> HostResult<()> {
    let fail = |error: HostError| error.at_stage(StartupStage::Backup);
    if destination.exists() {
        return Err(HostError::startup(
            StartupStage::Backup,
            format!("{} already exists", destination.display()),
        ));
    }
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|e| fail(e.into()))?;
    }
    let partial = destination.with_extension("db.partial");
    if partial.exists() {
        fs::remove_file(&partial).map_err(|e| fail(e.into()))?;
    }

    {
        let mut target = Connection::open(&partial).map_err(|e| fail(e.into()))?;
        Backup::new(source, &mut target)
            .and_then(|backup| backup.run_to_completion(256, Duration::ZERO, None))
            .map_err(|e| fail(e.into()))?;
        integrity_check(&target).map_err(|e| {
            HostError::startup(StartupStage::Backup, format!("backup copy is damaged: {e}"))
        })?;
    }
    fs::rename(&partial, destination).map_err(|e| fail(e.into()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::open_connection;

    #[test]
    fn a_healthy_database_passes_the_integrity_check() {
        let dir = tempfile::tempdir().unwrap();
        let connection = open_connection(&dir.path().join("a.db")).unwrap();
        connection.execute_batch("CREATE TABLE t (x)").unwrap();
        integrity_check(&connection).unwrap();
    }

    #[test]
    fn backs_up_including_uncheckpointed_wal_content() {
        let dir = tempfile::tempdir().unwrap();
        let source = open_connection(&dir.path().join("live.db")).unwrap();
        source
            .execute_batch("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1), (2), (3);")
            .unwrap();

        let destination = dir.path().join("backups").join("copy.db");
        backup_to(&source, &destination).unwrap();

        assert!(!destination.with_extension("db.partial").exists());
        let copy = Connection::open(&destination).unwrap();
        let count: i64 = copy
            .query_row("SELECT COUNT(*) FROM t", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn never_overwrites_an_existing_backup() {
        let dir = tempfile::tempdir().unwrap();
        let source = open_connection(&dir.path().join("live.db")).unwrap();
        let destination = dir.path().join("copy.db");
        fs::write(&destination, b"keep me").unwrap();

        let error = backup_to(&source, &destination).unwrap_err();
        assert!(matches!(
            error,
            HostError::Startup {
                stage: StartupStage::Backup,
                ..
            }
        ));
        assert_eq!(fs::read(&destination).unwrap(), b"keep me");
    }
}
