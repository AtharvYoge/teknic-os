use std::fs;

use serde_json::json;

use super::*;
use crate::backup::{create_backup, restore_backup};
use crate::database::migrations::{self, MIGRATIONS};
use crate::database::{open_connection, Database};
use crate::filesystem::{ensure_directories, layout, RootSource};
use crate::startup::migrate_database;
use crate::time::UtcTimestamp;

fn at(millis: u64) -> UtcTimestamp {
    UtcTimestamp::from_unix_millis(millis)
}

fn nid(n: u32) -> String {
    format!("01TESTUSER{n:016}")
}

fn office() -> (tempfile::TempDir, crate::filesystem::AppPaths, Database) {
    let temp = tempfile::tempdir().unwrap();
    let paths = layout(
        temp.path().join("office"),
        RootSource::Default,
        temp.path().join("logs"),
    );
    ensure_directories(&paths).unwrap();
    migrate_database(&paths, MIGRATIONS, || at(1_700_000_000_000)).unwrap();
    let database = Database::open(&paths.database_file).unwrap();
    database.lock_until_sign_in().unwrap();
    (temp, paths, database)
}

fn owner(database: &Database) -> SignedInUser {
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let user = setup_owner(
        &connection,
        at(1_700_000_100_000),
        "Sample Owner",
        "owner",
        "sample-password",
    )
    .unwrap();
    database.sign_in(user.clone()).unwrap();
    user
}

#[test]
fn first_owner_can_sign_in_and_a_bad_or_inactive_password_cannot() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    assert!(
        status(&connection, &database.access_mode().unwrap())
            .unwrap()
            .setup_required
    );
    let created = owner(&database);
    assert!(setup_owner(
        &connection,
        at(1_700_000_100_000),
        "Other",
        "other",
        "sample-password"
    )
    .is_err());
    database.sign_out().unwrap();
    assert!(database.signed_in_user().unwrap().is_none());

    let signed_in = authenticate(&connection, "Owner", "sample-password").unwrap();
    assert_eq!(signed_in.id, created.id);
    assert_eq!(signed_in.role, "OWNER");
    assert!(authenticate(&connection, "owner", "wrong-password").is_err());
    assert!(authenticate(&connection, "missing", "sample-password")
        .unwrap_err()
        .to_string()
        .contains("auth.credentials"));

    assert!(
        set_active(&connection, &created.id, false, at(1_700_000_200_000))
            .unwrap_err()
            .to_string()
            .contains("auth.forbidden")
    );
    let staff = create_staff(
        &connection,
        at(1_700_000_250_000),
        "Sample Staff",
        "staff",
        "staff-password",
    )
    .unwrap();
    set_active(&connection, &staff.id, false, at(1_700_000_260_000)).unwrap();
    assert!(authenticate(&connection, "staff", "staff-password")
        .unwrap_err()
        .to_string()
        .contains("auth.inactive"));
    let listed = list_users(&connection).unwrap();
    assert_eq!(listed.len(), 2);
    assert!(
        !listed
            .iter()
            .find(|user| user.username == "staff")
            .unwrap()
            .active
    );
    let encoded = serde_json::to_string(&listed).unwrap();
    assert!(!encoded.contains("sample-password"));
    assert!(!encoded.contains("password"));
}

#[test]
fn staff_cannot_change_company_price_numbering_or_finalized_documents() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let owner = owner(&database);
    let staff = create_staff(
        &connection,
        at(1_700_000_300_000),
        "Sample Staff",
        "staff",
        "staff-password",
    )
    .unwrap();
    database
        .sign_in(SignedInUser {
            id: staff.id.clone(),
            display_name: staff.display_name,
            username: staff.username,
            role: staff.role,
            active: true,
        })
        .unwrap();
    assert!(database
        .require_owner()
        .unwrap_err()
        .to_string()
        .contains("auth.forbidden"));

    let company = nid(1);
    open_connection(&database.path_for_auth().unwrap())
        .unwrap()
        .execute(
            "INSERT INTO companies (id, legal_name) VALUES (?1, 'Sample Engineering')",
            [&company],
        )
        .unwrap();
    let denied = database
        .execute(
            "UPDATE companies SET legal_name = 'Changed' WHERE id = ?1",
            &[json!(company)],
        )
        .unwrap_err();
    assert!(denied.to_string().contains("auth.forbidden"));
    let denied = database
        .execute(
            "UPDATE products SET current_price_paise = 1 WHERE id = ?1",
            &[json!(nid(2))],
        )
        .unwrap_err();
    assert!(denied.to_string().contains("auth.forbidden"));
    let denied = database
        .execute(
            "UPDATE document_sequences SET next_sequence = 9 WHERE document_type = 'QUOTATION'",
            &[],
        )
        .unwrap_err();
    assert!(denied.to_string().contains("auth.forbidden"));
    let denied = database
        .execute(
            "UPDATE documents SET status = 'CANCELLED' WHERE id = ?1",
            &[json!(nid(3))],
        )
        .unwrap_err();
    assert!(denied.to_string().contains("auth.forbidden"));
    assert!(database
        .select("SELECT password_hash FROM users", &[])
        .unwrap_err()
        .to_string()
        .contains("auth.forbidden"));

    database
        .execute(
            "INSERT INTO documents (id, document_type, status) VALUES (?1, 'QUOTATION', 'DRAFT')",
            &[json!(nid(3))],
        )
        .unwrap();
    database.sign_in(owner).unwrap();
    database
        .execute(
            "UPDATE companies SET legal_name = 'Changed' WHERE id = ?1",
            &[json!(company)],
        )
        .unwrap();
}

