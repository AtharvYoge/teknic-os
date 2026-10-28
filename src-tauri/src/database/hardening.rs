//! SQLite protections.
//!
//! Every connection gets `apply_safe_defaults`. The connection that serves the webview additionally
//! gets `restrict_to_data_access`: the webview may read and write rows and control transactions,
//! nothing else. Schema changes, backups and maintenance happen only in Rust on a separate connection.

use rusqlite::config::DbConfig;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::Connection;

use crate::error::HostResult;

/// Pragmas the webview may *read* (never set).
const READABLE_PRAGMAS: &[&str] = &["foreign_keys", "journal_mode"];

/// SQL functions that touch the filesystem or the tokenizer registry. Most are not compiled in;
/// they are listed so that enabling them by accident still cannot expose them to the webview.
const DENIED_FUNCTIONS: &[&str] = &[
    "load_extension",
    "fts3_tokenizer",
    "readfile",
    "writefile",
    "edit",
];

pub fn apply_safe_defaults(connection: &Connection) -> HostResult<()> {
    // Blocks writable_schema, shadow-table writes and other ways to corrupt the file with SQL.
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    // Views/triggers in the schema cannot call functions with side effects.
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    // Extension loading stays at SQLite's default (off); rusqlite's load_extension feature is not enabled.
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FTS3_TOKENIZER, false)?;
    // "double quoted" means an identifier, never a string literal.
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_DQS_DML, false)?;
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_DQS_DDL, false)?;
    Ok(())
}

pub fn restrict_to_data_access(connection: &Connection) -> HostResult<()> {
    // No ATTACH, which also rules out VACUUM INTO (it attaches its target internally).
    connection.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)?;
    connection.authorizer(Some(authorize_data_access))?;
    Ok(())
}

/// Credential columns. Only Rust-owned maintenance connections read or write them.
const SECRET_COLUMNS: &[&str] = &["password_hash", "recovery_hash", "session_hash"];

fn is_sync_table(table_name: &str) -> bool {
    table_name.len() > 5 && table_name[..5].eq_ignore_ascii_case("sync_")
}

fn authorize_data_access(context: AuthContext<'_>) -> Authorization {
    let allowed = match context.action {
        AuthAction::Read {
            table_name,
            column_name,
        }
        | AuthAction::Update {
            table_name,
            column_name,
        } if table_name.eq_ignore_ascii_case("users") => !SECRET_COLUMNS
            .iter()
            .any(|secret| secret.eq_ignore_ascii_case(column_name)),
        AuthAction::Insert { table_name } if table_name.eq_ignore_ascii_case("users") => false,
        // The sync bookkeeping is written only by its own triggers and by the Rust sync engine.
        AuthAction::Insert { table_name }
        | AuthAction::Update { table_name, .. }
        | AuthAction::Delete { table_name }
            if is_sync_table(table_name) =>
        {
            context.accessor.is_some()
        }
        AuthAction::Select
        | AuthAction::Read { .. }
        | AuthAction::Insert { .. }
        | AuthAction::Update { .. }
        | AuthAction::Delete { .. }
        | AuthAction::Transaction { .. }
        | AuthAction::Savepoint { .. }
        | AuthAction::Recursive => true,
        AuthAction::Function { function_name } => !DENIED_FUNCTIONS
            .iter()
            .any(|denied| denied.eq_ignore_ascii_case(function_name)),
        AuthAction::Pragma {
            pragma_name,
            pragma_value: None,
        } => READABLE_PRAGMAS
            .iter()
            .any(|readable| readable.eq_ignore_ascii_case(pragma_name)),
        // DDL, ATTACH/DETACH, pragma writes, ANALYZE, REINDEX, virtual tables, unknown actions.
        _ => false,
    };
    if allowed {
        Authorization::Allow
    } else {
        log::warn!(
            "Denied SQL operation from the webview: {:?}",
            context.action
        );
        Authorization::Deny
    }
}

#[cfg(test)]
mod tests {
    use crate::database::migrations::{apply, pending, MIGRATIONS};
    use crate::database::open_connection;

    #[test]
    fn the_webview_cannot_write_sync_bookkeeping_but_its_edits_are_still_logged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teknic.db");
        let mut connection = open_connection(&path).unwrap();
        for migration in pending(&connection, MIGRATIONS).unwrap() {
            apply(&mut connection, migration, "2030-04-01T00:00:00.000Z").unwrap();
        }
        super::restrict_to_data_access(&connection).unwrap();
        connection
            .execute(
                "INSERT INTO customers (id, name, name_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5CC0', 'Sample Buyer', 'sample buyer')",
                [],
            )
            .unwrap();
        let logged: i64 = connection
            .query_row(
                "SELECT count(*) FROM sync_rows WHERE tbl = 'customers'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(logged, 1);
        for sql in [
            "DELETE FROM sync_rows",
            "UPDATE sync_state SET value = 'x' WHERE key = 'device_id'",
            "INSERT INTO sync_peers (device_id, name, public_key, paired_at)
             VALUES ('a', 'b', 'c', 'd')",
            "INSERT INTO sync_apply_guard (id) VALUES (1)",
        ] {
            assert!(connection.execute(sql, []).is_err(), "{sql}");
        }
    }
}
