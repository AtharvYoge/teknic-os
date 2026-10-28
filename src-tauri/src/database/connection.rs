use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params_from_iter, Connection};
use serde::Serialize;
use serde_json::{Map, Value as JsonValue};

use crate::auth::{self, AccessMode, SignedInUser};

use super::hardening::{apply_safe_defaults, restrict_to_data_access};
use super::values::{json_to_sql, sql_to_json};
use crate::error::{HostError, HostResult};

/// Keep identical to the pragmas in src/core/database/node-driver.ts.
const PRAGMAS: &str = "
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
";

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteResult {
    pub changes: u64,
    pub last_insert_row_id: i64,
}

/// A connection with production pragmas and safe defaults but no authorizer.
/// Used by Rust-owned maintenance (migrations, backups, integrity checks) only; never exposed over IPC.
pub fn open_connection(path: &Path) -> HostResult<Connection> {
    let connection = Connection::open(path)?;
    connection.execute_batch(PRAGMAS)?;
    apply_safe_defaults(&connection)?;
    Ok(connection)
}

/// The single SQLite connection that serves the webview.
///
/// One connection (not a pool) is deliberate: the frontend issues BEGIN/COMMIT as separate
/// calls, and they must reach the same connection. The frontend serializes access; the mutex
/// here only protects the connection object itself. The connection is restricted to data access
/// (see `hardening`), so the webview cannot change the schema, attach files or change pragmas.
struct Slot {
    connection: Option<Connection>,
    open_error: Option<String>,
    access: AccessMode,
}

pub struct Database {
    path: PathBuf,
    slot: Mutex<Slot>,
}

impl Database {
    pub fn open(path: &Path) -> HostResult<Self> {
        let connection = open_connection(path)?;
        restrict_to_data_access(&connection)?;
        Ok(Self {
            path: path.to_path_buf(),
            slot: Mutex::new(Slot {
                connection: Some(connection),
                open_error: None,
                access: AccessMode::Unrestricted,
            }),
        })
    }

    /// A database that failed to open. Every call reports the reason so the UI can explain it.
    pub fn unavailable(reason: String) -> Self {
        Self {
            path: PathBuf::new(),
            slot: Mutex::new(Slot {
                connection: None,
                open_error: Some(reason),
                access: AccessMode::Locked,
            }),
        }
    }

    /// Production startup. Business SQL waits until someone signs in.
    pub fn lock_until_sign_in(&self) -> HostResult<()> {
        self.lock()?.access = AccessMode::Locked;
        Ok(())
    }

    pub fn sign_in(&self, user: SignedInUser) -> HostResult<()> {
        self.lock()?.access = AccessMode::SignedIn(user);
        Ok(())
    }

    pub fn sign_out(&self) -> HostResult<()> {
        self.lock()?.access = AccessMode::Locked;
        Ok(())
    }

    pub fn signed_in_user(&self) -> HostResult<Option<SignedInUser>> {
        Ok(match &self.lock()?.access {
            AccessMode::SignedIn(user) if user.active => Some(user.clone()),
            _ => None,
        })
    }

    pub fn path_for_auth(&self) -> HostResult<PathBuf> {
        if self.path.as_os_str().is_empty() {
            return Err(HostError::unavailable("storage is not ready"));
        }
        Ok(self.path.clone())
    }

    pub fn access_mode(&self) -> HostResult<AccessMode> {
        Ok(self.lock()?.access.clone())
    }

    /// Any active signed-in user. An unrestricted connection (tests) is allowed through.
    pub fn require_signed_in(&self) -> HostResult<Option<SignedInUser>> {
        match &self.lock()?.access {
            AccessMode::Unrestricted => Ok(None),
            AccessMode::SignedIn(user) if user.active => Ok(Some(user.clone())),
            _ => Err(HostError::invalid_argument(
                "auth.forbidden: sign in required",
            )),
        }
    }