#[test]
fn the_page_cannot_choose_the_audit_actor_and_an_inactive_session_stops() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let owner = owner(&database);
    let forged = nid(99);
    database
        .execute(
            "INSERT INTO audit_logs (id, user_id, actor_name, action, entity_type, entity_id, old_value, new_value, summary)
             VALUES (?1, ?2, ?3, 'company.updated', 'company', ?4, NULL, '{}', 'Updated company profile')",
            &[
                json!(nid(4)),
                json!(forged),
                json!("Forged Name"),
                json!(nid(5)),
            ],
        )
        .unwrap();
    let stored: (String, String) = open_connection(&database.path_for_auth().unwrap())
        .unwrap()
        .query_row(
            "SELECT user_id, actor_name FROM audit_logs WHERE id = ?1",
            [&nid(4)],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(stored.0, owner.id);
    assert_eq!(stored.1, "Sample Owner");
    assert!(!fs::read(database.path_for_auth().unwrap())
        .unwrap()
        .windows(15)
        .any(|bytes| bytes == b"sample-password"));

    connection
        .execute("UPDATE users SET is_active = 0 WHERE id = ?1", [&owner.id])
        .unwrap();
    let error = database
        .execute(
            "INSERT INTO audit_logs (id, user_id, actor_name, action, entity_type, entity_id, summary)
             VALUES (?1, NULL, NULL, 'company.updated', 'company', 'x', 'again')",
            &[json!(nid(6))],
        )
        .unwrap_err();
    assert!(error.to_string().contains("auth.inactive"));
    assert!(database.signed_in_user().unwrap().is_none());
}

#[test]
fn schema_7_data_and_a_null_actor_survive_the_user_migration() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("teknic.db");
    let mut connection = open_connection(&path).unwrap();
    connection.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)").unwrap();
    for migration in &MIGRATIONS[..7] {
        migrations::apply(&mut connection, migration, "2026-10-01T00:00:00.000Z").unwrap();
    }
    connection
        .execute(
            "INSERT INTO companies (id, legal_name) VALUES (?1, 'Sample Engineering')",
            rusqlite::params![nid(7)],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, summary)
             VALUES (?1, NULL, 'company.created', 'company', ?2, 'Created company profile')",
            rusqlite::params![nid(8), nid(7)],
        )
        .unwrap();
    migrations::apply(&mut connection, &MIGRATIONS[7], "2026-10-06T00:00:00.000Z").unwrap();
    let legal_name: String = connection
        .query_row("SELECT legal_name FROM companies", [], |row| row.get(0))
        .unwrap();
    let user_id: Option<String> = connection
        .query_row("SELECT user_id FROM audit_logs", [], |row| row.get(0))
        .unwrap();
    let users: i64 = connection
        .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
        .unwrap();
    assert_eq!(legal_name, "Sample Engineering");
    assert!(user_id.is_none());
    assert_eq!(users, 0);
}

#[test]
fn a_backup_restores_users_without_putting_the_password_in_the_manifest() {
    let (_temp, paths, database) = office();
    let connection = open_connection(&paths.database_file).unwrap();
    let user = setup_owner(
        &connection,
        at(1_700_000_500_000),
        "Sample Owner",
        "owner",
        "sample-password",
    )
    .unwrap();
    database.sign_in(user.clone()).unwrap();
    connection
        .execute(
            "INSERT INTO audit_logs (id, user_id, actor_name, action, entity_type, entity_id, summary)
             VALUES (?2, ?1, 'Sample Owner', 'company.created', 'company', ?3, 'Created company profile')",
            rusqlite::params![user.id, nid(9), nid(10)],
        )
        .unwrap();
    drop(connection);
    let destination = _temp.path().join("usb");
    let report = create_backup(&paths, &destination, "0.1.0", at(1_700_000_600_000)).unwrap();
    let manifest = fs::read_to_string(report.path.join("manifest.json")).unwrap();
    assert!(!manifest.contains("sample-password"));
    assert!(!manifest.contains("password_hash"));
    open_connection(&paths.database_file)
        .unwrap()
        .execute("DELETE FROM users", [])
        .unwrap();
    restore_backup(
        &database,
        &paths,
        &report.path,
        MIGRATIONS,
        at(1_700_000_700_000),
        false,
    )
    .unwrap();
    let connection = open_connection(&paths.database_file).unwrap();
    let restored = authenticate(&connection, "owner", "sample-password").unwrap();
    assert_eq!(restored.id, user.id);
    let actor: String = connection
        .query_row(
            "SELECT user_id FROM audit_logs WHERE action = 'company.created'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(actor, user.id);
    assert!(authenticate(&connection, "owner", "sample-password").is_ok());
}
