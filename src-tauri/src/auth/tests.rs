use std::fs;

use serde_json::json;

use super::*;
use crate::ai::SecretStore;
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

#[test]
fn the_sign_in_screen_can_save_the_language_but_nothing_else() {
    let (_temp, _paths, database) = office();
    for sql in ["BEGIN IMMEDIATE", "SAVEPOINT s1"] {
        database.execute(sql, &[]).unwrap();
    }
    database
        .execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            &[json!("ui.language"), json!("\"mr\"")],
        )
        .unwrap();
    for sql in ["RELEASE s1", "COMMIT"] {
        database.execute(sql, &[]).unwrap();
    }
    let rows = database
        .select(
            "SELECT value FROM app_settings WHERE key = ?",
            &[json!("ui.language")],
        )
        .unwrap();
    assert_eq!(rows[0]["value"], "\"mr\"");

    database.execute("BEGIN IMMEDIATE", &[]).unwrap();
    assert!(database
        .execute("UPDATE companies SET legal_name = 'x'", &[])
        .unwrap_err()
        .to_string()
        .contains("auth.forbidden"));
    database.execute("ROLLBACK", &[]).unwrap();
    assert!(database
        .execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?)",
            &[json!("ai.model"), json!("\"x\"")],
        )
        .unwrap_err()
        .to_string()
        .contains("auth.forbidden"));
}

#[test]
fn only_the_owner_changes_ai_settings() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let owner = owner(&database);
    let write = "INSERT INTO app_settings (key, value) VALUES (?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value";
    database
        .execute(write, &[json!("ai.model"), json!("\"sample-model\"")])
        .unwrap();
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
            id: staff.id,
            display_name: staff.display_name,
            username: staff.username,
            role: staff.role,
            active: true,
        })
        .unwrap();
    for key in ["ai.model", "ai.baseUrl"] {
        assert!(database
            .execute(write, &[json!(key), json!("\"changed\"")])
            .unwrap_err()
            .to_string()
            .contains("auth.forbidden"));
    }
    database
        .execute(write, &[json!("ui.language"), json!("\"mr\"")])
        .unwrap();
    database.sign_in(owner).unwrap();
}

#[test]
fn the_webview_cannot_read_or_write_credential_columns_even_with_select_star() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let owner = owner(&database);
    issue_recovery_key(&connection, &owner.id, at(1_700_000_100_500)).unwrap();
    for sql in [
        "SELECT * FROM users",
        "SELECT id FROM users WHERE substr(recovery_hash, 1, 1) = '$'",
    ] {
        assert!(database.select(sql, &[]).is_err(), "{sql}");
    }
    assert!(database
        .execute("UPDATE users SET session_hash = NULL", &[])
        .is_err());
    assert!(database
        .execute(
            "INSERT INTO users (id, display_name, username, role, password_hash) VALUES ('x', 'x', 'x', 'OWNER', 'x')",
            &[]
        )
        .is_err());
    let rows = database
        .select("SELECT display_name, role FROM users", &[])
        .unwrap();
    assert_eq!(rows[0]["role"], "OWNER");
}

#[test]
fn password_change_needs_the_current_password_and_ends_remembered_sessions() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let owner = owner(&database);
    let store = crate::ai::MemoryStore::new();
    remember(&connection, &owner.id, &store).unwrap();
    assert!(change_password(
        &connection,
        &owner.id,
        "wrong-password",
        "new-sample-password",
        at(1_700_000_200_000)
    )
    .unwrap_err()
    .to_string()
    .contains("auth.credentials"));
    assert!(change_password(
        &connection,
        &owner.id,
        "sample-password",
        "short",
        at(1_700_000_200_000)
    )
    .unwrap_err()
    .to_string()
    .contains("auth.password"));
    change_password(
        &connection,
        &owner.id,
        "sample-password",
        "new-sample-password",
        at(1_700_000_200_000),
    )
    .unwrap();
    assert!(authenticate(&connection, "owner", "sample-password").is_err());
    assert!(authenticate(&connection, "owner", "new-sample-password").is_ok());
    assert_eq!(
        resume(&connection, &store).unwrap(),
        None,
        "the old remembered session still works"
    );
    assert_eq!(store.get().unwrap(), None);
}