    /// Owner session required. An unrestricted connection (tests) is allowed through with no actor.
    pub fn require_owner(&self) -> HostResult<Option<SignedInUser>> {
        match &self.lock()?.access {
            AccessMode::Unrestricted => Ok(None),
            AccessMode::SignedIn(user) if user.role == "OWNER" && user.active => {
                Ok(Some(user.clone()))
            }
            _ => Err(HostError::invalid_argument(
                "auth.forbidden: owner session required",
            )),
        }
    }

    /// Runs a fixed host write (never webview SQL) for the signed-in owner, who is passed on for
    /// the audit trail. An unrestricted connection (tests) is allowed through with no actor.
    pub fn write_as_owner<T>(
        &self,
        operation: impl FnOnce(&Connection, Option<&SignedInUser>) -> HostResult<T>,
    ) -> HostResult<T> {
        self.with_connection_mut(|connection, access| {
            auth::refresh(connection, access)?;
            let actor = match &*access {
                AccessMode::Unrestricted => None,
                AccessMode::SignedIn(user) if user.role == "OWNER" && user.active => {
                    Some(user.clone())
                }
                _ => {
                    return Err(HostError::invalid_argument(
                        "auth.forbidden: owner session required",
                    ))
                }
            };
            operation(connection, actor.as_ref())
        })
    }

    /// Runs a fixed host query (never webview SQL) for any signed-in user. Locked: refused.
    pub fn read_signed_in<T>(
        &self,
        query: impl FnOnce(&Connection) -> HostResult<T>,
    ) -> HostResult<T> {
        self.with_connection_mut(|connection, access| {
            auth::refresh(connection, access)?;
            if matches!(access, AccessMode::Locked) {
                return Err(HostError::invalid_argument(
                    "auth.forbidden: sign in before using company data",
                ));
            }
            query(connection)
        })
    }

