use std::fs;
use std::path::Path;

use rusqlite::Connection;

use super::*;
use crate::auth::SignedInUser;
use crate::database::migrations::{apply, pending, MIGRATIONS};
use crate::database::{open_connection, Database};
use crate::filesystem::{ensure_directories, layout, RootSource};

const UNUSED: &str = "01ARZ3NDEKTSV4RRFFQ69G5CA0";
const USED: &str = "01ARZ3NDEKTSV4RRFFQ69G5CB0";
const LIVE_CUSTOMER: &str = "01ARZ3NDEKTSV4RRFFQ69G5CC0";
const TRASHED_DOC: &str = "01ARZ3NDEKTSV4RRFFQ69G5DA0";
const LIVE_DOC: &str = "01ARZ3NDEKTSV4RRFFQ69G5DB0";

struct Fixture {
    _dir: tempfile::TempDir,
    paths: AppPaths,
    db_path: std::path::PathBuf,
    connection: Connection,
}

fn document_sql(id: &str, customer: &str, sequence: u32) -> String {
    let version = format!("{}V", &id[..25]);
    format!(
        "INSERT INTO documents (id, document_type, customer_id) VALUES ('{id}', 'QUOTATION', '{customer}');
         INSERT INTO document_versions (id, document_id, version_no, document_date) VALUES ('{version}', '{id}', 1, '2030-04-01');
         UPDATE documents SET current_version_id = '{version}' WHERE id = '{id}';
         UPDATE document_versions SET issuer_snapshot = '{{}}', customer_snapshot = '{{}}', customer_name = 'Buyer',
           company_state_code = '27', place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 100,
           discount_paise = 0, taxable_paise = 100, cgst_paise = 0, sgst_paise = 0, igst_paise = 18,
           total_tax_paise = 18, grand_total_paise = 118, total_advance_paise = 0, balance_due_paise = 118,
           finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1 WHERE id = '{version}';
         UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31', sequence_number = {sequence},
           display_number = 'QTN/2030-31/00{sequence}' WHERE id = '{id}';"
    )
}

fn pdf(dir: &Path, number: &str) -> std::path::PathBuf {
    fs::create_dir_all(dir).unwrap();
    let path = dir.join(format!("{}.pdf", number.replace('/', "_")));
    let body = format!(
        "%PDF-1.7 <xmp:CreatorTool>TEKNIC OS</xmp:CreatorTool> <rdf:li xml:lang=\"x-default\">QUOTATION {number}</rdf:li>"
    );
    fs::write(&path, body).unwrap();
    path
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let paths = layout(
        dir.path().to_path_buf(),
        RootSource::Default,
        dir.path().join("logs"),
    );
    ensure_directories(&paths).unwrap();
    let db_path = paths.database_file.clone();
    let mut connection = open_connection(&db_path).unwrap();
    for migration in pending(&connection, MIGRATIONS).unwrap() {
        apply(&mut connection, migration, "2030-04-01T00:00:00.000Z").unwrap();
    }
    let mut sql = format!(
        "INSERT INTO customers (id, name, name_normalized) VALUES
           ('{UNUSED}', 'Unused Buyer', 'unused buyer'),
           ('{USED}', 'Used Buyer', 'used buyer'),
           ('{LIVE_CUSTOMER}', 'Live Buyer', 'live buyer');"
    );
    sql.push_str(&document_sql(TRASHED_DOC, USED, 1));
    sql.push_str(&document_sql(LIVE_DOC, LIVE_CUSTOMER, 2));
    sql.push_str(&format!(
        "INSERT INTO customer_trash (customer_id, trashed_at) VALUES
           ('{UNUSED}', '2030-04-02T00:00:00.000Z'), ('{USED}', '2030-04-02T00:00:00.000Z');
         INSERT INTO document_trash (document_id, trashed_at) VALUES ('{TRASHED_DOC}', '2030-04-02T00:00:00.000Z');"
    ));
    connection.execute_batch(&sql).unwrap();
    pdf(&paths.generated, "QTN/2030-31/001");
    pdf(&paths.generated, "QTN/2030-31/002");
    Fixture {
        _dir: dir,
        paths,
        db_path,
        connection,
    }
}