#[test]
fn keep_signed_in_survives_a_restart_and_sign_out_ends_it() {
    let (_temp, paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let owner = owner(&database);
    let store = crate::ai::MemoryStore::new();

    // Not remembered: a restart needs a password.
    assert_eq!(resume(&connection, &store).unwrap(), None);

    remember(&connection, &owner.id, &store).unwrap();
    let saved = store.get().unwrap().unwrap();
    assert!(!saved.contains("sample-password"));
    let hash: String = connection
        .query_row("SELECT password_hash FROM users", [], |row| row.get(0))
        .unwrap();
    assert!(!saved.contains(&hash));
    drop(database);

    // "Restart": a fresh locked connection resumes from the stored token.
    let restarted = Database::open(&paths.database_file).unwrap();
    restarted.lock_until_sign_in().unwrap();
    let resumed = resume(&connection, &store).unwrap().expect("remembered");
    assert_eq!(resumed.id, owner.id);

    // A forged token is refused and forgotten.
    store
        .set(&format!("{}:{}", owner.id, "0".repeat(64)))
        .unwrap();
    assert_eq!(resume(&connection, &store).unwrap(), None);
    assert_eq!(store.get().unwrap(), None);

    remember(&connection, &owner.id, &store).unwrap();
    forget(&connection, &owner.id, &store).unwrap();
    assert_eq!(resume(&connection, &store).unwrap(), None);

    // A deactivated user is not resumed.
    let staff = create_staff(
        &connection,
        at(1_700_000_300_000),
        "Sample Staff",
        "staff",
        "staff-password",
    )
    .unwrap();
    remember(&connection, &staff.id, &store).unwrap();
    set_active(&connection, &staff.id, false, at(1_700_000_310_000)).unwrap();
    assert_eq!(resume(&connection, &store).unwrap(), None);
    assert!(!fs::read(&paths.database_file)
        .unwrap()
        .windows(15)
        .any(|bytes| bytes == b"sample-password"));
}

#[test]
fn the_recovery_key_resets_a_forgotten_owner_password_once() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let owner = owner(&database);
    assert!(!has_recovery_key(&connection, &owner.id).unwrap());
    let key = issue_recovery_key(&connection, &owner.id, at(1_700_000_100_500)).unwrap();
    assert_eq!(key.len(), 39);
    assert!(has_recovery_key(&connection, &owner.id).unwrap());
    let stored: String = connection
        .query_row("SELECT recovery_hash FROM users", [], |row| row.get(0))
        .unwrap();
    assert!(stored.starts_with("$argon2id$"));
    assert!(!stored.contains(&key));

    assert!(recover_owner(
        &connection,
        "owner",
        "AAAA-BBBB",
        "new-sample-password",
        at(1_700_000_200_000)
    )
    .unwrap_err()
    .to_string()
    .contains("auth.recovery"));
    assert!(recover_owner(
        &connection,
        "missing",
        &key,
        "new-sample-password",
        at(1_700_000_200_000)
    )
    .unwrap_err()
    .to_string()
    .contains("auth.recovery"));

    let typed = key.to_lowercase().replace('-', " ");
    let (user, next_key) = recover_owner(
        &connection,
        "owner",
        &typed,
        "new-sample-password",
        at(1_700_000_200_000),
    )
    .unwrap();
    assert_eq!(user.id, owner.id);
    assert_ne!(next_key, key);
    assert!(authenticate(&connection, "owner", "new-sample-password").is_ok());
    assert!(recover_owner(
        &connection,
        "owner",
        &key,
        "another-password",
        at(1_700_000_300_000)
    )
    .is_err());

    // Staff do not have recovery keys; the owner resets their password instead.
    let staff = create_staff(
        &connection,
        at(1_700_000_400_000),
        "Sample Staff",
        "staff",
        "staff-password",
    )
    .unwrap();
    assert!(issue_recovery_key(&connection, &staff.id, at(1_700_000_400_100)).is_err());
    reset_password(
        &connection,
        &staff.id,
        "reset-staff-password",
        at(1_700_000_400_200),
    )
    .unwrap();
    assert!(authenticate(&connection, "staff", "reset-staff-password").is_ok());

    set_active(&connection, &owner.id, true, at(1_700_000_500_000)).unwrap();
}

