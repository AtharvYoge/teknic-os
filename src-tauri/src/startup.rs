//! Startup: storage → integrity check + backup (only when migrating an existing database) →
//! migrations → the restricted webview connection. Runs in `setup`, before the window is created,
//! so the UI never sees a database that is not at the current schema.

use std::path::PathBuf;

use serde::Serialize;

use crate::database::migrations::{self, Migration};
use crate::database::{maintenance, open_connection, Database};
use crate::error::{HostError, HostResult, StartupStage};
use crate::filesystem::AppPaths;
use crate::time::UtcTimestamp;

/// What the UI learns about startup. Mirrors `startupStatusSchema` in src/core/platform/startup.ts.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StartupReport {
    pub paths: AppPaths,
    pub schema_version: u32,
    pub applied_migrations: Vec<u32>,
    pub pre_migration_backup: Option<PathBuf>,
}

pub struct MigrationOutcome {
    pub schema_version: u32,
    pub applied: Vec<u32>,
    pub backup: Option<PathBuf>,
}

/// Brings the database file at `paths.database_file` to the latest schema.
///
/// When an existing database has pending migrations, it is integrity-checked and copied to
/// `backups/pre-migration/` first; if either step fails, nothing is migrated.
pub fn migrate_database(
    paths: &AppPaths,
    migrations: &[Migration],
    now: impl Fn() -> UtcTimestamp,
) -> HostResult<MigrationOutcome> {
    migrate_at(paths, migrations, now).map_err(|error| with_database_file(error, paths))
}

/// Names the database file in a startup failure, in the log line and on the error screen.
fn with_database_file(error: HostError, paths: &AppPaths) -> HostError {
    let file = paths.database_file.display().to_string();
    match error {
        HostError::Startup { stage, message, .. } => HostError::Startup {
            stage,
            message: format!("{message} (database: {file})"),
            paths: vec![file],
        },
        other => other,
    }
}

fn migrate_at(
    paths: &AppPaths,
    migrations: &[Migration],
    now: impl Fn() -> UtcTimestamp,
) -> HostResult<MigrationOutcome> {
    migrations::validate(migrations)?;
    let mut connection =
        open_connection(&paths.database_file).map_err(|e| e.at_stage(StartupStage::Database))?;
    let current =
        migrations::schema_version(&connection).map_err(|e| e.at_stage(StartupStage::Database))?;
    let pending = migrations::pending(&connection, migrations)
        .map_err(|e| e.at_stage(StartupStage::Database))?;

    let mut backup = None;
    if let (true, Some(last)) = (current > 0, pending.last()) {
        maintenance::integrity_check(&connection)?;
        let file = format!(
            "teknic-v{current}-to-v{}-{}.db",
            last.version,
            now().compact()
        );
        let destination = paths.backups.join("pre-migration").join(file);
        maintenance::backup_to(&connection, &destination)?;
        log::info!("Pre-migration backup written to {}", destination.display());
        backup = Some(destination);
    }

    let mut applied = Vec::with_capacity(pending.len());
    for migration in pending {
        migrations::apply(&mut connection, migration, &now().iso())?;
        log::info!(
            "Applied migration {} ({})",
            migration.version,
            migration.name
        );
        applied.push(migration.version);
    }

    Ok(MigrationOutcome {
        schema_version: migrations::schema_version(&connection)?,
        applied,
        backup,
    })
}

