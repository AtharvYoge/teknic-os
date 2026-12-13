//! Schema migrations, owned by the Rust host and applied at startup before the window opens.
//!
//! Migrations are plain SQL files in `src-tauri/migrations/NNNN_name.sql`, compiled into the
//! binary. They are append-only: an applied migration is never edited (its checksum is verified
//! on every start); changes ship as a new migration.

use rusqlite::{params, Connection, TransactionBehavior};

use crate::error::{HostError, HostResult, StartupStage};

pub struct Migration {
    pub version: u32,
    pub name: &'static str,
    pub file: &'static str,
    pub sql: &'static str,
}

macro_rules! migration {
    ($version:literal, $name:literal, $file:literal) => {
        Migration {
            version: $version,
            name: $name,
            file: $file,
            sql: include_str!(concat!("../../migrations/", $file)),
        }
    };
}

/// Every migration, in order. A test fails if a file in `migrations/` is missing from this list.
pub static MIGRATIONS: &[Migration] = &[
    migration!(1, "app_settings", "0001_app_settings.sql"),
    migration!(2, "company_profile", "0002_company_profile.sql"),
    migration!(3, "customers", "0003_customers.sql"),
    migration!(4, "products", "0004_products.sql"),
    migration!(5, "documents", "0005_documents.sql"),
    migration!(6, "historical_evidence", "0006_historical_evidence.sql"),
    migration!(7, "historical_review", "0007_historical_review.sql"),
    migration!(8, "users", "0008_users.sql"),
    migration!(
        9,
        "identity_and_presentation",
        "0009_identity_and_presentation.sql"
    ),
    migration!(10, "contacts_and_trash", "0010_contacts_and_trash.sql"),
    migration!(11, "document_identity", "0011_document_identity.sql"),
    migration!(12, "document_appearance", "0012_document_appearance.sql"),
    migration!(13, "terms_qr", "0013_terms_qr.sql"),
    migration!(14, "terms_url", "0014_terms_url.sql"),
    migration!(15, "renumber_on_restore", "0015_renumber_on_restore.sql"),
    migration!(
        16,
        "trash_releases_number",
        "0016_trash_releases_number.sql"
    ),
    migration!(17, "logo_layout", "0017_logo_layout.sql"),
    migration!(18, "info_gap", "0018_info_gap.sql"),
    migration!(19, "spiral_layout", "0019_spiral_layout.sql"),
    migration!(20, "trash_purged", "0020_trash_purged.sql"),
    migration!(21, "document_designer", "0021_document_designer.sql"),
    migration!(
        22,
        "customer_address_optional",
        "0022_customer_address_optional.sql"
    ),
    migration!(23, "document_revisions", "0023_document_revisions.sql"),
    migration!(
        24,
        "manual_document_numbers",
        "0024_manual_document_numbers.sql"
    ),
    migration!(25, "revision_customer", "0025_revision_customer.sql"),
    migration!(26, "sync", "0026_sync.sql"),
    migration!(27, "foreign_customers", "0027_foreign_customers.sql"),
    migration!(28, "inventory", "0028_inventory.sql"),
];

const CREATE_MIGRATIONS_TABLE: &str = "
    CREATE TABLE IF NOT EXISTS schema_migrations (
        version    INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        checksum   TEXT NOT NULL,
        applied_at TEXT NOT NULL
    );
";

fn invalid(message: String) -> HostError {
    HostError::startup(StartupStage::MigrationInvalid, message)
}

/// 64-bit FNV-1a over the normalized SQL. Detects accidental edits; not a security control.
/// Line endings and trailing whitespace are normalized so a CRLF checkout on Windows matches.
pub fn checksum(sql: &str) -> String {
    let normalized = sql
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n");
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in normalized.trim().bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Rejects a list that is not 1..n, has names that do not match their files, or empty SQL.
pub fn validate(migrations: &[Migration]) -> HostResult<()> {
    for (index, migration) in migrations.iter().enumerate() {
        let expected = index as u32 + 1;
        if migration.version != expected {
            return Err(invalid(format!(
                "expected version {expected} at position {index}, found {}",
                migration.version
            )));
        }
        let valid_name = !migration.name.is_empty()
            && migration
                .name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
        if !valid_name
            || migration.file != format!("{:04}_{}.sql", migration.version, migration.name)
        {
            return Err(invalid(format!(
                "migration {} has an invalid name or file name ({}, {})",
                migration.version, migration.name, migration.file
            )));
        }
        if migration.sql.trim().is_empty() {
            return Err(invalid(format!(
                "migration {} has no SQL",
                migration.version
            )));
        }
    }
    Ok(())
}

pub fn schema_version(connection: &Connection) -> HostResult<u32> {
    let has_table: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    if !has_table {
        return Ok(0);
    }
    Ok(connection.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?)
}

/// Verifies what has been applied and returns the migrations still to apply.
///
/// Refuses: a database written by a newer build, an applied migration whose SQL changed, a gap in
/// the applied versions, and a non-empty database that was never managed by TEKNIC OS.
pub fn pending<'m>(
    connection: &Connection,
    migrations: &'m [Migration],
) -> HostResult<Vec<&'m Migration>> {
    if schema_version(connection)? == 0 {
        let foreign_tables: i64 = connection.query_row(
            "SELECT COUNT(*) FROM sqlite_schema
             WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'",
            [],
            |row| row.get(0),
        )?;
        if foreign_tables > 0 {
            return Err(invalid(
                "the database file contains tables but no migration history; it is not a TEKNIC OS database".into(),
            ));
        }
    }
    connection.execute_batch(CREATE_MIGRATIONS_TABLE)?;

    let mut statement = connection
        .prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version")?;
    let applied: Vec<(u32, String, String)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<Result<_, _>>()?;

    for (index, (version, name, stored)) in applied.iter().enumerate() {
        let known = version
            .checked_sub(1)
            .and_then(|i| migrations.get(i as usize));
        let Some(known) = known else {
            return Err(HostError::startup(
                StartupStage::SchemaNewer,
                format!(
                    "database has migration {version} ({name}); this build knows {}",
                    migrations.len()
                ),
            ));
        };
        if *version as usize != index + 1 {
            return Err(invalid(format!(
                "applied migrations are not contiguous: found {version} at position {index}"
            )));
        }
        if *stored != checksum(known.sql) {
            return Err(HostError::startup(
                StartupStage::MigrationChecksum,
                format!("migration {version} ({name}) was modified after it was applied"),
            ));
        }
    }
    Ok(migrations.iter().skip(applied.len()).collect())
}