    fn lock(&self) -> HostResult<MutexGuard<'_, Slot>> {
        self.slot
            .lock()
            .map_err(|_| HostError::unavailable("database lock poisoned"))
    }

    fn with_connection<T>(
        &self,
        operation: impl FnOnce(&Connection) -> HostResult<T>,
    ) -> HostResult<T> {
        self.with_connection_mut(|connection, _access| operation(connection))
    }

    fn with_connection_mut<T>(
        &self,
        operation: impl FnOnce(&Connection, &mut AccessMode) -> HostResult<T>,
    ) -> HostResult<T> {
        let mut guard = self.lock()?;
        let open_error = guard.open_error.clone();
        let Slot {
            connection, access, ..
        } = &mut *guard;
        match connection.as_ref() {
            Some(connection) => operation(connection, access),
            None => Err(HostError::unavailable(
                open_error.unwrap_or_else(|| "database is not open".into()),
            )),
        }
    }

    /// Closes the webview connection, runs `swap` while the file is not open, then opens it again.
    ///
    /// `swap` must leave `self.path` as a database this process can open. If `swap` fails after
    /// changing the file, it has to put the previous file back before returning.
    pub fn replace_while_closed(
        &self,
        swap: impl FnOnce(&Path) -> HostResult<()>,
    ) -> HostResult<()> {
        let mut guard = self.lock()?;
        if let Some(connection) = guard.connection.as_ref() {
            if !connection.is_autocommit() {
                connection.execute_batch("ROLLBACK")?;
            }
        }
        guard.connection = None;
        let swapped = swap(&self.path);
        match open_connection(&self.path).and_then(|connection| {
            restrict_to_data_access(&connection)?;
            Ok(connection)
        }) {
            Ok(connection) => {
                guard.connection = Some(connection);
                guard.open_error = None;
                swapped
            }
            Err(error) => {
                let message = match &swapped {
                    Ok(()) => error.to_string(),
                    Err(swap_error) => format!("{swap_error}; then {error}"),
                };
                guard.open_error = Some(message.clone());
                Err(HostError::unavailable(message))
            }
        }
    }

    /// Holds the webview connection idle while `work` runs, so no write lands mid-copy.
    /// On success the connection is closed with `closed_reason` until the app restarts: the data
    /// now lives elsewhere. On failure the connection stays open and usable.
    pub fn quiesce_then_close<T>(
        &self,
        closed_reason: &str,
        work: impl FnOnce(&Path) -> HostResult<T>,
    ) -> HostResult<T> {
        let mut guard = self.lock()?;
        match guard.connection.as_ref() {
            Some(connection) if !connection.is_autocommit() => {
                connection.execute_batch("ROLLBACK")?;
            }
            Some(_) => {}
            None => {
                return Err(HostError::unavailable(
                    guard
                        .open_error
                        .clone()
                        .unwrap_or_else(|| "database is not open".into()),
                ))
            }
        }
        let result = work(&self.path)?;
        guard.connection = None;
        guard.open_error = Some(closed_reason.to_string());
        Ok(result)
    }

    pub fn select(&self, sql: &str, params: &[JsonValue]) -> HostResult<Vec<JsonValue>> {
        let values = params
            .iter()
            .map(json_to_sql)
            .collect::<HostResult<Vec<_>>>()?;
        self.with_connection_mut(|connection, access| {
            auth::refresh(connection, access)?;
            auth::decide(access, sql, false)?;
            let mut statement = connection.prepare(sql)?;
            let columns: Vec<String> = statement
                .column_names()
                .into_iter()
                .map(String::from)
                .collect();
            let mut rows = statement.query(params_from_iter(values))?;
            let mut out = Vec::new();
            while let Some(row) = rows.next()? {
                let mut object = Map::with_capacity(columns.len());
                for (index, name) in columns.iter().enumerate() {
                    object.insert(name.clone(), sql_to_json(row.get_ref(index)?)?);
                }
                out.push(JsonValue::Object(object));
            }
            Ok(out)
        })
    }

    pub fn execute(&self, sql: &str, params: &[JsonValue]) -> HostResult<ExecuteResult> {
        let mut params = params.to_vec();
        self.with_connection_mut(|connection, access| {
            auth::refresh(connection, access)?;
            auth::decide(access, sql, true)?;
            auth::decide_params(access, sql, &params)?;
            auth::stamp_audit(access, sql, &mut params)?;
            let values = params
                .iter()
                .map(json_to_sql)
                .collect::<HostResult<Vec<_>>>()?;
            let changes = connection.execute(sql, params_from_iter(values))?;
            Ok(ExecuteResult {
                changes: changes as u64,
                last_insert_row_id: connection.last_insert_rowid(),
            })
        })
    }

    /// Rolls back a transaction left open by a webview that crashed or reloaded mid-transaction.
    /// Returns true if a rollback was necessary.
    pub fn reset_session(&self) -> HostResult<bool> {
        self.with_connection(|connection| {
            if connection.is_autocommit() {
                return Ok(false);
            }
            connection.execute_batch("ROLLBACK")?;
            Ok(true)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SQLITE_AUTH: i32 = 23;

    fn file_database() -> (tempfile::TempDir, Database) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        open_connection(&path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE parents (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE);
                 CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id));",
            )
            .unwrap();
        (dir, Database::open(&path).unwrap())
    }

    fn assert_rejected(database: &Database, sql: &str) {
        let error = database.execute(sql, &[]).unwrap_err();
        assert!(
            matches!(error, HostError::Sqlite { .. }),
            "{sql} should be rejected by SQLite, got {error:?}"
        );
    }

    #[test]
    fn applies_production_pragmas() {
        let (dir, database) = file_database();
        assert_eq!(
            database.select("PRAGMA journal_mode", &[]).unwrap(),
            vec![json!({ "journal_mode": "wal" })]
        );
        assert_eq!(
            database.select("PRAGMA foreign_keys", &[]).unwrap(),
            vec![json!({ "foreign_keys": 1 })]
        );
        // The webview may not read the others; check them on a maintenance connection.
        let c = open_connection(&dir.path().join("test.db")).unwrap();
        let pragma = |name: &str| -> i64 {
            c.query_row(&format!("PRAGMA {name}"), [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(pragma("synchronous"), 2);
        assert_eq!(pragma("busy_timeout"), 5000);
        assert_eq!(pragma("trusted_schema"), 0);
    }

    #[test]
    fn executes_and_selects_with_parameters() {
        let (_dir, database) = file_database();
        let result = database
            .execute(
                "INSERT INTO parents VALUES (?, ?)",
                &[json!("p1"), json!("SYN-0001")],
            )
            .unwrap();
        assert_eq!(result.changes, 1);

        let rows = database
            .select(
                "SELECT id, code FROM parents WHERE code = ?",
                &[json!("SYN-0001")],
            )
            .unwrap();
        assert_eq!(rows, vec![json!({ "id": "p1", "code": "SYN-0001" })]);
    }

    #[test]
    fn select_supports_returning_clauses() {
        let (_dir, database) = file_database();
        let rows = database
            .select("INSERT INTO parents VALUES ('p1', 'A') RETURNING code", &[])
            .unwrap();
        assert_eq!(rows, vec![json!({ "code": "A" })]);
    }

    #[test]
    fn allows_transactions_and_savepoints() {
        let (_dir, database) = file_database();
        for sql in [
            "BEGIN IMMEDIATE",
            "SAVEPOINT s1",
            "INSERT INTO parents VALUES ('p1', 'A')",
            "RELEASE s1",
            "COMMIT",
        ] {
            database.execute(sql, &[]).unwrap();
        }
        let rows = database
            .select("SELECT COUNT(*) AS n FROM parents", &[])
            .unwrap();
        assert_eq!(rows, vec![json!({ "n": 1 })]);
    }

    #[test]
    fn rejects_attaching_other_database_files() {
        let (dir, database) = file_database();
        let other = dir.path().join("other.db");
        let error = database
            .execute(
                &format!("ATTACH DATABASE '{}' AS other", other.display()),
                &[],
            )
            .unwrap_err();
        assert!(
            matches!(
                error,
                HostError::Sqlite {
                    extended_code: SQLITE_AUTH,
                    ..
                }
            ),
            "{error:?}"
        );
        assert!(!other.exists());
    }

    #[test]
    fn rejects_vacuum_into_and_vacuum() {
        let (dir, database) = file_database();
        let copy = dir.path().join("copy.db");
        assert_rejected(&database, &format!("VACUUM INTO '{}'", copy.display()));
        assert!(!copy.exists(), "VACUUM INTO wrote a file");
        assert_rejected(&database, "VACUUM");
    }

    #[test]
    fn rejects_schema_changes() {
        let (_dir, database) = file_database();
        for sql in [
            "CREATE TABLE sneaky (id INTEGER)",
            "CREATE TEMP TABLE sneaky (id INTEGER)",
            "CREATE INDEX idx ON parents (code)",
            "CREATE TRIGGER t AFTER INSERT ON parents BEGIN DELETE FROM children; END",
            "CREATE VIEW v AS SELECT 1",
            "DROP TABLE children",
            "ALTER TABLE parents ADD COLUMN extra TEXT",
            "CREATE VIRTUAL TABLE f USING fts5(body)",
        ] {
            assert_rejected(&database, sql);
        }
    }

    #[test]
    fn rejects_pragma_writes_and_unlisted_pragma_reads() {
        let (_dir, database) = file_database();
        for sql in [
            "PRAGMA foreign_keys = OFF",
            "PRAGMA writable_schema = ON",
            "PRAGMA journal_mode = DELETE",
            "PRAGMA trusted_schema = ON",
        ] {
            assert_rejected(&database, sql);
        }
        assert!(database.select("PRAGMA table_info(parents)", &[]).is_err());
        assert!(database.select("PRAGMA foreign_keys", &[]).is_ok());
        // Foreign keys are still enforced after the attempt to disable them.
        assert_rejected(
            &database,
            "INSERT INTO children (parent_id) VALUES ('none')",
        );
    }

    #[test]
    fn rejects_extension_loading_and_multiple_statements() {
        let (_dir, database) = file_database();
        assert!(database
            .select("SELECT load_extension('/tmp/evil')", &[])
            .is_err());
        assert!(database
            .execute(
                "INSERT INTO parents VALUES ('p1', 'A'); DROP TABLE children",
                &[]
            )
            .is_err());
        assert!(database.select("SELECT 1; SELECT 2", &[]).is_err());
    }

    #[test]
    fn safe_defaults_block_writable_schema_even_without_the_authorizer() {
        let dir = tempfile::tempdir().unwrap();
        let connection = open_connection(&dir.path().join("admin.db")).unwrap();
        connection
            .execute_batch("CREATE TABLE t (id INTEGER)")
            .unwrap();
        connection
            .execute_batch("PRAGMA writable_schema = ON")
            .unwrap();
        let result = connection.execute("UPDATE sqlite_schema SET sql = 'x' WHERE name = 't'", []);
        assert!(result.is_err(), "defensive mode allowed a schema write");
    }

    #[test]
    fn reports_extended_constraint_codes() {
        let (_dir, database) = file_database();
        database
            .execute("INSERT INTO parents VALUES ('p1', 'A')", &[])
            .unwrap();

        let unique = database
            .execute("INSERT INTO parents VALUES ('p2', 'A')", &[])
            .unwrap_err();
        assert!(
            matches!(
                unique,
                HostError::Sqlite {
                    extended_code: 2067,
                    ..
                }
            ),
            "{unique:?}"
        );

        let foreign_key = database
            .execute("INSERT INTO children (parent_id) VALUES ('none')", &[])
            .unwrap_err();
        assert!(
            matches!(
                foreign_key,
                HostError::Sqlite {
                    extended_code: 787,
                    ..
                }
            ),
            "{foreign_key:?}"
        );
    }

    #[test]
    fn reset_session_rolls_back_an_abandoned_transaction() {
        let (_dir, database) = file_database();
        assert!(!database.reset_session().unwrap());

        database.execute("BEGIN IMMEDIATE", &[]).unwrap();
        database
            .execute("INSERT INTO parents VALUES ('p1', 'A')", &[])
            .unwrap();
        assert!(database.reset_session().unwrap());

        let rows = database
            .select("SELECT COUNT(*) AS n FROM parents", &[])
            .unwrap();
        assert_eq!(rows, vec![json!({ "n": 0 })]);
    }

    #[test]
    fn unavailable_database_explains_why() {
        let database = Database::unavailable("disk not found".into());
        assert_eq!(
            database.select("SELECT 1", &[]).unwrap_err(),
            HostError::unavailable("disk not found")
        );
    }

    #[test]
    fn serializes_errors_in_the_shape_the_frontend_expects() {
        let error = HostError::Sqlite {
            extended_code: 2067,
            message: "UNIQUE constraint failed".into(),
        };
        assert_eq!(
            serde_json::to_value(error).unwrap(),
            json!({ "kind": "sqlite", "extendedCode": 2067, "message": "UNIQUE constraint failed" })
        );
        assert_eq!(
            serde_json::to_value(HostError::invalid_argument("x")).unwrap(),
            json!({ "kind": "invalidArgument", "message": "x" })
        );
        assert_eq!(
            serde_json::to_value(HostError::startup(
                crate::error::StartupStage::SchemaNewer,
                "v9"
            ))
            .unwrap(),
            json!({ "kind": "startup", "stage": "schemaNewer", "message": "v9" })
        );
    }
}