/// Runs the whole startup sequence. On failure the database stays unavailable and the UI shows why.
pub fn start(storage: HostResult<AppPaths>) -> (HostResult<StartupReport>, Database) {
    let result = storage
        .map_err(|e| e.at_stage(StartupStage::Storage))
        .and_then(|paths| {
            let outcome = migrate_database(&paths, migrations::MIGRATIONS, UtcTimestamp::now)?;
            let database = Database::open(&paths.database_file)
                .map_err(|e| e.at_stage(StartupStage::Database))?;
            database.lock_until_sign_in()?;
            Ok((
                StartupReport {
                    paths,
                    schema_version: outcome.schema_version,
                    applied_migrations: outcome.applied,
                    pre_migration_backup: outcome.backup,
                },
                database,
            ))
        });
    match result {
        Ok((report, database)) => (Ok(report), database),
        Err(error) => {
            log::error!("Startup failed: {error}");
            let reason = error.to_string();
            (Err(error), Database::unavailable(reason))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::filesystem::{ensure_directories, layout};
    use std::fs;

    const V1: Migration = Migration {
        version: 1,
        name: "a",
        file: "0001_a.sql",
        sql: "CREATE TABLE a (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
    };
    const V2: Migration = Migration {
        version: 2,
        name: "b",
        file: "0002_b.sql",
        sql: "ALTER TABLE a ADD COLUMN note TEXT;",
    };

    fn paths() -> (tempfile::TempDir, AppPaths) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("TEKNIC OS");
        let paths = layout(
            root.clone(),
            crate::filesystem::RootSource::Default,
            root.join("logs"),
        );
        ensure_directories(&paths).unwrap();
        (dir, paths)
    }

    fn at(n: u64) -> impl Fn() -> UtcTimestamp {
        move || UtcTimestamp::from_unix_millis(1_900_000_000_000 + n)
    }

    fn pre_migration_files(paths: &AppPaths) -> Vec<String> {
        let dir = paths.backups.join("pre-migration");
        if !dir.exists() {
            return vec![];
        }
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_fresh_database_is_migrated_without_a_backup() {
        let (_dir, paths) = paths();
        let outcome = migrate_database(&paths, &[V1], at(0)).unwrap();
        assert_eq!(outcome.schema_version, 1);
        assert_eq!(outcome.applied, vec![1]);
        assert!(outcome.backup.is_none());
        assert!(pre_migration_files(&paths).is_empty());
    }

    #[test]
    fn an_existing_database_is_backed_up_before_migrating() {
        let (_dir, paths) = paths();
        migrate_database(&paths, &[V1], at(0)).unwrap();
        open_connection(&paths.database_file)
            .unwrap()
            .execute("INSERT INTO a (label) VALUES ('kept')", [])
            .unwrap();

        let outcome = migrate_database(&paths, &[V1, V2], at(0)).unwrap();
        assert_eq!(outcome.applied, vec![2]);
        let backup = outcome.backup.expect("backup expected");
        assert_eq!(
            pre_migration_files(&paths),
            vec!["teknic-v1-to-v2-20300317T174640Z.db".to_string()]
        );

        // The backup is the pre-migration schema with the data.
        let copy = rusqlite::Connection::open(backup).unwrap();
        let label: String = copy
            .query_row("SELECT label FROM a", [], |r| r.get(0))
            .unwrap();
        assert_eq!(label, "kept");
        let version: u32 = copy
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(version, 1);
    }

    #[test]
    fn nothing_is_backed_up_when_there_is_nothing_to_migrate() {
        let (_dir, paths) = paths();
        migrate_database(&paths, &[V1], at(0)).unwrap();
        let outcome = migrate_database(&paths, &[V1], at(1)).unwrap();
        assert!(outcome.applied.is_empty() && outcome.backup.is_none());
    }

    #[test]
    fn a_failed_backup_prevents_migration() {
        let (_dir, paths) = paths();
        migrate_database(&paths, &[V1], at(0)).unwrap();
        // Occupy the backup destination so the backup must fail.
        let target = paths
            .backups
            .join("pre-migration")
            .join("teknic-v1-to-v2-20300317T174640Z.db");
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, b"occupied").unwrap();

        let error = migrate_database(&paths, &[V1, V2], at(0)).err().unwrap();
        assert!(matches!(
            error,
            HostError::Startup {
                stage: StartupStage::Backup,
                ..
            }
        ));
        let connection = open_connection(&paths.database_file).unwrap();
        assert_eq!(migrations::schema_version(&connection).unwrap(), 1);
    }

    #[test]
    fn startup_reports_the_schema_and_opens_a_restricted_connection() {
        let (_dir, paths) = paths();
        let (report, database) = start(Ok(paths));
        let report = report.unwrap();
        assert_eq!(report.schema_version, migrations::MIGRATIONS.len() as u32);
        assert!(database.select("SELECT key FROM app_settings", &[]).is_ok());
        assert!(database.execute("DROP TABLE app_settings", &[]).is_err());
    }

    #[test]
    fn an_edited_applied_migration_names_the_database_file() {
        let (_dir, paths) = paths();
        migrate_database(&paths, &[V1], at(0)).unwrap();
        let edited = Migration {
            sql: "CREATE TABLE a (id INTEGER PRIMARY KEY);",
            ..V1
        };
        let file = paths.database_file.display().to_string();
        let HostError::Startup {
            stage,
            message,
            paths: shown,
        } = migrate_database(&paths, &[edited], at(1)).err().unwrap()
        else {
            panic!("expected a startup error");
        };
        assert_eq!(stage, StartupStage::MigrationChecksum);
        assert_eq!(shown, vec![file.clone()]);
        assert!(message.ends_with(&format!("(database: {file})")));
    }

    #[test]
    fn startup_failure_leaves_the_database_unavailable() {
        let (report, database) = start(Err(HostError::invalid_argument("bad bootstrap.json")));
        assert!(matches!(
            report,
            Err(HostError::Startup {
                stage: StartupStage::Storage,
                ..
            })
        ));
        assert!(matches!(
            database.select("SELECT 1", &[]),
            Err(HostError::Unavailable { .. })
        ));
    }
}