#[test]
fn schema_8_users_and_documents_survive_migration_9() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("teknic.db");
    let mut connection = open_connection(&path).unwrap();
    connection.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)").unwrap();
    for migration in &MIGRATIONS[..8] {
        migrations::apply(&mut connection, migration, "2026-10-01T00:00:00.000Z").unwrap();
    }
    let user = setup_owner(
        &connection,
        at(1_700_000_100_000),
        "Sample Owner",
        "owner",
        "sample-password",
    )
    .unwrap();
    connection
        .execute(
            "INSERT INTO companies (id, legal_name, logo_media_type, logo_data) VALUES (?1, 'Sample Engineering', 'image/png', 'iVBORw0KGgo=')",
            rusqlite::params![nid(11)],
        )
        .unwrap();
    migrations::apply(&mut connection, &MIGRATIONS[8], "2026-10-08T00:00:00.000Z").unwrap();
    assert!(authenticate(&connection, "owner", "sample-password").is_ok());
    assert!(!has_recovery_key(&connection, &user.id).unwrap());
    let (logo, logo_mr, kind): (String, Option<String>, Option<String>) = connection
        .query_row(
            "SELECT logo_data, logo_mr_data, default_address_kind FROM companies",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(logo, "iVBORw0KGgo=");
    assert!(logo_mr.is_none());
    assert!(kind.is_none());
    assert!(
        connection
            .execute("UPDATE companies SET logo_mr_data = 'abc'", [])
            .is_err(),
        "a Marathi logo without a media type was accepted"
    );
    assert!(connection
        .execute("UPDATE companies SET default_address_kind = 'HOME'", [])
        .is_err());
    connection
        .execute("UPDATE companies SET logo_mr_media_type = 'image/png', logo_mr_data = 'abc', default_address_kind = 'PLANT'", [])
        .unwrap();
}

#[test]
fn schema_9_contacts_survive_migration_10_and_trash_keeps_issued_documents() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("teknic.db");
    let mut connection = open_connection(&path).unwrap();
    connection.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)").unwrap();
    for migration in &MIGRATIONS[..9] {
        migrations::apply(&mut connection, migration, "2026-10-01T00:00:00.000Z").unwrap();
    }
    let company = nid(21);
    connection
        .execute_batch(&format!(
            "INSERT INTO companies (id, legal_name) VALUES ('{company}', 'Sample Engineering');
             INSERT INTO company_contacts (id, company_id, kind, value, sort_order) VALUES
               ('{}', '{company}', 'PHONE', '020-4000-0000', 0),
               ('{}', '{company}', 'EMAIL', 'accounts@example.com', 1);
             INSERT INTO customers (id, name, name_normalized) VALUES ('{}', 'Sample Customer', 'sample customer');
             INSERT INTO customers (id, name, name_normalized) VALUES ('{}', 'Unused Customer', 'unused customer');",
            nid(22),
            nid(23),
            nid(24),
            nid(25)
        ))
        .unwrap();
    connection
        .execute(
            "INSERT INTO documents (id, document_type, status, customer_id, fiscal_year, sequence_number, display_number)
             VALUES (?1, 'QUOTATION', 'FINALIZED', ?2, '2030-31', 1, 'QTN/2030-31/001')",
            rusqlite::params![nid(26), nid(24)],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO documents (id, document_type, customer_id) VALUES (?1, 'QUOTATION', ?2)",
            rusqlite::params![nid(27), nid(24)],
        )
        .unwrap();
    migrations::apply(&mut connection, &MIGRATIONS[9], "2026-10-09T00:00:00.000Z").unwrap();

    let contacts: Vec<(String, String, i64)> = connection
        .prepare("SELECT kind, value, sort_order FROM company_contacts ORDER BY sort_order")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        contacts,
        vec![
            ("PHONE".into(), "020-4000-0000".into(), 0),
            ("EMAIL".into(), "accounts@example.com".into(), 1)
        ]
    );
    connection
        .execute(
            "INSERT INTO company_contacts (id, company_id, kind, value, sort_order) VALUES (?1, ?2, 'PHONE', '020-4000-0001', 2)",
            rusqlite::params![nid(28), company],
        )
        .unwrap();
    assert!(connection
        .execute(
            "INSERT INTO company_contacts (id, company_id, kind, value, sort_order) VALUES (?1, ?2, 'PHONE', '020-4000-0002', 0)",
            rusqlite::params![nid(29), company],
        )
        .is_err());

    assert!(
        connection
            .execute(
                "INSERT INTO document_trash (document_id, trashed_at) VALUES (?1, 'now')",
                [nid(27)],
            )
            .is_err(),
        "a draft entered Trash"
    );
    connection
        .execute(
            "INSERT INTO document_trash (document_id, trashed_at) VALUES (?1, 'now')",
            [nid(26)],
        )
        .unwrap();
    assert!(connection
        .execute("DELETE FROM documents WHERE id = ?1", [nid(26)])
        .is_err());
    assert!(
        connection
            .execute("DELETE FROM customers WHERE id = ?1", [nid(24)])
            .is_err(),
        "a customer with documents was deleted"
    );
    connection
        .execute(
            "INSERT INTO customer_trash (customer_id, trashed_at) VALUES (?1, 'now')",
            [nid(25)],
        )
        .unwrap();
    connection
        .execute("DELETE FROM customers WHERE id = ?1", [nid(25)])
        .unwrap();
    let left: i64 = connection
        .query_row("SELECT COUNT(*) FROM customer_trash", [], |row| row.get(0))
        .unwrap();
    assert_eq!(left, 0);
}