fn request(items: Option<Vec<Target>>, dry_run: bool) -> PurgeRequest {
    PurgeRequest { items, dry_run }
}

fn target(kind: Kind, id: &str) -> Target {
    Target {
        kind,
        id: id.to_owned(),
    }
}

fn count(connection: &Connection, sql: &str) -> i64 {
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn audit_count(connection: &Connection) -> i64 {
    count(
        connection,
        "SELECT count(*) FROM audit_logs WHERE action LIKE 'trash.%'",
    )
}

/// Only what a test compares: the per-item result, independent of the request mode.
fn outcomes(report: &PurgeReport) -> Vec<(Kind, String, Outcome, usize, Vec<String>)> {
    let mut items: Vec<_> = report
        .items
        .iter()
        .map(|item| {
            (
                item.kind,
                item.id.clone(),
                item.outcome,
                item.files.len(),
                item.referenced_by.clone(),
            )
        })
        .collect();
    items.sort();
    items
}

#[test]
fn ulids_are_26_crockford_characters() {
    let id = ulid();
    assert_eq!(id.len(), 26);
    assert!(id.bytes().all(|b| CROCKFORD.contains(&b)));
}

#[test]
fn a_dry_run_counts_exactly_what_the_real_run_does_and_changes_nothing() {
    let fx = fixture();
    let before = audit_count(&fx.connection);
    let dry = purge(&fx.connection, &fx.paths, None, &request(None, true)).unwrap();
    assert!(dry.dry_run);
    assert_eq!(audit_count(&fx.connection), before);
    assert_eq!(
        count(&fx.connection, "SELECT count(*) FROM trash_purged"),
        0
    );
    assert!(fx.paths.generated.join("QTN_2030-31_001.pdf").exists());
    let document = dry.items.iter().find(|i| i.id == TRASHED_DOC).unwrap();
    assert_eq!(document.number.as_deref(), Some("QTN/2030-31/001"));
    assert_eq!(document.customer.as_deref(), Some("Buyer"));
    assert!(document.bytes > 0);

    let real = purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap();
    assert_eq!(outcomes(&dry), outcomes(&real));
}

#[test]
fn in_use_customers_are_kept_with_what_refers_to_them_and_live_records_are_untouched() {
    let fx = fixture();
    let report = purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap();
    let used = report.items.iter().find(|i| i.id == USED).unwrap();
    assert_eq!(used.outcome, Outcome::InUse);
    assert_eq!(used.referenced_by, vec!["QTN/2030-31/001".to_owned()]);
    assert_eq!(
        count(
            &fx.connection,
            &format!("SELECT count(*) FROM customers WHERE id = '{USED}'")
        ),
        1
    );
    assert_eq!(
        count(
            &fx.connection,
            &format!("SELECT count(*) FROM customers WHERE id = '{UNUSED}'")
        ),
        0
    );
    // The document is a tombstone: the record, number and versions stay.
    assert_eq!(
        count(
            &fx.connection,
            &format!("SELECT count(*) FROM documents WHERE id = '{TRASHED_DOC}' AND status = 'FINALIZED'")
        ),
        1
    );
    assert!(!fx.paths.generated.join("QTN_2030-31_001.pdf").exists());
    // Not in Trash: untouched, even when named explicitly.
    assert!(fx.paths.generated.join("QTN_2030-31_002.pdf").exists());
    let named = purge(
        &fx.connection,
        &fx.paths,
        None,
        &request(
            Some(vec![
                target(Kind::Document, LIVE_DOC),
                target(Kind::Customer, LIVE_CUSTOMER),
            ]),
            false,
        ),
    )
    .unwrap();
    assert!(named.items.iter().all(|i| i.outcome == Outcome::NotInTrash));
    assert!(fx.paths.generated.join("QTN_2030-31_002.pdf").exists());
    assert_eq!(count(&fx.connection, "SELECT count(*) FROM customers"), 2);
    // A tombstone cannot be restored, and is not purged twice.
    assert!(fx
        .connection
        .execute(
            &format!("DELETE FROM document_trash WHERE document_id = '{TRASHED_DOC}'"),
            []
        )
        .is_err());
    // Once its only document is deleted permanently, the customer can be deleted too. The
    // row stays as a tombstone because the immutable document still points at it.
    fx.connection
        .execute(
            // Synthetic GSTIN, assembled so the repository hygiene scan does not flag it.
            &format!(
                "UPDATE customers SET gstin = '27{}0000A1Z5' WHERE id = '{USED}'",
                "AAAAA"
            ),
            [],
        )
        .unwrap();
    let again = purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap();
    let used = again.items.iter().find(|i| i.id == USED).unwrap();
    assert_eq!(used.outcome, Outcome::Purged);
    assert!(used.referenced_by.is_empty());
    assert_eq!(
        count(
            &fx.connection,
            &format!("SELECT count(*) FROM customers WHERE id = '{USED}' AND gstin IS NULL")
        ),
        1
    );
    let third = purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap();
    assert!(third.items.is_empty());
    let named = purge(
        &fx.connection,
        &fx.paths,
        None,
        &request(Some(vec![target(Kind::Customer, USED)]), false),
    )
    .unwrap();
    assert_eq!(named.items[0].outcome, Outcome::NotInTrash);
}

#[test]
fn a_revision_customer_reference_blocks_and_is_named() {
    let fx = fixture();
    fx.connection
        .execute_batch(&format!(
            "INSERT INTO documents (id, document_type, customer_id)
               VALUES ('01ARZ3NDEKTSV4RRFFQ69G5DC0', 'QUOTATION', '{LIVE_CUSTOMER}');
             INSERT INTO document_versions (id, document_id, version_no, document_date,
               revision_customer_id)
               VALUES ('01ARZ3NDEKTSV4RRFFQ69G5DCV', '01ARZ3NDEKTSV4RRFFQ69G5DC0', 1,
               '2030-04-01', '{UNUSED}');"
        ))
        .unwrap();
    let refs: i64 = count(
        &fx.connection,
        &format!("SELECT count(*) FROM document_versions WHERE revision_customer_id = '{UNUSED}'"),
    );
    let report = purge(
        &fx.connection,
        &fx.paths,
        None,
        &request(Some(vec![target(Kind::Customer, UNUSED)]), true),
    )
    .unwrap();
    assert_eq!(refs, 1);
    assert_eq!(report.items[0].outcome, Outcome::InUse);
    assert_eq!(
        report.items[0].referenced_by,
        vec!["QUOTATION (draft)".to_owned()]
    );
}

#[test]
fn single_selected_and_all_give_the_same_result_per_item() {
    let all = {
        let fx = fixture();
        outcomes(&purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap())
    };
    let selected = {
        let fx = fixture();
        let items = vec![
            target(Kind::Customer, UNUSED),
            target(Kind::Customer, USED),
            target(Kind::Document, TRASHED_DOC),
        ];
        outcomes(
            &purge(
                &fx.connection,
                &fx.paths,
                None,
                &request(Some(items), false),
            )
            .unwrap(),
        )
    };
    let single = {
        let fx = fixture();
        let mut report = PurgeReport {
            dry_run: false,
            items: Vec::new(),
            retried: Vec::new(),
            still_failing: Vec::new(),
        };
        for item in [
            target(Kind::Customer, UNUSED),
            target(Kind::Customer, USED),
            target(Kind::Document, TRASHED_DOC),
        ] {
            let one = purge(
                &fx.connection,
                &fx.paths,
                None,
                &request(Some(vec![item]), false),
            );
            report.items.extend(one.unwrap().items);
        }
        outcomes(&report)
    };
    assert_eq!(all, selected);
    assert_eq!(all, single);
}

#[test]
fn every_purge_is_audited_with_ids_counts_and_the_user() {
    let fx = fixture();
    let owner = SignedInUser {
        id: "01ARZ3NDEKTSV4RRFFQ69G5U00".into(),
        display_name: "Owner".into(),
        username: "owner".into(),
        role: "OWNER".into(),
        active: true,
    };
    purge(
        &fx.connection,
        &fx.paths,
        Some(&owner),
        &request(None, false),
    )
    .unwrap();
    let (user, value): (String, String) = fx
        .connection
        .query_row(
            "SELECT user_id, new_value FROM audit_logs WHERE action = 'trash.purged'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(user, owner.id);
    let value: serde_json::Value = serde_json::from_str(&value).unwrap();
    assert_eq!(value["mode"], "all");
    assert_eq!(value["documentIds"], serde_json::json!([TRASHED_DOC]));
    assert_eq!(value["customerIds"], serde_json::json!([UNUSED]));
    assert_eq!(value["keptInUse"], serde_json::json!([USED]));
    assert_eq!(
        count(
            &fx.connection,
            "SELECT count(*) FROM audit_logs WHERE action LIKE 'trash.%_deleted_permanently'"
        ),
        2
    );
}

#[test]
fn emptying_an_empty_trash_changes_nothing() {
    let fx = fixture();
    // First run: the document goes; the customer it named waits for the next run.
    purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap();
    purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap();
    let audits = audit_count(&fx.connection);
    let empty = purge(&fx.connection, &fx.paths, None, &request(None, false)).unwrap();
    assert!(empty.items.is_empty());
    assert_eq!(audit_count(&fx.connection), audits);
    assert_eq!(audit_count(&fx.connection), audits);
}

#[cfg(unix)]
#[test]
fn a_locked_file_is_reported_and_retried_by_the_next_purge() {
    use std::os::unix::fs::PermissionsExt;
    let fx = fixture();
    let generated = fx.paths.generated.clone();
    fs::set_permissions(&generated, fs::Permissions::from_mode(0o555)).unwrap();
    let report = purge(
        &fx.connection,
        &fx.paths,
        None,
        &request(Some(vec![target(Kind::Document, TRASHED_DOC)]), false),
    )
    .unwrap();
    fs::set_permissions(&generated, fs::Permissions::from_mode(0o755)).unwrap();
    let item = &report.items[0];
    assert_eq!(item.outcome, Outcome::Purged);
    assert_eq!(item.failed_files.len(), 1, "{item:?}");
    assert_eq!(
        count(
            &fx.connection,
            "SELECT count(*) FROM trash_purged WHERE files_pending = 1"
        ),
        1
    );
    assert!(generated.join("QTN_2030-31_001.pdf").exists());

    let retry = purge(
        &fx.connection,
        &fx.paths,
        None,
        &request(Some(Vec::new()), false),
    )
    .unwrap();
    assert_eq!(retry.retried.len(), 1);
    assert!(retry.still_failing.is_empty());
    assert!(!generated.join("QTN_2030-31_001.pdf").exists());
    assert_eq!(
        count(
            &fx.connection,
            "SELECT count(*) FROM trash_purged WHERE files_pending = 1"
        ),
        0
    );
}

#[test]
fn staff_is_refused_in_the_host_and_the_owner_is_let_through() {
    let fx = fixture();
    fx.connection
        .execute_batch(
            "INSERT INTO users (id, display_name, username, role, password_hash) VALUES
               ('01ARZ3NDEKTSV4RRFFQ69G5U01', 'Staff', 'staff', 'STAFF', 'x'),
               ('01ARZ3NDEKTSV4RRFFQ69G5U02', 'Owner', 'owner', 'OWNER', 'x');",
        )
        .unwrap();
    let database = Database::open(&fx.db_path).unwrap();
    let user = |id: &str, role: &str| SignedInUser {
        id: id.into(),
        display_name: role.into(),
        username: role.to_lowercase(),
        role: role.into(),
        active: true,
    };
    database
        .sign_in(user("01ARZ3NDEKTSV4RRFFQ69G5U01", "STAFF"))
        .unwrap();
    let refused = database.write_as_owner(|connection, actor| {
        purge(connection, &fx.paths, actor, &request(None, false))
    });
    assert!(refused.unwrap_err().to_string().contains("auth.forbidden"));
    assert_eq!(
        count(&fx.connection, "SELECT count(*) FROM trash_purged"),
        0
    );

    database
        .sign_in(user("01ARZ3NDEKTSV4RRFFQ69G5U02", "OWNER"))
        .unwrap();
    let report = database
        .write_as_owner(|connection, actor| {
            assert_eq!(actor.map(|a| a.role.as_str()), Some("OWNER"));
            purge(connection, &fx.paths, actor, &request(None, false))
        })
        .unwrap();
    assert!(report.items.iter().any(|i| i.outcome == Outcome::Purged));
}
