//! Two sync engines with their own throwaway databases and data folders, migrated by the real
//! migrations and talking over real localhost TCP (Noise, SPAKE2 pairing).

use std::net::TcpListener;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use rusqlite::Connection;

use super::*;
use crate::database::migrations::{apply, pending, MIGRATIONS};
use crate::database::open_connection;

struct Office {
    _dir: tempfile::TempDir,
    engine: Arc<Engine>,
    root: PathBuf,
}

impl Office {
    fn db(&self) -> Connection {
        self.engine.connection().unwrap()
    }
    fn exec(&self, sql: &str) {
        self.db().execute_batch(sql).unwrap();
    }
    fn count(&self, sql: &str) -> i64 {
        self.db().query_row(sql, [], |r| r.get(0)).unwrap()
    }
    fn text(&self, sql: &str) -> Option<String> {
        self.db().query_row(sql, [], |r| r.get(0)).unwrap()
    }
    fn address(&self) -> String {
        format!("127.0.0.1:{}", self.engine.port())
    }
}

/// An engine that listens but has no background loop, so every exchange in a test is explicit.
fn office(name: &str) -> Office {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("root");
    std::fs::create_dir_all(root.join("generated")).unwrap();
    let db_path = dir.path().join("teknic.db");
    let mut conn = open_connection(&db_path).unwrap();
    for migration in pending(&conn, MIGRATIONS).unwrap() {
        apply(&mut conn, migration, "2030-04-01T00:00:00.000Z").unwrap();
    }
    conn.execute(
        "INSERT INTO sync_state (key, value) VALUES ('device_name', ?1)",
        [name],
    )
    .unwrap();
    drop(conn);
    let config = Config {
        db_path,
        data_root: root.clone(),
        paths: None,
        port: 0,
        discovery: false,
    };
    let engine = Engine::new(config, &MemoryStore::default(), Box::new(|| {})).unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    engine
        .port
        .store(listener.local_addr().unwrap().port(), Ordering::SeqCst);
    let listening = Arc::clone(&engine);
    std::thread::spawn(move || listening.listen(listener));
    Office {
        _dir: dir,
        engine,
        root,
    }
}