#[test]
fn only_the_owner_moves_records_to_trash() {
    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let _owner = owner(&database);
    connection
        .execute(
            "INSERT INTO customers (id, name, name_normalized) VALUES (?1, 'Sample Customer', 'sample customer')",
            [nid(31)],
        )
        .unwrap();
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
            id: staff.id,
            display_name: staff.display_name,
            username: staff.username,
            role: staff.role,
            active: true,
        })
        .unwrap();
    for sql in [
        "INSERT INTO customer_trash (customer_id, trashed_at) VALUES (?1, 'now')",
        "DELETE FROM customer_trash WHERE customer_id = ?1",
        "DELETE FROM document_trash WHERE document_id = ?1",
        "DELETE FROM customers WHERE id = ?1",
    ] {
        assert!(
            database
                .execute(sql, &[json!(nid(31))])
                .unwrap_err()
                .to_string()
                .contains("auth.forbidden"),
            "staff ran {sql}"
        );
    }
}

#[test]
fn schema_10_company_upgrades_to_identity_settings_and_staff_cannot_change_them() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("teknic.db");
    let mut connection = open_connection(&path).unwrap();
    connection.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)").unwrap();
    for migration in &MIGRATIONS[..10] {
        migrations::apply(&mut connection, migration, "2026-10-01T00:00:00.000Z").unwrap();
    }
    let company = nid(41);
    connection
        .execute_batch(&format!(
            "INSERT INTO companies (id, legal_name, trade_name, signatory_name)
               VALUES ('{company}', 'Sample Engineering Private Limited', 'Sample Engineering', 'A. Sample');
             INSERT INTO company_document_defaults (id, company_id, document_type, terms) VALUES
               ('{}', '{company}', 'QUOTATION', 'Shared terms'),
               ('{}', '{company}', 'PROFORMA_INVOICE', 'Shared terms'),
               ('{}', '{company}', 'TAX_INVOICE', 'Shared terms');",
            nid(42),
            nid(43),
            nid(44)
        ))
        .unwrap();
    migrations::apply(&mut connection, &MIGRATIONS[10], "2026-10-09T00:00:00.000Z").unwrap();

    let (legal, show, signature, signatory): (String, i64, Option<String>, Option<String>) =
        connection
            .query_row(
                "SELECT legal_name, show_legal_name, signature_name, signatory_name FROM companies",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
    assert_eq!(legal, "Sample Engineering Private Limited");
    assert_eq!(show, 1);
    assert_eq!(signature, None);
    assert_eq!(signatory.as_deref(), Some("A. Sample"));
    let terms: Vec<String> = connection
        .prepare("SELECT terms FROM company_document_defaults ORDER BY document_type")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(terms, ["Shared terms", "Shared terms", "Shared terms"]);
    assert!(connection
        .execute("UPDATE companies SET show_legal_name = 2", [])
        .is_err());
    assert!(connection
        .execute("UPDATE companies SET signature_name = '  '", [])
        .is_err());
    drop(connection);

    let (_temp, _paths, database) = office();
    let connection = open_connection(&database.path_for_auth().unwrap()).unwrap();
    let _owner = owner(&database);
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
            id: staff.id,
            display_name: staff.display_name,
            username: staff.username,
            role: staff.role,
            active: true,
        })
        .unwrap();
    for sql in [
        "UPDATE companies SET show_legal_name = 0 WHERE id = ?1",
        "UPDATE companies SET signature_name = 'Other Name' WHERE id = ?1",
        "UPDATE company_document_defaults SET terms = 'Staff terms' WHERE company_id = ?1",
    ] {
        assert!(
            database
                .execute(sql, &[json!(nid(41))])
                .unwrap_err()
                .to_string()
                .contains("auth.forbidden"),
            "staff ran {sql}"
        );
    }
}