/// Applies one migration atomically together with its schema_migrations record.
///
/// Follows SQLite's procedure for schema changes: foreign keys are switched off for the duration
/// (so tables can be rebuilt), and `foreign_key_check` must be clean before the commit.
pub fn apply(
    connection: &mut Connection,
    migration: &Migration,
    applied_at: &str,
) -> HostResult<()> {
    let failed = |error: HostError| {
        HostError::startup(
            StartupStage::MigrationFailed,
            format!(
                "migration {} ({}) failed: {error}",
                migration.version, migration.name
            ),
        )
    };

    connection
        .execute_batch("PRAGMA foreign_keys = OFF")
        .map_err(|e| failed(e.into()))?;
    let result = (|| -> HostResult<()> {
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(migration.sql)?;
        let violations: i64 =
            tx.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })?;
        if violations > 0 {
            return Err(HostError::invalid_argument(format!(
                "{violations} foreign key violation(s)"
            )));
        }
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?1, ?2, ?3, ?4)",
            params![migration.version, migration.name, checksum(migration.sql), applied_at],
        )?;
        tx.commit()?;
        Ok(())
    })();
    let restored = connection.execute_batch("PRAGMA foreign_keys = ON");
    result.map_err(failed)?;
    restored.map_err(|e| failed(e.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::open_connection;
    use std::collections::BTreeSet;
    use std::path::Path;

    fn connection() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let connection = open_connection(&dir.path().join("m.db")).unwrap();
        (dir, connection)
    }

    fn migrate(connection: &mut Connection, migrations: &[Migration]) -> HostResult<Vec<u32>> {
        validate(migrations)?;
        let pending = pending(connection, migrations)?;
        let mut applied = Vec::new();
        for migration in pending {
            apply(connection, migration, "2030-04-01T00:00:00.000Z")?;
            applied.push(migration.version);
        }
        Ok(applied)
    }

    fn stage(result: HostResult<impl std::fmt::Debug>) -> StartupStage {
        match result.unwrap_err() {
            HostError::Startup { stage, .. } => stage,
            other => panic!("expected a startup error, got {other:?}"),
        }
    }

    const A: Migration = Migration {
        version: 1,
        name: "a",
        file: "0001_a.sql",
        sql: "CREATE TABLE a (id INTEGER PRIMARY KEY);",
    };
    const B: Migration = Migration {
        version: 2,
        name: "b",
        file: "0002_b.sql",
        sql: "CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES a(id));",
    };

    #[test]
    fn every_migration_file_is_registered_in_order() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
        let on_disk: BTreeSet<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.ends_with(".sql"))
            .collect();
        let registered: BTreeSet<String> = MIGRATIONS.iter().map(|m| m.file.to_string()).collect();
        assert_eq!(on_disk, registered);
        validate(MIGRATIONS).unwrap();
    }

    #[test]
    fn applies_the_real_migrations_to_an_empty_database_with_the_bundled_sqlite() {
        let (_dir, mut connection) = connection();
        let applied = migrate(&mut connection, MIGRATIONS).unwrap();
        assert_eq!(applied.len(), MIGRATIONS.len());
        assert_eq!(
            schema_version(&connection).unwrap(),
            MIGRATIONS.len() as u32
        );
        // Idempotent on the next start.
        assert!(migrate(&mut connection, MIGRATIONS).unwrap().is_empty());
        crate::database::maintenance::integrity_check(&connection).unwrap();
    }

    #[test]
    fn a_customer_address_needs_only_the_state_from_schema_22() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, MIGRATIONS).unwrap();
        connection
            .execute_batch(
                "INSERT INTO customers (id, name, name_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC0', 'Sample Customer', 'sample customer');
                 INSERT INTO customer_addresses (id, customer_id, kind, state, state_code)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC1', '01ARZ3NDEKTSV4RRFFQ69G5FC0',
                         'BILLING', 'Maharashtra', '27');",
            )
            .unwrap();
        let bad = [
            "pincode = '12'",
            "city = '  '",
            "line1 = ''",
            "state_code = '7'",
        ];
        for change in bad {
            let sql = format!("UPDATE customer_addresses SET {change}");
            assert!(connection.execute(&sql, []).is_err(), "{change}");
        }
    }

    #[test]
    fn state_codes_are_optional_and_foreign_customers_fit_from_schema_27() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, MIGRATIONS).unwrap();
        connection
            .execute_batch(
                "INSERT INTO customers (id, name, name_normalized, foreign_tax_label,
                   foreign_tax_number, export_destination, export_currency_note)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC0', 'Sample Buyer', 'sample buyer', 'TRN',
                         '000000000000000', 'Sample Port', 'Sample currency note');
                 INSERT INTO customer_addresses (id, customer_id, kind, state, country, pincode)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC1', '01ARZ3NDEKTSV4RRFFQ69G5FC0',
                         'BILLING', 'Sample Emirate', 'United Arab Emirates', '00000');",
            )
            .unwrap();
        let bad = ["state_code = '7'", "country = 'India'", "pincode = ''"];
        for change in bad {
            let sql = format!("UPDATE customer_addresses SET {change}");
            assert!(connection.execute(&sql, []).is_err(), "{change}");
        }
        let too_long = "UPDATE customers SET foreign_tax_label = '000000000000000000000'";
        assert!(connection.execute(too_long, []).is_err());
        // The rebuilt tables keep their LAN sync triggers.
        let triggers: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'trigger'
                 AND tbl_name IN ('customer_addresses', 'company_addresses')
                 AND name LIKE 'sync_%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(triggers, 6);
        let logged: i64 = connection
            .query_row(
                "SELECT count(*) FROM sync_rows WHERE tbl = 'customer_addresses'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(logged, 1);
    }

    const REVISION_SEAL: &str = "issuer_snapshot = '{}', customer_snapshot = '{}', \
        customer_name = 'Sample Customer', company_state_code = '27', \
        place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 0, \
        discount_paise = 0, taxable_paise = 0, cgst_paise = 0, sgst_paise = 0, igst_paise = 0, \
        total_tax_paise = 0, grand_total_paise = 0, total_advance_paise = 0, \
        balance_due_paise = 0, finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1";

    #[test]
    fn a_finalized_document_moves_only_to_a_newer_final_version_with_an_audit_row() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, MIGRATIONS).unwrap();
        let run = |sql: &str| connection.execute_batch(sql);
        run("INSERT INTO customers (id, name, name_normalized)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE0', 'Sample Customer', 'sample customer');
             INSERT INTO documents (id, document_type, customer_id)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', 'TAX_INVOICE', '01ARZ3NDEKTSV4RRFFQ69G5FE0');
             INSERT INTO document_versions (id, document_id, version_no, document_date)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE2', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 1, '2030-04-01');
             UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE2';")
        .unwrap();
        run(&format!("UPDATE document_versions SET {REVISION_SEAL}")).unwrap();
        run(
            "UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31',
             sequence_number = 1, display_number = 'INV/2030-31/001'",
        )
        .unwrap();
        run(
            "INSERT INTO document_versions (id, document_id, version_no, document_date)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE3', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 2, '2030-04-02')",
        )
        .unwrap();
        let next = "UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE3'";
        // A draft revision cannot become current.
        assert!(run(next).is_err());
        run(&format!(
            "UPDATE document_versions SET {REVISION_SEAL}
             WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE3'"
        ))
        .unwrap();
        // Without the audit row it is still refused.
        assert!(run(next).is_err());
        run("INSERT INTO audit_logs
               (id, action, entity_type, entity_id, old_value, new_value, summary)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE4', 'document.revised', 'document',
                     '01ARZ3NDEKTSV4RRFFQ69G5FE1', '{\"versionId\":\"01ARZ3NDEKTSV4RRFFQ69G5FE2\"}',
                     '{\"versionId\":\"01ARZ3NDEKTSV4RRFFQ69G5FE3\",
                       \"customerId\":\"01ARZ3NDEKTSV4RRFFQ69G5FE0\"}', 'Revised')")
        .unwrap();
        // The number cannot change alongside it.
        assert!(run(&format!("{next}, display_number = 'INV/2030-31/009'")).is_err());
        run(next).unwrap();
        // Going back to the old version is refused, and the old version stays sealed.
        assert!(
            run("UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'").is_err()
        );
        let old =
            "UPDATE document_versions SET notes = 'x' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'";
        assert!(run(old).is_err());
        assert!(run("DELETE FROM document_versions").is_err());

        // A filed tax invoice gets no new version.
        run("INSERT INTO document_gst_filings (document_id, filed_at)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', '2030-05-11')")
        .unwrap();
        assert!(run(
            "INSERT INTO document_versions (id, document_id, version_no, document_date)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE5', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 3, '2030-04-03')"
        )
        .is_err());
        assert!(run("DELETE FROM document_gst_filings").is_err());
    }

    #[test]
    fn bundled_sqlite_supports_the_features_the_schema_relies_on() {
        let (_dir, connection) = connection();
        let version: String = connection
            .query_row("SELECT sqlite_version()", [], |r| r.get(0))
            .unwrap();
        let parts: Vec<u32> = version.split('.').map(|p| p.parse().unwrap()).collect();
        assert!(
            parts[0] == 3 && parts[1] >= 45,
            "SQLite {version} is too old"
        );
        connection
            .execute_batch(
                "CREATE TABLE s (v TEXT NOT NULL CHECK (json_valid(v)), n INTEGER NOT NULL) STRICT;
                 INSERT INTO s VALUES ('{\"a\":1}', 1);",
            )
            .unwrap();
        let strict = connection.execute("INSERT INTO s VALUES ('{}', 'abc')", []);
        assert!(
            matches!(&strict, Err(rusqlite::Error::SqliteFailure(e, _)) if e.extended_code == 3091),
            "STRICT did not reject text in an INTEGER column: {strict:?}"
        );
    }

    #[test]
    fn applies_only_pending_migrations() {
        let (_dir, mut connection) = connection();
        assert_eq!(migrate(&mut connection, &[A]).unwrap(), vec![1]);
        assert_eq!(migrate(&mut connection, &[A, B]).unwrap(), vec![2]);
        assert_eq!(schema_version(&connection).unwrap(), 2);
    }

    #[test]
    fn rolls_back_a_failing_migration_completely() {
        let (_dir, mut connection) = connection();
        let broken = Migration {
            version: 1,
            name: "broken",
            file: "0001_broken.sql",
            sql: "CREATE TABLE ok (id INTEGER); CREATE TABLE ok (id INTEGER);",
        };
        assert_eq!(
            stage(migrate(&mut connection, &[broken])),
            StartupStage::MigrationFailed
        );
        assert_eq!(schema_version(&connection).unwrap(), 0);
        let tables: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_schema WHERE name = 'ok'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0);
        let fk: i64 = connection
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1, "foreign keys must be re-enabled after a failure");
    }

    #[test]
    fn refuses_a_migration_that_leaves_foreign_key_violations() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, &[A, B]).unwrap();
        let orphan = Migration {
            version: 3,
            name: "orphan",
            file: "0003_orphan.sql",
            sql: "INSERT INTO b (id, a_id) VALUES (1, 999);",
        };
        assert_eq!(
            stage(migrate(&mut connection, &[A, B, orphan])),
            StartupStage::MigrationFailed
        );
        let rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM b", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn refuses_a_database_from_a_newer_build() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, &[A, B]).unwrap();
        assert_eq!(
            stage(migrate(&mut connection, &[A])),
            StartupStage::SchemaNewer
        );
    }

    #[test]
    fn refuses_an_applied_migration_that_was_edited() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, &[A]).unwrap();
        let edited = Migration {
            sql: "CREATE TABLE a (id INTEGER PRIMARY KEY, extra TEXT);",
            ..A
        };
        assert_eq!(
            stage(migrate(&mut connection, &[edited])),
            StartupStage::MigrationChecksum
        );
    }

    #[test]
    fn refuses_a_foreign_database() {
        let (_dir, mut connection) = connection();
        connection
            .execute_batch("CREATE TABLE unrelated (x)")
            .unwrap();
        assert_eq!(
            stage(migrate(&mut connection, &[A])),
            StartupStage::MigrationInvalid
        );
    }

    #[test]
    fn rejects_invalid_migration_lists() {
        let gap = Migration {
            version: 3,
            file: "0003_b.sql",
            ..B
        };
        assert_eq!(stage(validate(&[A, gap])), StartupStage::MigrationInvalid);
        let wrong_file = Migration {
            file: "0001_other.sql",
            ..A
        };
        assert_eq!(
            stage(validate(&[wrong_file])),
            StartupStage::MigrationInvalid
        );
        let empty = Migration { sql: "  ", ..A };
        assert_eq!(stage(validate(&[empty])), StartupStage::MigrationInvalid);
    }

    #[test]
    fn checksum_ignores_line_endings_and_trailing_whitespace_only() {
        let base = "CREATE TABLE a (\n  id INTEGER\n);";
        assert_eq!(
            checksum(base),
            checksum("CREATE TABLE a (  \r\n  id INTEGER\r\n);\r\n")
        );
        assert_ne!(checksum(base), checksum("CREATE TABLE a (\n  id TEXT\n);"));
        assert_eq!(checksum(""), "cbf29ce484222325");
    }

    #[test]
    fn the_webview_can_save_a_company_but_cannot_change_the_audit_log() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teknic.db");
        {
            let mut connection = open_connection(&path).unwrap();
            migrate(&mut connection, MIGRATIONS).unwrap();
        }
        let database = crate::database::Database::open(&path).unwrap();
        let company = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
        database
            .execute(
                "INSERT INTO companies (id, legal_name) VALUES (?1, 'Sample Industries')",
                &[serde_json::json!(company)],
            )
            .unwrap();
        database
            .execute(
                "UPDATE companies SET legal_name = 'Sample Industries Pvt' WHERE id = ?1",
                &[serde_json::json!(company)],
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO company_addresses (
                    id, company_id, kind, line1, city, state, state_code, pincode, sort_order
                 ) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FAX', ?1, 'REGISTERED', 'Plot 1', 'Pune', 'Maharashtra', '27', '411000', 0)",
                &[serde_json::json!(company)],
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO audit_logs (id, action, entity_type, entity_id, summary)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FAW', 'company.created', 'company', ?1, 'Created company profile')",
                &[serde_json::json!(company)],
            )
            .unwrap();

        assert!(database
            .execute("UPDATE audit_logs SET summary = 'changed'", &[])
            .is_err());
        assert!(database.execute("DELETE FROM audit_logs", &[]).is_err());
        let rows = database
            .select("SELECT summary FROM audit_logs", &[])
            .unwrap();
        assert_eq!(
            rows,
            vec![serde_json::json!({ "summary": "Created company profile" })]
        );
    }

    #[test]
    fn the_webview_can_save_a_customer_and_the_schema_rejects_a_bad_row() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teknic.db");
        {
            let mut connection = open_connection(&path).unwrap();
            migrate(&mut connection, MIGRATIONS).unwrap();
        }
        let database = crate::database::Database::open(&path).unwrap();
        let customer = "01ARZ3NDEKTSV4RRFFQ69G5FB0";
        database
            .execute(
                "INSERT INTO customers (id, name, name_normalized) VALUES (?1, 'Sample Customer', 'sample customer')",
                &[serde_json::json!(customer)],
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO customer_addresses (
                    id, customer_id, kind, line1, city, state, state_code, pincode
                 ) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FB1', ?1, 'BILLING', 'Plot 1', 'Pune', 'Maharashtra', '27', '411000')",
                &[serde_json::json!(customer)],
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO customer_aliases (id, customer_id, alias, alias_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FB2', ?1, 'ABC', 'abc')",
                &[serde_json::json!(customer)],
            )
            .unwrap();

        assert!(database
            .execute(
                "INSERT INTO customer_addresses (
                    id, customer_id, kind, line1, city, state, state_code, pincode
                 ) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FB3', '01ARZ3NDEKTSV4RRFFQ69G5FB9', 'BILLING', 'Plot 1', 'Pune', 'Maharashtra', '27', '411000')",
                &[],
            )
            .is_err());
        assert!(database
            .execute(
                "UPDATE customers SET is_active = 2 WHERE id = ?1",
                &[serde_json::json!(customer)]
            )
            .is_err());
        assert!(database
            .execute(
                "INSERT INTO customer_aliases (id, customer_id, alias, alias_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FB4', ?1, 'abc', 'abc')",
                &[serde_json::json!(customer)],
            )
            .is_err());
    }

    fn migrated_file() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teknic.db");
        let mut connection = open_connection(&path).unwrap();
        migrate(&mut connection, MIGRATIONS).unwrap();
        (dir, path)
    }

    /// The same statements the webview's document repository uses to hand out a number.
    fn allocate(database: &crate::database::Database, fiscal_year: &str) -> i64 {
        let key = [
            serde_json::json!("TAX_INVOICE"),
            serde_json::json!(fiscal_year),
        ];
        database.execute("BEGIN IMMEDIATE", &[]).unwrap();
        database
            .execute(
                "INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES (?, ?, 1)
                 ON CONFLICT (document_type, fiscal_year) DO NOTHING",
                &key,
            )
            .unwrap();
        let rows = database
            .select(
                "SELECT next_sequence FROM document_sequences WHERE document_type = ? AND fiscal_year = ?",
                &key,
            )
            .unwrap();
        let next = rows[0]["next_sequence"].as_i64().unwrap();
        let changed = database
            .execute(
                "UPDATE document_sequences SET next_sequence = next_sequence + 1
                 WHERE document_type = ? AND fiscal_year = ? AND next_sequence = ?",
                &[key[0].clone(), key[1].clone(), serde_json::json!(next)],
            )
            .unwrap();
        assert_eq!(changed.changes, 1);
        database.execute("COMMIT", &[]).unwrap();
        next
    }

    #[test]
    fn two_connections_never_receive_the_same_document_number() {
        let (_dir, path) = migrated_file();
        let workers: Vec<_> = (0..2)
            .map(|_| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let database = crate::database::Database::open(&path).unwrap();
                    (0..25)
                        .map(|_| allocate(&database, "2030-31"))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        let mut numbers: Vec<i64> = workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap())
            .collect();
        numbers.sort_unstable();
        assert_eq!(numbers, (1..=50).collect::<Vec<_>>());
    }

    #[test]
    fn the_webview_cannot_change_a_finalized_document() {
        let (_dir, path) = migrated_file();
        let database = crate::database::Database::open(&path).unwrap();
        let run = |sql: &str| database.execute(sql, &[]);
        run("INSERT INTO customers (id, name, name_normalized) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE0', 'Sample Customer', 'sample customer')").unwrap();
        run("INSERT INTO documents (id, document_type, customer_id) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', 'QUOTATION', '01ARZ3NDEKTSV4RRFFQ69G5FE0')").unwrap();
        run("INSERT INTO document_versions (id, document_id, version_no, document_date) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE2', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 1, '2030-04-01')").unwrap();
        run("UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE2' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").unwrap();
        run("INSERT INTO document_lines (id, version_id, line_no, product_name, unit_price_paise, quantity_milli, discount_kind, gst_rate_bp,
               gross_paise, line_discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE3', '01ARZ3NDEKTSV4RRFFQ69G5FE2', 1, 'NC Cutter', 85000000, 1000, 'NONE', 1800,
               85000000, 0, 85000000, 0, 0, 15300000, 15300000, 100300000)").unwrap();

        // Totals that do not add up are refused.
        assert!(run("UPDATE document_versions SET subtotal_paise = 1, discount_paise = 0, taxable_paise = 2, cgst_paise = 0,
                       sgst_paise = 0, igst_paise = 0, total_tax_paise = 0, grand_total_paise = 2, total_advance_paise = 0,
                       balance_due_paise = 2 WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'").is_err());
        // A version cannot be sealed without its snapshots.
        assert!(run(
            "UPDATE document_versions SET is_final = 1 WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'"
        )
        .is_err());

        run("UPDATE document_versions SET issuer_snapshot = '{}', customer_snapshot = '{}', customer_name = 'Sample Customer',
               company_state_code = '27', place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 85000000,
               discount_paise = 0, taxable_paise = 85000000, cgst_paise = 0, sgst_paise = 0, igst_paise = 15300000,
               total_tax_paise = 15300000, grand_total_paise = 100300000, total_advance_paise = 0, balance_due_paise = 100300000,
               finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1 WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'").unwrap();
        run("UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31', sequence_number = 1, display_number = 'QTN/2030-31/001'
             WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").unwrap();

        assert!(run("UPDATE document_versions SET notes = 'changed' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'").is_err());
        assert!(run("UPDATE document_lines SET unit_price_paise = 1").is_err());
        assert!(run("DELETE FROM document_lines").is_err());
        assert!(run("INSERT INTO document_advances (id, version_id, sort_order, received_on, amount_paise)
                     VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE4', '01ARZ3NDEKTSV4RRFFQ69G5FE2', 1, '2030-04-01', 100)").is_err());
        assert!(run("UPDATE documents SET display_number = 'QTN/2030-31/999' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").is_err());
        assert!(run("DELETE FROM documents WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").is_err());

        run("UPDATE documents SET status = 'CANCELLED', cancelled_at = '2030-04-02T00:00:00.000Z', cancellation_reason = 'Synthetic'
             WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").unwrap();
        assert!(run("UPDATE documents SET status = 'FINALIZED', cancelled_at = NULL, cancellation_reason = NULL
                     WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").is_err());
        assert!(run("DELETE FROM documents WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").is_err());

        assert_eq!(allocate(&database, "2030-31"), 1);
        // The only TAX_INVOICE row has no document at or above 1, so it may go back to 1 (schema 16 rule).
        run("UPDATE document_sequences SET next_sequence = 1").unwrap();
    }

    fn migrated_database() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teknic.db");
        {
            let mut connection = open_connection(&path).unwrap();
            migrate(&mut connection, MIGRATIONS).unwrap();
        }
        (dir, path)
    }

    #[test]
    fn the_webview_cannot_change_or_delete_a_finalized_document() {
        let (_dir, path) = migrated_database();
        let database = crate::database::Database::open(&path).unwrap();
        let run = |sql: &str| database.execute(sql, &[]);
        run("INSERT INTO customers (id, name, name_normalized) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE0', 'Sample Customer', 'sample customer')").unwrap();
        run("INSERT INTO documents (id, document_type, customer_id) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', 'QUOTATION', '01ARZ3NDEKTSV4RRFFQ69G5FE0')").unwrap();
        run("INSERT INTO document_versions (id, document_id, version_no, document_date) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE2', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 1, '2030-04-01')").unwrap();
        run("UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE2' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").unwrap();
        run("INSERT INTO document_lines (
               id, version_id, line_no, product_name, unit_price_paise, quantity_milli, discount_kind, gst_rate_bp,
               gross_paise, line_discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise
             ) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE3', '01ARZ3NDEKTSV4RRFFQ69G5FE2', 1, 'NC Cutter', 85000000, 1000, 'NONE', 1800,
               85000000, 0, 85000000, 0, 0, 15300000, 15300000, 100300000)").unwrap();
        // Totals that do not add up are refused.
        assert!(run("UPDATE document_versions SET subtotal_paise = 1, discount_paise = 0, taxable_paise = 2, cgst_paise = 0,
               sgst_paise = 0, igst_paise = 0, total_tax_paise = 0, grand_total_paise = 2, total_advance_paise = 0,
               balance_due_paise = 2 WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'").is_err());
        run("UPDATE document_versions SET
               issuer_snapshot = '{}', customer_snapshot = '{}', customer_name = 'Sample Customer', company_state_code = '27',
               place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 85000000, discount_paise = 0,
               taxable_paise = 85000000, cgst_paise = 0, sgst_paise = 0, igst_paise = 15300000, total_tax_paise = 15300000,
               grand_total_paise = 100300000, total_advance_paise = 0, balance_due_paise = 100300000,
               finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1
             WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'").unwrap();
        run("UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31', sequence_number = 1, display_number = 'QTN/2030-31/001'
             WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'").unwrap();

        assert!(run("UPDATE document_versions SET notes = 'changed' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2'").is_err());
        assert!(run("UPDATE document_lines SET unit_price_paise = 1").is_err());
        assert!(run("DELETE FROM document_lines").is_err());
        assert!(run("INSERT INTO document_advances (id, version_id, sort_order, received_on, amount_paise)
                     VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE4', '01ARZ3NDEKTSV4RRFFQ69G5FE2', 1, '2030-04-01', 1)").is_err());
        assert!(run("UPDATE documents SET display_number = 'QTN/2030-31/002'").is_err());
        assert!(run("DELETE FROM documents").is_err());
        run("UPDATE documents SET status = 'CANCELLED', cancelled_at = '2030-04-02T00:00:00.000Z', cancellation_reason = 'Synthetic'").unwrap();
        assert!(run("UPDATE documents SET status = 'FINALIZED', cancelled_at = NULL, cancellation_reason = NULL").is_err());
        assert!(run("DELETE FROM documents").is_err());
    }

    #[test]
    fn two_connections_never_allocate_the_same_document_number() {
        let (_dir, path) = migrated_database();
        let allocate = |database: &crate::database::Database| -> i64 {
            database.execute("BEGIN IMMEDIATE", &[]).unwrap();
            database
                .execute(
                    "INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES ('TAX_INVOICE', '2030-31', 1)
                     ON CONFLICT (document_type, fiscal_year) DO NOTHING",
                    &[],
                )
                .unwrap();
            let rows = database
                .select(
                    "SELECT next_sequence FROM document_sequences WHERE document_type = 'TAX_INVOICE' AND fiscal_year = '2030-31'",
                    &[],
                )
                .unwrap();
            let next = rows[0]["next_sequence"].as_i64().unwrap();
            database
                .execute(
                    "UPDATE document_sequences SET next_sequence = next_sequence + 1
                     WHERE document_type = 'TAX_INVOICE' AND fiscal_year = '2030-31'",
                    &[],
                )
                .unwrap();
            database.execute("COMMIT", &[]).unwrap();
            next
        };
        let workers: Vec<_> = (0..2)
            .map(|_| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let database = crate::database::Database::open(&path).unwrap();
                    (0..25).map(|_| allocate(&database)).collect::<Vec<_>>()
                })
            })
            .collect();
        let mut numbers: Vec<i64> = workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap())
            .collect();
        numbers.sort_unstable();
        assert_eq!(numbers, (1..=50).collect::<Vec<i64>>());
    }

    #[test]
    fn the_webview_can_save_a_product_and_the_schema_rejects_a_bad_row() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("teknic.db");
        {
            let mut connection = open_connection(&path).unwrap();
            migrate(&mut connection, MIGRATIONS).unwrap();
        }
        let database = crate::database::Database::open(&path).unwrap();
        let product = "01ARZ3NDEKTSV4RRFFQ69G5FC0";
        database
            .execute(
                "INSERT INTO products (
                    id, canonical_name, name_normalized, hsn_sac, default_gst_rate_bp, unit, current_price_paise
                 ) VALUES (?1, 'NC Cutter', 'nc cutter', '0000', 1800, 'NOS', 85000000)",
                &[serde_json::json!(product)],
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO product_aliases (id, product_id, alias, alias_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC1', ?1, 'NC Cutting Machine', 'nc cutting machine')",
                &[serde_json::json!(product)],
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO product_prices (id, product_id, price_paise, effective_at)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC2', ?1, 85000000, '2030-01-01T00:00:00.000Z')",
                &[serde_json::json!(product)],
            )
            .unwrap();

        assert!(database
            .execute(
                "INSERT INTO product_prices (id, product_id, price_paise, effective_at)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC3', '01ARZ3NDEKTSV4RRFFQ69G5FC9', 1, '2030-01-01T00:00:00.000Z')",
                &[],
            )
            .is_err());
        assert!(database
            .execute(
                "UPDATE products SET is_active = 2 WHERE id = ?1",
                &[serde_json::json!(product)],
            )
            .is_err());
        assert!(database
            .execute(
                "UPDATE products SET unit = 'BOX' WHERE id = ?1",
                &[serde_json::json!(product)],
            )
            .is_err());
        assert!(database
            .execute(
                "UPDATE products SET default_gst_rate_bp = 1700 WHERE id = ?1",
                &[serde_json::json!(product)],
            )
            .is_err());
        assert!(database
            .execute(
                "UPDATE products SET current_price_paise = -1 WHERE id = ?1",
                &[serde_json::json!(product)],
            )
            .is_err());
        assert!(database
            .execute(
                "INSERT INTO products (id, canonical_name, name_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC4', 'nc Cutter', 'nc cutter')",
                &[],
            )
            .is_err());
        assert!(database
            .execute(
                "INSERT INTO product_aliases (id, product_id, alias, alias_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC5', ?1, 'nc cutting machine', 'nc cutting machine')",
                &[serde_json::json!(product)],
            )
            .is_err());
        database
            .execute(
                "INSERT INTO products (id, canonical_name, name_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC6', 'Sample Machine', 'sample machine')",
                &[],
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO product_aliases (id, product_id, alias, alias_normalized)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FC7', '01ARZ3NDEKTSV4RRFFQ69G5FC6', 'NC Cutting Machine', 'nc cutting machine')",
                &[],
            )
            .unwrap();
    }

    #[test]
    fn terms_qr_migration_keeps_a_populated_version_12_database_intact() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, &MIGRATIONS[..12]).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 12);
        connection.execute_batch(
            "INSERT INTO customers (id, name, name_normalized) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE0', 'Sample Customer', 'sample customer');
             INSERT INTO documents (id, document_type, customer_id) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', 'QUOTATION', '01ARZ3NDEKTSV4RRFFQ69G5FE0');
             INSERT INTO document_versions (id, document_id, version_no, document_date, terms) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE2', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 1, '2030-04-01', '1. Old synthetic term.');
             UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE2' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1';
             INSERT INTO document_lines (id, version_id, line_no, product_name, unit_price_paise, quantity_milli, discount_kind, gst_rate_bp,
               gross_paise, line_discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE3', '01ARZ3NDEKTSV4RRFFQ69G5FE2', 1, 'NC Cutter', 85000000, 1000, 'NONE', 1800,
               85000000, 0, 85000000, 0, 0, 15300000, 15300000, 100300000);
             UPDATE document_versions SET issuer_snapshot = '{}', customer_snapshot = '{}', customer_name = 'Sample Customer',
               company_state_code = '27', place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 85000000,
               discount_paise = 0, taxable_paise = 85000000, cgst_paise = 0, sgst_paise = 0, igst_paise = 15300000,
               total_tax_paise = 15300000, grand_total_paise = 100300000, total_advance_paise = 0, balance_due_paise = 100300000,
               finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1 WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE2';",
        ).unwrap();

        assert_eq!(
            migrate(&mut connection, MIGRATIONS).unwrap(),
            vec![13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]
        );
        assert_eq!(schema_version(&connection).unwrap(), 28);
        let (terms, presentation, qr, total): (String, Option<String>, Option<String>, i64) = connection
            .query_row(
                "SELECT terms, terms_presentation, terms_qr, grand_total_paise FROM document_versions",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        // The old finalized version keeps its terms and totals and gains no QR: it still prints the terms page.
        assert_eq!(terms, "1. Old synthetic term.");
        assert_eq!((presentation, qr, total), (None, None, 100300000));
        let default: String = connection
            .query_row(
                "SELECT dflt_value FROM pragma_table_info('companies') WHERE name = 'terms_presentation'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(default, "'PAGE'");
        // A QR can never be attached to a version finalized before the migration.
        assert!(connection
            .execute("UPDATE document_versions SET terms_qr = 'x'", [])
            .is_err());
        assert!(migrate(&mut connection, MIGRATIONS).unwrap().is_empty());
    }

    const FINAL_DOC: &str = "01ARZ3NDEKTSV4RRFFQ69G5FE1";

    /// A finalized quotation numbered 1 in 2030-31, and a second one numbered 2.
    fn two_finalized(database: &crate::database::Database) {
        let run = |sql: &str| database.execute(sql, &[]).unwrap();
        run("INSERT INTO customers (id, name, name_normalized) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE0', 'Sample Customer', 'sample customer')");
        for (n, doc, version, line) in [
            (
                1,
                "01ARZ3NDEKTSV4RRFFQ69G5FE1",
                "01ARZ3NDEKTSV4RRFFQ69G5FE2",
                "01ARZ3NDEKTSV4RRFFQ69G5FE3",
            ),
            (
                2,
                "01ARZ3NDEKTSV4RRFFQ69G5FF1",
                "01ARZ3NDEKTSV4RRFFQ69G5FF2",
                "01ARZ3NDEKTSV4RRFFQ69G5FF3",
            ),
        ] {
            run(&format!("INSERT INTO documents (id, document_type, customer_id) VALUES ('{doc}', 'QUOTATION', '01ARZ3NDEKTSV4RRFFQ69G5FE0')"));
            run(&format!("INSERT INTO document_versions (id, document_id, version_no, document_date) VALUES ('{version}', '{doc}', 1, '2030-04-01')"));
            run(&format!(
                "UPDATE documents SET current_version_id = '{version}' WHERE id = '{doc}'"
            ));
            run(&format!("INSERT INTO document_lines (id, version_id, line_no, product_name, unit_price_paise, quantity_milli, discount_kind, gst_rate_bp,
                   gross_paise, line_discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise)
                 VALUES ('{line}', '{version}', 1, 'NC Cutter', 85000000, 1000, 'NONE', 1800,
                   85000000, 0, 85000000, 0, 0, 15300000, 15300000, 100300000)"));
            run(&format!("UPDATE document_versions SET issuer_snapshot = '{{}}', customer_snapshot = '{{}}', customer_name = 'Sample Customer',
                   company_state_code = '27', place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 85000000,
                   discount_paise = 0, taxable_paise = 85000000, cgst_paise = 0, sgst_paise = 0, igst_paise = 15300000,
                   total_tax_paise = 15300000, grand_total_paise = 100300000, total_advance_paise = 0, balance_due_paise = 100300000,
                   finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1 WHERE id = '{version}'"));
            run(&format!("UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31', sequence_number = {n},
                   display_number = 'QTN/2030-31/00{n}' WHERE id = '{doc}'"));
        }
    }

    #[test]
    fn the_renumber_migration_keeps_a_populated_version_14_database_intact() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, &MIGRATIONS[..14]).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 14);
        connection.execute_batch(
            "INSERT INTO customers (id, name, name_normalized) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE0', 'Sample Customer', 'sample customer');
             INSERT INTO documents (id, document_type, customer_id) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', 'QUOTATION', '01ARZ3NDEKTSV4RRFFQ69G5FE0');",
        ).unwrap();
        assert_eq!(
            migrate(&mut connection, MIGRATIONS).unwrap(),
            vec![15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]
        );
        assert_eq!(schema_version(&connection).unwrap(), 28);
        let count: i64 = connection
            .query_row("SELECT count(*) FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
        let triggers: i64 = connection
            .query_row("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND name = 'documents_issued_no_update'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(triggers, 1);
        assert!(migrate(&mut connection, MIGRATIONS).unwrap().is_empty());
    }

    const SECOND_DOC: &str = "01ARZ3NDEKTSV4RRFFQ69G5FF1";

    fn audit(
        database: &crate::database::Database,
        id: &str,
        action: &str,
        entity: &str,
        old: &str,
        new: &str,
    ) {
        database
            .execute(
                &format!(
                    "INSERT INTO audit_logs (id, action, entity_type, entity_id, old_value, new_value, summary)
                     VALUES ('{id}', '{action}', 'document', '{entity}', {old}, {new}, 'Synthetic')"
                ),
                &[],
            )
            .unwrap();
    }

    const NOT_FINAL: &str = "a finalized or cancelled document cannot be changed";

    #[test]
    fn a_number_is_released_only_by_trash_and_assigned_only_by_a_restore_each_with_its_audit_row() {
        let (_dir, path) = migrated_database();
        let database = crate::database::Database::open(&path).unwrap();
        two_finalized(&database);
        let run = |sql: &str| database.execute(sql, &[]);
        let release = format!("UPDATE documents SET sequence_number = 900000001, display_number = 'XXX~{FINAL_DOC}' WHERE id = '{FINAL_DOC}'");

        // Not in Trash: refused. In Trash without the audit row: refused. Audit row for another number: refused.
        assert!(run(&release).is_err());
        run(&format!("INSERT INTO document_trash (document_id, trashed_at) VALUES ('{FINAL_DOC}', '2030-04-02T00:00:00.000Z')")).unwrap();
        assert!(run(&release).is_err());
        audit(
            &database,
            "01ARZ3NDEKTSV4RRFFQ69G5AA1",
            "document.number_released",
            FINAL_DOC,
            "'{\"displayNumber\":\"QTN/2030-31/009\",\"sequence\":9}'",
            "NULL",
        );
        let wrong = run(&release).unwrap_err();
        assert!(format!("{wrong:?}").contains(NOT_FINAL));
        audit(
            &database,
            "01ARZ3NDEKTSV4RRFFQ69G5AA2",
            "document.number_released",
            FINAL_DOC,
            "'{\"displayNumber\":\"QTN/2030-31/001\",\"sequence\":1}'",
            "NULL",
        );
        // Release must also leave everything else alone.
        assert!(run(&format!("UPDATE documents SET sequence_number = 900000001, display_number = 'XXX~{FINAL_DOC}', customer_id = NULL WHERE id = '{FINAL_DOC}'")).is_err());
        // A placeholder that is not this document's own, or a real-looking number, is refused.
        assert!(run(&format!("UPDATE documents SET sequence_number = 900000001, display_number = 'XXX~other' WHERE id = '{FINAL_DOC}'")).is_err());
        run(&release).unwrap();
        // A live document cannot be released, and the released one cannot be released twice.
        assert!(run("UPDATE documents SET sequence_number = 900000002, display_number = 'XXX~01ARZ3NDEKTSV4RRFFQ69G5FF1' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FF1'").is_err());
        assert!(run(&format!(
            "UPDATE documents SET sequence_number = 900000009 WHERE id = '{FINAL_DOC}'"
        ))
        .is_err());

        // Number 1 is free: another document may now take it, and the version of the released one is frozen.
        assert!(run("UPDATE document_versions SET notes = 'x'").is_err());
        assert!(run(&format!("DELETE FROM documents WHERE id = '{FINAL_DOC}'")).is_err());

        // Assign: needs the document in Trash, the placeholder, and a matching audit row.
        let assign = format!("UPDATE documents SET sequence_number = 5, display_number = 'QTN/2030-31/005' WHERE id = '{FINAL_DOC}'");
        assert!(run(&assign).is_err());
        audit(
            &database,
            "01ARZ3NDEKTSV4RRFFQ69G5AA3",
            "document.number_assigned",
            FINAL_DOC,
            "NULL",
            "'{\"displayNumber\":\"QTN/2030-31/006\",\"sequence\":6}'",
        );
        assert!(run(&assign).is_err());
        audit(
            &database,
            "01ARZ3NDEKTSV4RRFFQ69G5AA4",
            "document.number_assigned",
            FINAL_DOC,
            "NULL",
            "'{\"displayNumber\":\"QTN/2030-31/005\",\"sequence\":5}'",
        );
        // Another live document's number stays protected by the unique index.
        assert!(run(&format!("UPDATE documents SET sequence_number = 2, display_number = 'QTN/2030-31/002' WHERE id = '{FINAL_DOC}'")).is_err());
        run(&assign).unwrap();
        run(&format!(
            "DELETE FROM document_trash WHERE document_id = '{FINAL_DOC}'"
        ))
        .unwrap();
        // Out of Trash the number is frozen again.
        assert!(run(&format!("UPDATE documents SET sequence_number = 7, display_number = 'QTN/2030-31/007' WHERE id = '{FINAL_DOC}'")).is_err());
    }

    #[test]
    fn the_counter_goes_down_only_below_every_real_number_and_ignores_documents_in_trash() {
        let (_dir, path) = migrated_database();
        let database = crate::database::Database::open(&path).unwrap();
        let run = |sql: &str| database.execute(sql, &[]);
        // Nothing issued: lowering to 1 is fine.
        run("INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES ('QUOTATION', '2030-31', 9)").unwrap();
        run("UPDATE document_sequences SET next_sequence = 1").unwrap();
        run("UPDATE document_sequences SET next_sequence = 3").unwrap();

        two_finalized(&database); // real numbers 1 and 2
        assert!(run("UPDATE document_sequences SET next_sequence = 1").is_err());
        assert!(run("UPDATE document_sequences SET next_sequence = 2").is_err());
        run("UPDATE document_sequences SET next_sequence = 9").unwrap();
        run("UPDATE document_sequences SET next_sequence = 3").unwrap(); // exactly max + 1
        run("UPDATE document_sequences SET next_sequence = 9").unwrap();

        // A document in Trash that has been released (placeholder) does not block; one that still holds a number does.
        for id in [FINAL_DOC, SECOND_DOC] {
            run(&format!("INSERT INTO document_trash (document_id, trashed_at) VALUES ('{id}', '2030-04-02T00:00:00.000Z')")).unwrap();
        }
        assert!(run("UPDATE document_sequences SET next_sequence = 1").is_err());
        for (n, id, old, audit_id) in [
            (1, FINAL_DOC, 1, "01ARZ3NDEKTSV4RRFFQ69G5AB1"),
            (2, SECOND_DOC, 2, "01ARZ3NDEKTSV4RRFFQ69G5AB2"),
        ] {
            audit(
                &database,
                audit_id,
                "document.number_released",
                id,
                &format!("'{{\"displayNumber\":\"QTN/2030-31/00{old}\",\"sequence\":{old}}}'"),
                "NULL",
            );
            run(&format!("UPDATE documents SET sequence_number = 90000000{n}, display_number = 'XXX~{id}' WHERE id = '{id}'")).unwrap();
            if n == 1 {
                assert!(run("UPDATE document_sequences SET next_sequence = 1").is_err());
                // 2 still holds its number
            }
        }
        run("UPDATE document_sequences SET next_sequence = 1").unwrap();
        // Another type and another fiscal year never matter.
        run("INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES ('TAX_INVOICE', '2030-31', 5)").unwrap();
        run("UPDATE document_sequences SET next_sequence = 1 WHERE document_type = 'TAX_INVOICE'")
            .unwrap();
    }

    #[test]
    fn the_migration_releases_the_numbers_of_documents_already_in_trash_and_audits_each() {
        let (_dir, mut connection) = connection();
        migrate(&mut connection, &MIGRATIONS[..15]).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 15);
        // Build two numbered documents with the raw connection; the first goes to Trash.
        connection
            .execute_batch(
                "INSERT INTO customers (id, name, name_normalized) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE0', 'Sample Customer', 'sample customer');
                 INSERT INTO documents (id, document_type, customer_id) VALUES
                   ('01ARZ3NDEKTSV4RRFFQ69G5FE1', 'QUOTATION', '01ARZ3NDEKTSV4RRFFQ69G5FE0'),
                   ('01ARZ3NDEKTSV4RRFFQ69G5FF1', 'QUOTATION', '01ARZ3NDEKTSV4RRFFQ69G5FE0');
                 INSERT INTO document_versions (id, document_id, version_no, document_date) VALUES
                   ('01ARZ3NDEKTSV4RRFFQ69G5FE2', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 1, '2030-04-01'),
                   ('01ARZ3NDEKTSV4RRFFQ69G5FF2', '01ARZ3NDEKTSV4RRFFQ69G5FF1', 1, '2030-04-01');
                 UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE2' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1';
                 UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FF2' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FF1';
                 INSERT INTO document_lines (id, version_id, line_no, product_name, unit_price_paise, quantity_milli, discount_kind, gst_rate_bp,
                   gross_paise, line_discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise) VALUES
                   ('01ARZ3NDEKTSV4RRFFQ69G5FE3', '01ARZ3NDEKTSV4RRFFQ69G5FE2', 1, 'NC Cutter', 85000000, 1000, 'NONE', 1800, 85000000, 0, 85000000, 0, 0, 15300000, 15300000, 100300000),
                   ('01ARZ3NDEKTSV4RRFFQ69G5FF3', '01ARZ3NDEKTSV4RRFFQ69G5FF2', 1, 'NC Cutter', 85000000, 1000, 'NONE', 1800, 85000000, 0, 85000000, 0, 0, 15300000, 15300000, 100300000);
                 UPDATE document_versions SET issuer_snapshot = '{}', customer_snapshot = '{}', customer_name = 'Sample Customer',
                   company_state_code = '27', place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 85000000,
                   discount_paise = 0, taxable_paise = 85000000, cgst_paise = 0, sgst_paise = 0, igst_paise = 15300000,
                   total_tax_paise = 15300000, grand_total_paise = 100300000, total_advance_paise = 0, balance_due_paise = 100300000,
                   finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1;
                 UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31', sequence_number = 1, display_number = 'QTN/2030-31/001' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1';
                 UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31', sequence_number = 2, display_number = 'QTN/2030-31/002' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FF1';
                 INSERT INTO document_trash (document_id, trashed_at) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', '2030-04-02T00:00:00.000Z');",
            )
            .unwrap();
        assert_eq!(
            migrate(&mut connection, MIGRATIONS).unwrap(),
            vec![16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]
        );
        let (seq, shown): (i64, String) = connection
            .query_row("SELECT sequence_number, display_number FROM documents WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(
            (seq, shown.as_str()),
            (900000001, "XXX~01ARZ3NDEKTSV4RRFFQ69G5FE1")
        );
        // The live document keeps its number; the audit row keeps the released one.
        let live: String = connection
            .query_row(
                "SELECT display_number FROM documents WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FF1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(live, "QTN/2030-31/002");
        let (old, user): (String, Option<String>) = connection
            .query_row("SELECT old_value, user_id FROM audit_logs WHERE action = 'document.number_released'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert!(old.contains("QTN/2030-31/001") && user.is_none());
        let audits: i64 = connection
            .query_row(
                "SELECT count(*) FROM audit_logs WHERE action = 'document.number_released'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(audits, 1);
        assert!(migrate(&mut connection, MIGRATIONS).unwrap().is_empty());
    }

    #[test]
    fn a_revision_to_another_customer_moves_its_customer_folder_copy() {
        use crate::filesystem::customers::{customer_folder, export_document};
        use std::fs;
        let (dir, mut connection) = connection();
        migrate(&mut connection, MIGRATIONS).unwrap();
        let (a, b) = ("01ARZ3NDEKTSV4RRFFQ69G5FE0", "01ARZ3NDEKTSV4RRFFQ69G5FE5");
        let run = |sql: &str| connection.execute_batch(sql);
        run(&format!(
            "INSERT INTO customers (id, name, name_normalized)
             VALUES ('{a}', 'Sample Customer', 'sample customer'),
                    ('{b}', 'Other Mills', 'other mills');
             INSERT INTO documents (id, document_type, customer_id)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE1', 'TAX_INVOICE', '{a}');
             INSERT INTO document_versions (id, document_id, version_no, document_date)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE2', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 1, '2030-04-01');
             UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE2';
             UPDATE document_versions SET {REVISION_SEAL};
             UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31',
               sequence_number = 1, display_number = 'INV/2030-31/001';
             INSERT INTO document_versions
               (id, document_id, version_no, document_date, revision_customer_id)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE3', '01ARZ3NDEKTSV4RRFFQ69G5FE1', 2,
                     '2030-04-02', '{b}');
             UPDATE document_versions SET {REVISION_SEAL}
             WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE3';"
        ))
        .unwrap();
        let root = dir.path().join("Customers");
        let name = "INV_2030-31_001.pdf";
        let pdf = |text: &str| {
            format!(
                "%PDF-1.7 <xmp:CreatorTool>TEKNIC OS</xmp:CreatorTool> \
                 <rdf:li xml:lang=\"x-default\">TAX INVOICE INV/2030-31/001</rdf:li> {text}"
            )
        };
        let old_dir = customer_folder(&root, a, "Sample Customer")
            .unwrap()
            .join("Tax Invoices");
        fs::write(old_dir.join(name), pdf("first")).unwrap();
        fs::write(old_dir.join("notes.pdf"), b"not ours").unwrap();
        run(&format!(
            "INSERT INTO audit_logs
               (id, action, entity_type, entity_id, old_value, new_value, summary)
             VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FE4', 'document.revised', 'document',
               '01ARZ3NDEKTSV4RRFFQ69G5FE1',
               '{{\"versionId\":\"01ARZ3NDEKTSV4RRFFQ69G5FE2\",\"customerId\":\"{a}\",
                 \"spiral\":false}}',
               '{{\"versionId\":\"01ARZ3NDEKTSV4RRFFQ69G5FE3\",\"customerId\":\"{b}\",
                 \"spiral\":false}}', 'Revised');
             UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5FE3',
               customer_id = '{b}' WHERE id = '01ARZ3NDEKTSV4RRFFQ69G5FE1';"
        ))
        .unwrap();
        let source = dir.path().join(name);
        fs::write(&source, pdf("revised")).unwrap();
        let written = export_document(
            &connection,
            &root,
            "01ARZ3NDEKTSV4RRFFQ69G5FE1",
            "INV/2030-31/001",
            &source,
            name,
        )
        .unwrap();
        assert_eq!(
            written,
            root.join(format!("Other Mills - {b}/Tax Invoices/{name}"))
        );
        assert_eq!(fs::read(&written).unwrap(), fs::read(&source).unwrap());
        assert!(
            !old_dir.join(name).exists(),
            "the old customer's copy is removed"
        );
        assert!(
            old_dir.join("notes.pdf").exists(),
            "other files are left alone"
        );
    }

    #[test]
    fn a_revision_between_standard_spiral_and_slicer_moves_its_copy_between_folders() {
        use crate::filesystem::customers::{customer_folder, export_document};
        use std::fs;
        let (dir, mut connection) = connection();
        migrate(&mut connection, MIGRATIONS).unwrap();
        let a = "01ARZ3NDEKTSV4RRFFQ69G5FE0";
        let doc = "01ARZ3NDEKTSV4RRFFQ69G5FE1";
        connection
            .execute_batch(&format!(
                "INSERT INTO customers (id, name, name_normalized)
                 VALUES ('{a}', 'Sample Customer', 'sample customer');
                 INSERT INTO documents (id, document_type, customer_id)
                 VALUES ('{doc}', 'QUOTATION', '{a}');
                 INSERT INTO document_versions (id, document_id, version_no, document_date)
                 VALUES ('01ARZ3NDEKTSV4RRFFQ69G5F10', '{doc}', 1, '2030-04-01');
                 UPDATE documents SET current_version_id = '01ARZ3NDEKTSV4RRFFQ69G5F10';
                 UPDATE document_versions SET {REVISION_SEAL};
                 UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31',
                   sequence_number = 1, display_number = 'QTN/2030-31/001';"
            ))
            .unwrap();
        let root = dir.path().join("Customers");
        let folder = customer_folder(&root, a, "Sample Customer").unwrap();
        let name = "QTN_2030-31_001.pdf";
        let pdf = |text: &str| {
            format!(
                "%PDF-1.7 <xmp:CreatorTool>TEKNIC OS</xmp:CreatorTool> \
                 <rdf:li xml:lang=\"x-default\">QUOTATION QTN/2030-31/001</rdf:li> {text}"
            )
        };
        let at = |sub: &str| {
            if sub.is_empty() {
                folder.join("Quotations").join(name)
            } else {
                folder.join(sub).join("Quotations").join(name)
            }
        };
        fs::write(at(""), pdf("v1")).unwrap();
        let spec =
            r#"{"rows":[],"note":null,"kindAttn":null,"discussionDate":null,"basicOnly":false"#;
        // (version, spiral JSON, old_value layout fields, folder it must end in, folder it leaves)
        let steps = [
            (
                2,
                format!("'{spec},\"machine\":\"SLICER\"}}'"),
                "\"layout\":\"STANDARD\"",
                "Slicer Machinery",
                "",
            ),
            (
                3,
                format!("'{spec}}}'"),
                "\"layout\":\"SLICER\"",
                "Spiral Machinery",
                "Slicer Machinery",
            ),
            // An audit row from before Slicer only says whether it was Spiral.
            (
                4,
                "NULL".to_owned(),
                "\"spiral\":true",
                "",
                "Spiral Machinery",
            ),
        ];
        for (no, spiral, old_layout, into, from) in steps {
            // Version ids ...F10 (v1), ...F11 (v2), ...
            let version = format!("01ARZ3NDEKTSV4RRFFQ69G5F{}", 9 + no);
            let previous = format!("01ARZ3NDEKTSV4RRFFQ69G5F{}", 8 + no);
            connection
                .execute_batch(&format!(
                    "INSERT INTO document_versions
                       (id, document_id, version_no, document_date, spiral)
                     VALUES ('{version}', '{doc}', {no}, '2030-04-02', {spiral});
                     UPDATE document_versions SET {REVISION_SEAL} WHERE id = '{version}';
                     INSERT INTO audit_logs
                       (id, action, entity_type, entity_id, old_value, new_value, summary)
                     VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FA{no}', 'document.revised', 'document',
                       '{doc}',
                       '{{\"versionId\":\"{previous}\",\"customerId\":\"{a}\",{old_layout}}}',
                       '{{\"versionId\":\"{version}\",\"customerId\":\"{a}\"}}', 'Revised');
                     UPDATE documents SET current_version_id = '{version}' WHERE id = '{doc}';"
                ))
                .unwrap();
            let source = dir.path().join(name);
            fs::write(&source, pdf(&format!("v{no}"))).unwrap();
            let written =
                export_document(&connection, &root, doc, "QTN/2030-31/001", &source, name).unwrap();
            assert_eq!(written, at(into), "version {no}");
            assert!(!at(from).exists(), "version {no} leaves {from:?}");
        }
    }
}