fn pair(host: &Office, joiner: &Office) {
    let code = host.engine.pair_start().unwrap();
    joiner.engine.pair_join(&host.address(), &code).unwrap();
    // The host records the pairing on its connection thread.
    for _ in 0..100 {
        if host.count("SELECT count(*) FROM sync_peers") == 1 {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(host.count("SELECT count(*) FROM sync_peers"), 1);
    host.exec(&format!(
        "UPDATE sync_peers SET address = '{}'",
        joiner.address()
    ));
}

/// One exchange started by `from`; both sides pull.
fn sync(from: &Office, to: &Office) {
    from.engine
        .sync_with(&to.engine.identity.device_id, &to.address())
        .unwrap();
}

fn paired() -> (Office, Office) {
    let a = office("Office PC");
    let b = office("Shop Mac");
    pair(&a, &b);
    (a, b)
}

const CUSTOMER: &str = "01ARZ3NDEKTSV4RRFFQ69G5CC0";

fn customer_sql(id: &str, name: &str) -> String {
    format!(
        "INSERT INTO customers (id, name, name_normalized) VALUES ('{id}', '{name}', lower('{name}'));"
    )
}

fn draft_sql(id: &str, customer: &str) -> String {
    let version = format!("{}V", &id[..25]);
    format!(
        "INSERT INTO documents (id, document_type, customer_id) VALUES ('{id}', 'QUOTATION', '{customer}');
         INSERT INTO document_versions (id, document_id, version_no, document_date)
           VALUES ('{version}', '{id}', 1, '2030-04-01');
         UPDATE documents SET current_version_id = '{version}' WHERE id = '{id}';"
    )
}

fn finalize_sql(id: &str, sequence: u32) -> String {
    let version = format!("{}V", &id[..25]);
    format!(
        "UPDATE document_versions SET issuer_snapshot = '{{}}', customer_snapshot = '{{}}',
           customer_name = 'Sample Buyer', company_state_code = '27',
           place_of_supply_state_code = '29', tax_type = 'INTER', subtotal_paise = 100,
           discount_paise = 0, taxable_paise = 100, cgst_paise = 0, sgst_paise = 0,
           igst_paise = 18, total_tax_paise = 18, grand_total_paise = 118,
           total_advance_paise = 0, balance_due_paise = 118,
           finalized_at = '2030-04-01T04:30:00.000Z', is_final = 1 WHERE id = '{version}';
         UPDATE documents SET status = 'FINALIZED', fiscal_year = '2030-31',
           sequence_number = {sequence}, display_number = 'QTN/2030-31/00{sequence}'
           WHERE id = '{id}';"
    )
}

#[test]
fn pairing_needs_the_right_code_and_each_code_works_once() {
    let a = office("Office PC");
    let b = office("Shop Mac");
    let code = a.engine.pair_start().unwrap();
    let wrong = if code == "000000" { "111111" } else { "000000" };
    assert!(b.engine.pair_join(&a.address(), wrong).is_err());
    // The wrong attempt used up the code.
    assert!(b.engine.pair_join(&a.address(), &code).is_err());
    assert_eq!(b.count("SELECT count(*) FROM sync_peers"), 0);
    assert!(b.engine.pair_join(&a.address(), "12a456").is_err());
    pair(&a, &b);
    assert_eq!(
        b.text("SELECT name FROM sync_peers").as_deref(),
        Some("Office PC")
    );
}

#[test]
fn an_unpaired_computer_cannot_sync() {
    let (a, b) = paired();
    let stranger = office("Stranger");
    // The stranger knows B's address and public key but B never paired with it.
    stranger.exec(&format!(
        "INSERT INTO sync_peers (device_id, name, public_key, paired_at)
         VALUES ('{}', 'B', '{}', 'x')",
        b.engine.identity.device_id,
        hex(&b.engine.identity.public)
    ));
    assert!(stranger
        .engine
        .sync_with(&b.engine.identity.device_id, &b.address())
        .is_err());
    b.engine.unpair(&a.engine.identity.device_id).unwrap();
    assert!(a
        .engine
        .sync_with(&b.engine.identity.device_id, &b.address())
        .is_err());
}

#[test]
fn create_revise_trash_and_purge_travel_with_their_pdfs() {
    let (a, b) = paired();
    let doc = "01ARZ3NDEKTSV4RRFFQ69G5DA0";
    a.exec(&customer_sql(CUSTOMER, "Sample Buyer"));
    a.exec(&draft_sql(doc, CUSTOMER));
    sync(&a, &b);
    assert_eq!(b.count("SELECT count(*) FROM customers"), 1);
    assert_eq!(
        b.text(&format!("SELECT status FROM documents WHERE id = '{doc}'"))
            .as_deref(),
        Some("DRAFT")
    );

    // Finalize, then revise (a second version) on B; A receives both.
    b.exec(&finalize_sql(doc, 1));
    std::fs::write(
        b.root.join("generated/QTN_2030-31_001.pdf"),
        b"%PDF-1.7 sample",
    )
    .unwrap();
    sync(&b, &a);
    assert_eq!(
        a.text(&format!(
            "SELECT display_number FROM documents WHERE id = '{doc}'"
        ))
        .as_deref(),
        Some("QTN/2030-31/001")
    );
    assert_eq!(
        std::fs::read(a.root.join("generated/QTN_2030-31_001.pdf")).unwrap(),
        b"%PDF-1.7 sample"
    );
    let v2 = format!("{}W", &doc[..25]);
    let v1 = format!("{}V", &doc[..25]);
    b.exec(&format!(
        "INSERT INTO document_versions (id, document_id, version_no, document_date, notes,
           issuer_snapshot, customer_snapshot, customer_name, company_state_code,
           place_of_supply_state_code, tax_type, subtotal_paise, discount_paise, taxable_paise,
           cgst_paise, sgst_paise, igst_paise, total_tax_paise, grand_total_paise,
           total_advance_paise, balance_due_paise, finalized_at, is_final)
           VALUES ('{v2}', '{doc}', 2, '2030-04-02', 'Revised delivery', '{{}}', '{{}}',
           'Sample Buyer', '27', '29', 'INTER', 100, 0, 100, 0, 0, 18, 18, 118, 0, 118,
           '2030-04-02T04:30:00.000Z', 1);
         INSERT INTO audit_logs (id, action, entity_type, entity_id, old_value, new_value, summary)
           VALUES ('01ARZ3NDEKTSV4RRFFQ69G5AU0', 'document.revised', 'document', '{doc}',
           json_object('versionId', '{v1}'),
           json_object('versionId', '{v2}', 'customerId', '{CUSTOMER}'), 'Revised');
         UPDATE documents SET current_version_id = '{v2}' WHERE id = '{doc}';"
    ));
    sync(&a, &b);
    assert_eq!(
        a.text(&format!(
            "SELECT current_version_id FROM documents WHERE id = '{doc}'"
        )),
        Some(v2.clone())
    );
    assert_eq!(a.count("SELECT count(*) FROM document_versions"), 2);
    // The finalized version is still immutable on A.
    assert!(a
        .db()
        .execute(
            &format!(
                "UPDATE document_versions SET notes = 'x' WHERE id = '{}V'",
                &doc[..25]
            ),
            []
        )
        .is_err());

    // Trash on A, then purge; the PDF is removed on B too.
    a.exec(&format!(
        "INSERT INTO document_trash (document_id, trashed_at)
         VALUES ('{doc}', '2030-04-03T00:00:00.000Z');"
    ));
    sync(&a, &b);
    assert_eq!(b.count("SELECT count(*) FROM document_trash"), 1);
    a.exec(&format!(
        "INSERT INTO trash_purged (entity_type, entity_id, purged_at)
         VALUES ('document', '{doc}', '2030-04-04T00:00:00.000Z');"
    ));
    std::fs::remove_file(a.root.join("generated/QTN_2030-31_001.pdf")).unwrap();
    sync(&b, &a);
    assert_eq!(b.count("SELECT count(*) FROM trash_purged"), 1);
    assert!(!b.root.join("generated/QTN_2030-31_001.pdf").exists());
    // Restoring a purged document stays refused on B.
    assert!(b
        .db()
        .execute(
            &format!("DELETE FROM document_trash WHERE document_id = '{doc}'"),
            []
        )
        .is_err());
    assert_eq!(
        b.count("SELECT count(*) FROM sync_problems WHERE resolved_at IS NULL"),
        0
    );
}

#[test]
fn deletes_travel_as_tombstones() {
    let (a, b) = paired();
    let other = "01ARZ3NDEKTSV4RRFFQ69G5CD0";
    a.exec(&customer_sql(CUSTOMER, "Sample Buyer"));
    a.exec(&customer_sql(other, "Other Buyer"));
    sync(&a, &b);
    assert_eq!(b.count("SELECT count(*) FROM customers"), 2);
    b.exec(&format!("DELETE FROM customers WHERE id = '{other}'"));
    sync(&b, &a);
    assert_eq!(a.count("SELECT count(*) FROM customers"), 1);
    // Nothing echoes back.
    sync(&a, &b);
    assert_eq!(b.count("SELECT count(*) FROM customers"), 1);
}

#[test]
fn the_same_number_on_both_computers_keeps_both_and_is_flagged() {
    let (a, b) = paired();
    a.exec(&customer_sql(CUSTOMER, "Sample Buyer"));
    sync(&a, &b);
    let on_a = "01ARZ3NDEKTSV4RRFFQ69G5DA0";
    let on_b = "01ARZ3NDEKTSV4RRFFQ69G5DB0";
    a.exec(&draft_sql(on_a, CUSTOMER));
    a.exec(&finalize_sql(on_a, 1));
    b.exec(&draft_sql(on_b, CUSTOMER));
    b.exec(&finalize_sql(on_b, 1));
    sync(&a, &b);
    for office in [&a, &b] {
        assert_eq!(
            office.count("SELECT count(*) FROM documents WHERE display_number = 'QTN/2030-31/001'"),
            2
        );
        assert!(
            office.count("SELECT count(*) FROM sync_problems WHERE kind = 'duplicate_number'") >= 1
        );
    }
}

#[test]
fn draft_edits_on_both_sides_keep_the_loser_for_review() {
    let (a, b) = paired();
    let doc = "01ARZ3NDEKTSV4RRFFQ69G5DA0";
    let version = format!("{}V", &doc[..25]);
    a.exec(&customer_sql(CUSTOMER, "Sample Buyer"));
    a.exec(&draft_sql(doc, CUSTOMER));
    sync(&a, &b);
    a.exec(&format!(
        "UPDATE document_versions SET notes = 'From office' WHERE id = '{version}'"
    ));
    std::thread::sleep(Duration::from_millis(5));
    b.exec(&format!(
        "UPDATE document_versions SET notes = 'From shop' WHERE id = '{version}'"
    ));
    sync(&a, &b);
    let notes = format!("SELECT notes FROM document_versions WHERE id = '{version}'");
    // The later edit wins on both computers; the earlier one is kept for review.
    assert_eq!(a.text(&notes).as_deref(), Some("From shop"));
    assert_eq!(b.text(&notes).as_deref(), Some("From shop"));
    let kept = a.text(
        "SELECT kept_row FROM sync_conflicts WHERE status = 'REVIEW_REQUIRED'
         AND tbl = 'document_versions'",
    );
    assert!(kept.unwrap().contains("From office"));
    for conflict in a.engine.status().unwrap().conflicts {
        a.engine.resolve("conflict", conflict.id).unwrap();
    }
    assert!(a.engine.status().unwrap().conflicts.is_empty());
}

#[test]
fn a_dropped_connection_resumes_without_duplicates() {
    let (a, b) = paired();
    let mut sql = String::new();
    for i in 0..1000u32 {
        let id = format!("01ARZ3NDEKTSV4RRFFQ6{i:06}");
        sql.push_str(&customer_sql(&id, &format!("Sample Buyer {i}")));
    }
    b.exec(&sql);
    *b.engine.drop_after_batches.lock().unwrap() = Some(1);
    assert!(a
        .engine
        .sync_with(&b.engine.identity.device_id, &b.address())
        .is_err());
    let partial = a.count("SELECT count(*) FROM customers");
    assert!(partial > 0 && partial < 1000, "{partial}");
    *b.engine.drop_after_batches.lock().unwrap() = None;
    sync(&a, &b);
    assert_eq!(a.count("SELECT count(*) FROM customers"), 1000);
    assert_eq!(b.count("SELECT count(*) FROM customers"), 1000);
}

#[test]
fn sessions_and_ai_settings_never_leave_the_computer() {
    let (a, b) = paired();
    let user = "01ARZ3NDEKTSV4RRFFQ69G5UA0";
    let session = "f".repeat(64);
    a.exec(&format!(
        "INSERT INTO users (id, display_name, username, role, password_hash, session_hash)
           VALUES ('{user}', 'Sample Owner', 'sample.owner', 'OWNER', 'fake-hash', '{session}');
         INSERT INTO app_settings (key, value) VALUES ('ai.provider', '\"sample\"');
         INSERT INTO app_settings (key, value) VALUES ('ui.language', '\"mr\"');"
    ));
    sync(&a, &b);
    assert_eq!(
        b.text(&format!(
            "SELECT password_hash FROM users WHERE id = '{user}'"
        ))
        .as_deref(),
        Some("fake-hash")
    );
    assert_eq!(
        b.text(&format!(
            "SELECT session_hash FROM users WHERE id = '{user}'"
        )),
        None
    );
    assert_eq!(
        b.count("SELECT count(*) FROM app_settings WHERE key = 'ai.provider'"),
        0
    );
    assert_eq!(
        b.count("SELECT count(*) FROM app_settings WHERE key = 'ui.language'"),
        1
    );
}
