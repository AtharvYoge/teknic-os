use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params_from_iter, Connection};
use serde::Serialize;
use serde_json::{Map, Value as JsonValue};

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

/// The application's single SQLite connection.
///
/// One connection (not a pool) is deliberate: the frontend issues BEGIN/COMMIT as separate
/// calls, and they must reach the same connection. The frontend serializes access; the mutex
/// here only protects the connection object itself.
pub struct Database {
    connection: Mutex<Option<Connection>>,
    open_error: Option<String>,
}

pub fn open_connection(path: &Path) -> HostResult<Connection> {
    let connection = Connection::open(path)?;
    connection.execute_batch(PRAGMAS)?;
    Ok(connection)
}

impl Database {
    pub fn open(path: &Path) -> Self {
        match open_connection(path) {
            Ok(connection) => Self::from_connection(connection),
            Err(error) => Self::unavailable(format!("could not open {}: {error}", path.display())),
        }
    }

    pub fn from_connection(connection: Connection) -> Self {
        Self {
            connection: Mutex::new(Some(connection)),
            open_error: None,
        }
    }

    /// A database that failed to open. Every call reports the reason so the UI can explain it.
    pub fn unavailable(reason: String) -> Self {
        Self {
            connection: Mutex::new(None),
            open_error: Some(reason),
        }
    }

    fn with_connection<T>(
        &self,
        operation: impl FnOnce(&Connection) -> HostResult<T>,
    ) -> HostResult<T> {
        let guard: MutexGuard<'_, Option<Connection>> = self
            .connection
            .lock()
            .map_err(|_| HostError::unavailable("database lock poisoned"))?;
        match guard.as_ref() {
            Some(connection) => operation(connection),
            None => Err(HostError::unavailable(
                self.open_error
                    .clone()
                    .unwrap_or_else(|| "database is not open".into()),
            )),
        }
    }

    pub fn select(&self, sql: &str, params: &[JsonValue]) -> HostResult<Vec<JsonValue>> {
        let values = params
            .iter()
            .map(json_to_sql)
            .collect::<HostResult<Vec<_>>>()?;
        self.with_connection(|connection| {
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
        let values = params
            .iter()
            .map(json_to_sql)
            .collect::<HostResult<Vec<_>>>()?;
        self.with_connection(|connection| {
            let changes = connection.execute(sql, params_from_iter(values))?;
            Ok(ExecuteResult {
                changes: changes as u64,
                last_insert_row_id: connection.last_insert_rowid(),
            })
        })
    }

    pub fn execute_script(&self, sql: &str) -> HostResult<()> {
        self.with_connection(|connection| Ok(connection.execute_batch(sql)?))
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

    fn file_database() -> (tempfile::TempDir, Database) {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("test.db"));
        database
            .execute_script(
                "CREATE TABLE parents (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE);
                 CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id));",
            )
            .unwrap();
        (dir, database)
    }

    #[test]
    fn applies_production_pragmas() {
        let (_dir, database) = file_database();
        let row = |sql: &str| database.select(sql, &[]).unwrap().remove(0);
        assert_eq!(row("PRAGMA journal_mode"), json!({ "journal_mode": "wal" }));
        assert_eq!(row("PRAGMA foreign_keys"), json!({ "foreign_keys": 1 }));
        assert_eq!(row("PRAGMA synchronous"), json!({ "synchronous": 2 }));
        assert_eq!(row("PRAGMA busy_timeout"), json!({ "timeout": 5000 }));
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
    }
}
