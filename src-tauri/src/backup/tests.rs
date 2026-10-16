use super::*;
use crate::database::migrations::MIGRATIONS;
use crate::filesystem::{ensure_directories, layout, RootSource};
use crate::startup::migrate_database;
use rusqlite::Connection;
use std::fs;

fn at(millis: u64) -> UtcTimestamp {
    UtcTimestamp::from_unix_millis(millis)
}

fn nid(n: u32) -> String {
    format!("01TESTBACKUP{n:014}")
}

struct Office {
    _temp: tempfile::TempDir,
    paths: AppPaths,
    outside: PathBuf,
}

fn office() -> Office {
    let temp = tempfile::tempdir().unwrap();
    let paths = layout(
        temp.path().join("root"),
        RootSource::Default,
        temp.path().join("logs"),
    );
    ensure_directories(&paths).unwrap();
    migrate_database(&paths, MIGRATIONS, || at(1_700_000_000_000)).unwrap();
    let outside = temp.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    Office {
        _temp: temp,
        paths,
        outside,
    }
}

fn exec(paths: &AppPaths, sql: &str) {
    let connection = open_connection(&paths.database_file).unwrap();
    connection.execute_batch(sql).unwrap();
}

fn query_string(paths: &AppPaths, sql: &str) -> String {
    let connection = open_connection(&paths.database_file).unwrap();
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn seed(office: &Office) {
    let customer = nid(1);
    let product = nid(2);
    let company = nid(16);
    let quotation = nid(5);
    let quotation_version = nid(6);
    let invoice = nid(8);
    let invoice_version = nid(9);
    let cancelled = nid(13);
    let cancelled_version = nid(14);
    let historical = nid(17);
    let source = office.outside.join("source.txt");
    fs::write(&source, b"external historical original").unwrap();
    fs::write(office.paths.root.join(".env"), b"not-a-real-credential").unwrap();
    fs::write(
        office.paths.data.join("sidecar.txt"),
        b"not-a-real-credential",
    )
    .unwrap();
    fs::write(
        office.paths.generated.join("QTN_2026-27_001.pdf"),
        b"%PDF-1.4\n%synthetic\n",
    )
    .unwrap();
    let sql = format!(
        "
        INSERT INTO companies (id, legal_name) VALUES ('{company}', 'Sample Engineering');
        INSERT INTO customers (id, name, name_normalized) VALUES ('{customer}', 'Sample Customer', 'sample customer');
        INSERT INTO products (id, canonical_name, name_normalized, hsn_sac, default_gst_rate_bp, unit, current_price_paise)
          VALUES ('{product}', 'NC Cutter', 'nc cutter', '0000', 1800, 'NOS', 90000000);
        INSERT INTO product_prices (id, product_id, price_paise, effective_at) VALUES
          ('{price_old}', '{product}', 85000000, '2025-01-01T00:00:00.000Z'),
          ('{price_new}', '{product}', 90000000, '2026-01-01T00:00:00.000Z');
        INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES
          ('QUOTATION', '2026-27', 3),
          ('TAX_INVOICE', '2026-27', 2);
        INSERT INTO documents (id, document_type, status, customer_id) VALUES
          ('{quotation}', 'QUOTATION', 'DRAFT', '{customer}'),
          ('{invoice}', 'TAX_INVOICE', 'DRAFT', '{customer}'),
          ('{cancelled}', 'QUOTATION', 'DRAFT', '{customer}');
        INSERT INTO document_versions (
          id, document_id, version_no, document_date, customer_name, tax_type, company_state_code,
          place_of_supply_state_code, issuer_snapshot, customer_snapshot, rounding_adjustment_paise,
          subtotal_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise,
          total_tax_paise, grand_total_paise, total_advance_paise, balance_due_paise
        ) VALUES
          ('{quotation_version}', '{quotation}', 1, '2026-08-10', 'Sample Customer', 'INTRA', '27', '27', '{{}}', '{{}}', 0, 90000000, 0, 90000000, 8100000, 8100000, 0, 16200000, 106200000, 0, 106200000),
          ('{invoice_version}', '{invoice}', 1, '2026-08-11', 'Sample Customer', 'INTRA', '27', '27', '{{}}', '{{}}', 0, 90000000, 0, 90000000, 8100000, 8100000, 0, 16200000, 106200000, 5000000, 101200000),
          ('{cancelled_version}', '{cancelled}', 1, '2026-08-12', 'Sample Customer', 'INTRA', '27', '27', '{{}}', '{{}}', 0, 90000000, 0, 90000000, 8100000, 8100000, 0, 16200000, 106200000, 0, 106200000);
        INSERT INTO document_lines (
          id, version_id, line_no, product_id, product_name, hsn_sac, unit, approved_price_paise,
          unit_price_paise, quantity_milli, discount_kind, gst_rate_bp, gross_paise, line_discount_paise,
          taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise
        ) VALUES
          ('{q_line}', '{quotation_version}', 1, '{product}', 'NC Cutter', '0000', 'NOS', 90000000, 90000000, 1000, 'NONE', 1800, 90000000, 0, 90000000, 8100000, 8100000, 0, 16200000, 106200000),
          ('{i_line}', '{invoice_version}', 1, '{product}', 'NC Cutter', '0000', 'NOS', 90000000, 90000000, 1000, 'NONE', 1800, 90000000, 0, 90000000, 8100000, 8100000, 0, 16200000, 106200000),
          ('{c_line}', '{cancelled_version}', 1, '{product}', 'NC Cutter', '0000', 'NOS', 90000000, 90000000, 1000, 'NONE', 1800, 90000000, 0, 90000000, 8100000, 8100000, 0, 16200000, 106200000);
        INSERT INTO document_advances (id, version_id, sort_order, received_on, amount_paise, reference)
          VALUES ('{advance}', '{invoice_version}', 1, '2026-08-01', 5000000, 'ADV-1');
        UPDATE document_versions SET is_final = 1, finalized_at = '2026-08-10T00:00:00.000Z'
          WHERE id IN ('{quotation_version}', '{invoice_version}', '{cancelled_version}');
        UPDATE documents SET status = 'FINALIZED', fiscal_year = '2026-27', sequence_number = 1,
          display_number = 'QTN/2026-27/001', current_version_id = '{quotation_version}' WHERE id = '{quotation}';
        UPDATE documents SET status = 'FINALIZED', fiscal_year = '2026-27', sequence_number = 1,
          display_number = 'INV/2026-27/001', current_version_id = '{invoice_version}' WHERE id = '{invoice}';
        UPDATE documents SET status = 'FINALIZED', fiscal_year = '2026-27', sequence_number = 2,
          display_number = 'QTN/2026-27/002', current_version_id = '{cancelled_version}' WHERE id = '{cancelled}';
        UPDATE documents SET status = 'CANCELLED', cancelled_at = '2026-08-13T00:00:00.000Z', cancellation_reason = 'Sample cancellation'
          WHERE id = '{cancelled}';
        INSERT INTO document_relations (id, source_document_id, target_document_id, kind)
          VALUES ('{relation}', '{quotation}', '{invoice}', 'CONVERTED_TO');
        INSERT INTO audit_logs (id, action, entity_type, entity_id, summary)
          VALUES ('{audit}', 'document.finalize', 'document', '{quotation}', 'Quotation finalized');
        INSERT INTO historical_documents (
          id, sha256, filename, source_path, size_bytes, modified_at, imported_at, media_type,
          classification, classification_confidence, status, document_number, document_date, reviewed_at
        ) VALUES (
          '{historical}', '{sha}', 'source.txt', '{source_path}', 29, '2026-08-01T00:00:00.000Z',
          '2026-08-02T00:00:00.000Z', 'text/plain', 'QUOTATION', 9800, 'VERIFIED', 'QTN-14', '2025-08-10',
          '2026-08-03T00:00:00.000Z'
        );
        INSERT INTO historical_document_bodies (document_id, body) VALUES ('{historical}', 'Sample historical text');
        INSERT INTO historical_document_fields (
          id, document_id, field_key, value, confidence, page, field_status, original_value
        ) VALUES (
          '{field}', '{historical}', 'unit_price', '8,00,000', 10000, 1, 'CORRECTED', '8,20,000'
        );
        INSERT INTO historical_document_links (id, document_id, entity_type, entity_id, linked_at) VALUES
          ('{link_customer}', '{historical}', 'customer', '{customer}', '2026-08-03T00:00:00.000Z'),
          ('{link_product}', '{historical}', 'product', '{product}', '2026-08-03T00:00:00.000Z');
        INSERT INTO historical_price_observations (
          id, document_id, product_label, product_id, observed_on, price_paise, confidence, evidence_status
        ) VALUES (
          '{observation}', '{historical}', 'NC Cutter', '{product}', '2025-08-10', 82000000, 9800, 'VERIFIED'
        );
        ",
        company = company,
        customer = customer,
        product = product,
        price_old = nid(3),
        price_new = nid(4),
        quotation = quotation,
        invoice = invoice,
        cancelled = cancelled,
        quotation_version = quotation_version,
        invoice_version = invoice_version,
        cancelled_version = cancelled_version,
        q_line = nid(7),
        i_line = nid(10),
        c_line = nid(15),
        advance = nid(11),
        relation = nid(12),
        audit = nid(23),
        historical = historical,
        sha = "ab".repeat(32),
        source_path = source.display(),
        field = nid(18),
        link_customer = nid(19),
        link_product = nid(20),
        observation = nid(21),
    );
    exec(&office.paths, &sql);
}

fn names(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                pending.push(entry.path());
            } else {
                found.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
    }
    found
}

#[test]
fn backup_then_destroy_then_restore_then_continue() {
    let office = office();
    seed(&office);
    let destination = office._temp.path().join("usb-drive");
    let report =
        create_backup(&office.paths, &destination, "0.1.0", at(1_700_000_111_042)).unwrap();
    assert_eq!(report.integrity, "ok");
    assert_eq!(report.schema_version, 15);
    assert!(report.file_count >= 2);
    let manifest: Manifest =
        serde_json::from_str(&fs::read_to_string(report.path.join("manifest.json")).unwrap())
            .unwrap();
    assert_eq!(manifest.format_version, 1);
    assert_eq!(manifest.application_version, "0.1.0");
    assert_eq!(manifest.completeness, "complete");
    assert!(!manifest.historical_source_files_included);
    assert!(manifest
        .historical_source_note
        .contains("does not contain the original files"));
    assert!(manifest.components.iter().any(|item| item == "database"));
    assert!(manifest.components.iter().any(|item| item == "generated"));
    assert_eq!(manifest.file_count, manifest.files.len() as u64);
    assert_eq!(
        manifest.total_bytes,
        manifest.files.iter().map(|file| file.bytes).sum::<u64>()
    );
    let listed = names(&report.path);
    assert!(listed.iter().any(|name| name == "QTN_2026-27_001.pdf"));
    assert!(listed
        .iter()
        .all(|name| name != "source.txt" && name != ".env" && name != "sidecar.txt"));
    let manifest_text = fs::read_to_string(report.path.join("manifest.json")).unwrap();
    assert!(!manifest_text.contains("not-a-real-credential"));
    assert!(destination.read_dir().unwrap().all(|entry| {
        !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(STAGING_PREFIX)
    }));

    exec(
        &office.paths,
        "UPDATE companies SET legal_name = 'Changed Engineering'",
    );
    fs::write(
        office.paths.generated.join("QTN_2026-27_001.pdf"),
        b"replaced",
    )
    .unwrap();
    let database = Database::open(&office.paths.database_file).unwrap();
    let restored = restore_backup(
        &database,
        &office.paths,
        &report.path,
        MIGRATIONS,
        at(1_700_000_222_000),
        false,
    )
    .unwrap();
    assert_eq!(restored.integrity, "ok");
    assert_eq!(restored.schema_version, 15);
    assert!(restored.migrated_from.is_none());
    assert!(restored.safety_backup.is_some());

    assert_eq!(
        query_string(&office.paths, "SELECT legal_name FROM companies"),
        "Sample Engineering"
    );
    assert_eq!(
        query_string(&office.paths, "SELECT name FROM customers"),
        "Sample Customer"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT CAST(current_price_paise AS TEXT) FROM products"
        ),
        "90000000"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT CAST(COUNT(*) AS TEXT) FROM product_prices"
        ),
        "2"
    );
    assert_eq!(query_string(&office.paths, "SELECT display_number FROM documents WHERE document_type = 'QUOTATION' AND sequence_number = 1"), "QTN/2026-27/001");
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT display_number FROM documents WHERE document_type = 'TAX_INVOICE'"
        ),
        "INV/2026-27/001"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT status FROM documents WHERE sequence_number = 2"
        ),
        "CANCELLED"
    );
    assert_eq!(query_string(&office.paths, "SELECT CAST(next_sequence AS TEXT) FROM document_sequences WHERE document_type = 'QUOTATION'"), "3");
    assert_eq!(
        query_string(&office.paths, "SELECT status FROM historical_documents"),
        "VERIFIED"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT original_value FROM historical_document_fields"
        ),
        "8,20,000"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT value FROM historical_document_fields"
        ),
        "8,00,000"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT CAST(COUNT(*) AS TEXT) FROM historical_document_links"
        ),
        "2"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT CAST(price_paise AS TEXT) FROM historical_price_observations"
        ),
        "82000000"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT summary FROM audit_logs WHERE action = 'document.finalize'"
        ),
        "Quotation finalized"
    );
    assert_eq!(query_string(&office.paths, "SELECT CAST(COUNT(*) AS TEXT) FROM audit_logs WHERE action = 'backup.restore_completed'"), "1");
    assert_eq!(
        fs::read(office.paths.generated.join("QTN_2026-27_001.pdf")).unwrap(),
        b"%PDF-1.4\n%synthetic\n"
    );
    let safety = restored.safety_backup.unwrap();
    let safety_db = Connection::open(safety.join("database").join("teknic.db")).unwrap();
    let changed: String = safety_db
        .query_row("SELECT legal_name FROM companies", [], |row| row.get(0))
        .unwrap();
    assert_eq!(changed, "Changed Engineering");

    let draft = nid(24);
    exec(&office.paths, &format!("INSERT INTO documents (id, document_type, status) VALUES ('{draft}', 'QUOTATION', 'DRAFT')"));
    assert_eq!(
        query_string(
            &office.paths,
            &format!("SELECT status FROM documents WHERE id = '{draft}'")
        ),
        "DRAFT"
    );
    let reuse = open_connection(&office.paths.database_file).unwrap();
    let rewound = reuse.execute(
        "UPDATE document_sequences SET next_sequence = 1 WHERE document_type = 'QUOTATION'",
        [],
    );
    assert!(rewound.is_err());
    let duplicate = reuse.execute(
        "INSERT INTO documents (id, document_type, status, customer_id, fiscal_year, sequence_number, display_number)
         VALUES ('01TESTBACKUP00000000000025', 'QUOTATION', 'FINALIZED', ?1, '2026-27', 1, 'QTN/2026-27/001')",
        [&nid(1)],
    );
    assert!(duplicate.is_err());
}

#[test]
fn a_failed_restore_puts_the_safety_copy_back() {
    let office = office();
    seed(&office);
    let destination = office._temp.path().join("usb-drive");
    let report =
        create_backup(&office.paths, &destination, "0.1.0", at(1_700_000_333_000)).unwrap();
    exec(
        &office.paths,
        "UPDATE companies SET legal_name = 'Changed Engineering'",
    );
    let database = Database::open(&office.paths.database_file).unwrap();
    let error = restore_backup(
        &database,
        &office.paths,
        &report.path,
        MIGRATIONS,
        at(1_700_000_444_000),
        true,
    )
    .unwrap_err();
    assert!(error.to_string().contains("backup.failed"));
    assert_eq!(
        query_string(&office.paths, "SELECT legal_name FROM companies"),
        "Changed Engineering"
    );
    assert_eq!(
        fs::read(office.paths.generated.join("QTN_2026-27_001.pdf")).unwrap(),
        b"%PDF-1.4\n%synthetic\n"
    );
    let count: String = query_string(
        &office.paths,
        "SELECT CAST(COUNT(*) AS TEXT) FROM audit_logs WHERE action = 'backup.restore_failed'",
    );
    assert_eq!(count, "1");
}

#[test]
fn rejects_a_modified_incomplete_or_future_backup_without_touching_live_data() {
    let office = office();
    seed(&office);
    let destination = office._temp.path().join("usb-drive");
    let report =
        create_backup(&office.paths, &destination, "0.1.0", at(1_700_000_555_000)).unwrap();
    let pdf = report.path.join("generated").join("QTN_2026-27_001.pdf");
    let original = fs::read(&pdf).unwrap();
    let mut flipped = original.clone();
    flipped[0] ^= 0xff;
    fs::write(&pdf, &flipped).unwrap();
    let database = Database::open(&office.paths.database_file).unwrap();
    assert!(restore_backup(
        &database,
        &office.paths,
        &report.path,
        MIGRATIONS,
        at(1_700_000_666_000),
        false
    )
    .is_err());
    assert_eq!(
        query_string(&office.paths, "SELECT legal_name FROM companies"),
        "Sample Engineering"
    );
    fs::write(&pdf, &original).unwrap();

    fs::remove_file(&pdf).unwrap();
    assert!(inspect_backup(&report.path, 8)
        .unwrap_err()
        .to_string()
        .contains("backup.incomplete"));
    fs::write(&pdf, &original).unwrap();

    let mut manifest: Manifest =
        serde_json::from_str(&fs::read_to_string(report.path.join("manifest.json")).unwrap())
            .unwrap();
    manifest.completeness = "partial".into();
    fs::write(
        report.path.join("manifest.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();
    assert!(inspect_backup(&report.path, 8)
        .unwrap_err()
        .to_string()
        .contains("backup.incomplete"));
    manifest.completeness = "complete".into();
    manifest.format_version = 2;
    fs::write(
        report.path.join("manifest.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();
    assert!(inspect_backup(&report.path, 8)
        .unwrap_err()
        .to_string()
        .contains("backup.incompatible"));

    manifest.format_version = 1;
    fs::write(
        report.path.join("manifest.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();
    let backup_db = report.path.join("database").join("teknic.db");
    let connection = Connection::open(&backup_db).unwrap();
    connection.execute("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (99, 'future', 'x', '2026-01-01T00:00:00.000Z')", []).unwrap();
    connection
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    drop(connection);
    discard_sidecars(&backup_db).unwrap();
    let bytes = fs::metadata(&backup_db).unwrap().len();
    let digest = sha256_file(&backup_db).unwrap();
    manifest.schema_version = 99;
    manifest.database_sha256 = digest.clone();
    for file in &mut manifest.files {
        if file.path == "database/teknic.db" {
            file.sha256 = digest.clone();
            file.bytes = bytes;
        }
    }
    manifest.total_bytes = manifest.files.iter().map(|file| file.bytes).sum();
    fs::write(
        report.path.join("manifest.json"),
        serde_json::to_vec_pretty(&manifest).unwrap(),
    )
    .unwrap();
    let error = inspect_backup(&report.path, 8).unwrap_err();
    assert!(error.to_string().contains("backup.incompatible"), "{error}");
    assert_eq!(
        query_string(&office.paths, "SELECT legal_name FROM companies"),
        "Sample Engineering"
    );
}

#[test]
fn refuses_a_destination_inside_the_live_tree_or_inside_a_backup() {
    let office = office();
    seed(&office);
    let error = create_backup(
        &office.paths,
        &office.paths.generated,
        "0.1.0",
        at(1_700_000_777_000),
    )
    .unwrap_err();
    assert!(error.to_string().contains("backup.destination"));
    assert!(names(&office.paths.generated)
        .iter()
        .all(|name| !name.starts_with("TEKNIC-OS-BACKUP") && !name.starts_with(STAGING_PREFIX)));
    let relative = PathBuf::from("relative-folder");
    assert!(create_backup(&office.paths, &relative, "0.1.0", at(1_700_000_888_000)).is_err());

    let destination = office._temp.path().join("usb-drive");
    let report =
        create_backup(&office.paths, &destination, "0.1.0", at(1_700_000_999_000)).unwrap();
    let nested =
        create_backup(&office.paths, &report.path, "0.1.0", at(1_700_001_000_000)).unwrap_err();
    assert!(nested.to_string().contains("backup.destination"));
}

#[test]
fn an_older_backup_is_migrated_after_restore() {
    let temp = tempfile::tempdir().unwrap();
    let old_paths = layout(
        temp.path().join("old"),
        RootSource::Default,
        temp.path().join("old-logs"),
    );
    ensure_directories(&old_paths).unwrap();
    migrate_database(&old_paths, &MIGRATIONS[..1], || at(1_600_000_000_000)).unwrap();
    let destination = temp.path().join("usb-drive");
    let report = create_backup(&old_paths, &destination, "0.1.0", at(1_600_000_100_000)).unwrap();
    assert_eq!(report.schema_version, 1);

    let current = layout(
        temp.path().join("current"),
        RootSource::Default,
        temp.path().join("current-logs"),
    );
    ensure_directories(&current).unwrap();
    migrate_database(&current, MIGRATIONS, || at(1_700_000_000_000)).unwrap();
    exec_on(
        &current,
        "INSERT INTO companies (id, legal_name) VALUES ('01TESTBACKUP00000000000016', 'Keep Me')",
    );
    let database = Database::open(&current.database_file).unwrap();
    let restored = restore_backup(
        &database,
        &current,
        &report.path,
        MIGRATIONS,
        at(1_700_000_200_000),
        false,
    )
    .unwrap();
    assert_eq!(restored.migrated_from, Some(1));
    assert_eq!(restored.schema_version, 15);
    let connection = open_connection(&current.database_file).unwrap();
    let companies: i64 = connection
        .query_row("SELECT COUNT(*) FROM companies", [], |row| row.get(0))
        .unwrap();
    assert_eq!(companies, 0);
    let version: i64 = connection
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(version, 15);
}

#[test]
fn a_renumbered_trashed_document_and_its_counter_survive_backup_and_restore() {
    let office = office();
    seed(&office);
    let quotation = nid(5);
    exec(
        &office.paths,
        &format!(
            "INSERT INTO document_trash (document_id, trashed_at) VALUES ('{quotation}', '2026-09-01T00:00:00.000Z');
             INSERT INTO audit_logs (id, action, entity_type, entity_id, old_value, new_value, summary)
               VALUES ('{audit}', 'document.renumbered', 'document', '{quotation}',
                 '{{\"displayNumber\":\"QTN/2026-27/001\"}}',
                 '{{\"displayNumber\":\"QTN/2026-27/007\",\"sequence\":7}}', 'Renumbered');
             UPDATE documents SET sequence_number = 7, display_number = 'QTN/2026-27/007' WHERE id = '{quotation}';
             INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES ('QUOTATION', '2026-27', 8)
               ON CONFLICT (document_type, fiscal_year) DO UPDATE SET next_sequence = 8;",
            audit = nid(30),
        ),
    );
    let destination = office._temp.path().join("usb-drive");
    let report =
        create_backup(&office.paths, &destination, "0.1.0", at(1_700_000_111_042)).unwrap();
    exec(
        &office.paths,
        "UPDATE companies SET legal_name = 'Changed Engineering'",
    );

    let database = Database::open(&office.paths.database_file).unwrap();
    restore_backup(
        &database,
        &office.paths,
        &report.path,
        MIGRATIONS,
        at(1_700_000_222_000),
        false,
    )
    .unwrap();
    assert_eq!(
        query_string(
            &office.paths,
            &format!("SELECT display_number FROM documents WHERE id = '{quotation}'")
        ),
        "QTN/2026-27/007"
    );
    assert_eq!(
        query_string(
            &office.paths,
            &format!("SELECT CAST(count(*) AS TEXT) FROM document_trash WHERE document_id = '{quotation}'")
        ),
        "1"
    );
    assert_eq!(
        query_string(&office.paths, "SELECT CAST(next_sequence AS TEXT) FROM document_sequences WHERE document_type = 'QUOTATION'"),
        "8"
    );
    assert_eq!(
        query_string(
            &office.paths,
            "SELECT CAST(count(*) AS TEXT) FROM audit_logs WHERE action = 'document.renumbered'"
        ),
        "1"
    );
    // The restored database still enforces the rules: no unaudited renumber, no counter decrease.
    let connection = open_connection(&office.paths.database_file).unwrap();
    assert!(connection
        .execute(
            &format!("UPDATE documents SET sequence_number = 9, display_number = 'QTN/2026-27/009' WHERE id = '{quotation}'"),
            []
        )
        .is_err());
    assert!(connection
        .execute("UPDATE document_sequences SET next_sequence = 1", [])
        .is_err());
}

fn exec_on(paths: &AppPaths, sql: &str) {
    open_connection(&paths.database_file)
        .unwrap()
        .execute_batch(sql)
        .unwrap();
}

#[test]
fn customer_folder_exports_follow_the_document_and_survive_a_restore() {
    use crate::filesystem::customers::export_document;
    let office = office();
    seed(&office);
    let connection = open_connection(&office.paths.database_file).unwrap();
    let generated = office.paths.generated.join("QTN_2026-27_001.pdf");
    let quotation = export_document(
        &connection,
        &office.paths.customers,
        &nid(5),
        "QTN/2026-27/001",
        &generated,
        "QTN_2026-27_001.pdf",
    )
    .unwrap();
    let folder = office
        .paths
        .customers
        .join(format!("Sample Customer - {}", nid(1)));
    assert_eq!(
        quotation,
        folder.join("Quotations").join("QTN_2026-27_001.pdf")
    );

    fs::write(
        office.paths.generated.join("INV_2026-27_001.pdf"),
        b"%PDF- invoice",
    )
    .unwrap();
    let invoice = export_document(
        &connection,
        &office.paths.customers,
        &nid(8),
        "INV/2026-27/001",
        &office.paths.generated.join("INV_2026-27_001.pdf"),
        "INV_2026-27_001.pdf",
    )
    .unwrap();
    assert_eq!(
        invoice,
        folder.join("Tax Invoices").join("INV_2026-27_001.pdf")
    );
    assert!(folder.join("Proforma Invoices").is_dir());

    fs::write(
        office.paths.generated.join("QTN_2026-27_002-cancelled.pdf"),
        b"%PDF- cancelled",
    )
    .unwrap();
    let cancelled = export_document(
        &connection,
        &office.paths.customers,
        &nid(13),
        "QTN/2026-27/002",
        &office.paths.generated.join("QTN_2026-27_002-cancelled.pdf"),
        "QTN_2026-27_002-cancelled.pdf",
    )
    .unwrap();
    assert_eq!(
        cancelled,
        folder
            .join("Quotations")
            .join("QTN_2026-27_002-cancelled.pdf")
    );

    // A number that is not the stored one, or a draft, is refused and nothing is written.
    assert!(export_document(
        &connection,
        &office.paths.customers,
        &nid(5),
        "QTN/2026-27/999",
        &generated,
        "QTN_x.pdf"
    )
    .is_err());
    exec(
        &office.paths,
        &format!("INSERT INTO documents (id, document_type, customer_id) VALUES ('{}', 'QUOTATION', '{}')", nid(30), nid(1)),
    );
    assert!(export_document(
        &connection,
        &office.paths.customers,
        &nid(30),
        "QTN/2026-27/001",
        &generated,
        "QTN_y.pdf"
    )
    .is_err());
    assert!(!folder.join("Quotations").join("QTN_x.pdf").exists());

    // A renamed customer keeps the folder; earlier copies stay where they were.
    exec(
        &office.paths,
        &format!(
            "UPDATE customers SET name = 'Sample Customer Renamed' WHERE id = '{}'",
            nid(1)
        ),
    );
    let again = export_document(
        &connection,
        &office.paths.customers,
        &nid(5),
        "QTN/2026-27/001",
        &generated,
        "QTN_2026-27_001.pdf",
    )
    .unwrap();
    assert_eq!(again, quotation);
    drop(connection);

    // Restore replaces the database and generated/, and leaves the customer folders alone.
    let destination = office._temp.path().join("usb-drive");
    let report =
        create_backup(&office.paths, &destination, "0.1.0", at(1_700_000_111_042)).unwrap();
    let database = Database::open(&office.paths.database_file).unwrap();
    restore_backup(
        &database,
        &office.paths,
        &report.path,
        MIGRATIONS,
        at(1_700_000_222_000),
        false,
    )
    .unwrap();
    assert_eq!(fs::read(&invoice).unwrap(), b"%PDF- invoice");
    assert!(quotation.is_file());
    let connection = open_connection(&office.paths.database_file).unwrap();
    assert_eq!(
        export_document(
            &connection,
            &office.paths.customers,
            &nid(5),
            "QTN/2026-27/001",
            &generated,
            "QTN_2026-27_001.pdf"
        )
        .unwrap(),
        quotation
    );
    assert!(validate_destination(&office.paths, &office.paths.customers.join("backup")).is_err());
}

/// A file shaped like a TEKNIC OS PDF of `number` (creator and title in its XMP metadata).
fn teknic_pdf(number: &str, extra: &str) -> Vec<u8> {
    format!(
        "%PDF-1.7\n<xmp:CreatorTool>TEKNIC OS</xmp:CreatorTool><rdf:li xml:lang=\"x-default\">QUOTATION {number}</rdf:li>{extra}"
    )
    .into_bytes()
}

fn audit_count(paths: &AppPaths) -> i64 {
    open_connection(&paths.database_file)
        .unwrap()
        .query_row("SELECT count(*) FROM audit_logs", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn trash_removes_only_the_record_s_own_pdfs_and_a_restore_brings_them_back() {
    use crate::filesystem::customers::customer_folder;
    use crate::filesystem::trash_files::{
        remove_customer_files, remove_document_files, restore_customer_files,
    };
    let office = office();
    seed(&office);
    let paths = &office.paths;
    let folder = customer_folder(&paths.customers, &nid(1), "Sample Customer").unwrap();
    let quotations = folder.join("Quotations");
    let invoices = folder.join("Tax Invoices");
    let put = |path: PathBuf, bytes: &[u8]| {
        fs::write(&path, bytes).unwrap();
        path
    };
    let q_generated = put(
        paths.generated.join("QTN_2026-27_001.pdf"),
        &teknic_pdf("QTN/2026-27/001", ""),
    );
    let q_generated_mr = put(
        paths.generated.join("QTN_2026-27_001-mr.pdf"),
        &teknic_pdf("QTN/2026-27/001", "mr"),
    );
    let q_copy = put(
        quotations.join("QTN_2026-27_001.pdf"),
        &teknic_pdf("QTN/2026-27/001", ""),
    );
    let q_older_copy = put(
        quotations.join("QTN_2026-27_001 (2).pdf"),
        &teknic_pdf("QTN/2026-27/001", "older layout"),
    );
    let user_note = put(quotations.join("QTN_2026-27_001 notes.pdf"), b"%PDF- mine");
    let lookalike = put(
        quotations.join("QTN_2026-27_001 (3).pdf"),
        b"%PDF- not ours",
    );
    let i_generated = put(
        paths.generated.join("INV_2026-27_001.pdf"),
        &teknic_pdf("INV/2026-27/001", ""),
    );
    let i_copy = put(
        invoices.join("INV_2026-27_001.pdf"),
        &teknic_pdf("INV/2026-27/001", ""),
    );
    // Another customer with the same name, holding a file with the same name and number.
    exec(
        paths,
        &format!(
            "INSERT INTO customers (id, name, name_normalized) VALUES ('{}', 'Sample Customer', 'sample customer')",
            nid(40)
        ),
    );
    let twin = customer_folder(&paths.customers, &nid(40), "Sample Customer").unwrap();
    let twin_file = put(
        twin.join("Quotations").join("QTN_2026-27_001.pdf"),
        &teknic_pdf("QTN/2026-27/001", ""),
    );
    let historical_source = office.outside.join("source.txt");
    let backup = create_backup(
        paths,
        &office._temp.path().join("usb-drive"),
        "0.1.0",
        at(1_700_000_111_042),
    )
    .unwrap();
    let audits = audit_count(paths);
    let connection = open_connection(&paths.database_file).unwrap();

    // Not in Trash: refused, nothing removed.
    assert!(remove_document_files(&connection, paths, &nid(5)).is_err());
    assert!(q_generated.is_file() && q_copy.is_file());

    exec(
        paths,
        &format!(
            "INSERT INTO document_trash (document_id, trashed_at) VALUES ('{}', 'now')",
            nid(5)
        ),
    );
    let removed = remove_document_files(&connection, paths, &nid(5)).unwrap();
    let sep = std::path::MAIN_SEPARATOR;
    let folder_name = format!("Sample Customer - {}", nid(1));
    assert_eq!(
        removed,
        vec![
            format!("generated{sep}QTN_2026-27_001-mr.pdf"),
            format!("generated{sep}QTN_2026-27_001.pdf"),
            format!("Customers{sep}{folder_name}{sep}Quotations{sep}QTN_2026-27_001 (2).pdf"),
            format!("Customers{sep}{folder_name}{sep}Quotations{sep}QTN_2026-27_001.pdf"),
        ]
    );
    for gone in [&q_generated, &q_generated_mr, &q_copy, &q_older_copy] {
        assert!(!gone.exists(), "{}", gone.display());
    }
    for kept in [
        &user_note,
        &lookalike,
        &i_generated,
        &i_copy,
        &twin_file,
        &historical_source,
    ] {
        assert!(kept.is_file(), "{}", kept.display());
    }
    assert!(quotations.is_dir(), "an active customer keeps its folders");
    assert!(backup.path.join("manifest.json").is_file());
    assert_eq!(audit_count(paths), audits);
    assert_eq!(
        query_string(
            paths,
            &format!("SELECT status FROM documents WHERE id = '{}'", nid(5))
        ),
        "FINALIZED"
    );
    // Running it again finds nothing left to remove.
    assert!(remove_document_files(&connection, paths, &nid(5))
        .unwrap()
        .is_empty());

    // A cancelled document: its earlier and its cancelled PDF both go.
    let c_before = put(
        quotations.join("QTN_2026-27_002.pdf"),
        &teknic_pdf("QTN/2026-27/002", ""),
    );
    let c_cancelled = put(
        paths.generated.join("QTN_2026-27_002-cancelled.pdf"),
        &teknic_pdf("QTN/2026-27/002", ""),
    );
    exec(
        paths,
        &format!(
            "INSERT INTO document_trash (document_id, trashed_at) VALUES ('{}', 'now')",
            nid(13)
        ),
    );
    assert_eq!(
        remove_document_files(&connection, paths, &nid(13))
            .unwrap()
            .len(),
        2
    );
    assert!(!c_before.exists() && !c_cancelled.exists());
    assert!(i_copy.is_file());

    // Customer Trash: refused while active; then only this customer's TEKNIC OS files go, and
    // the folder stays while a file TEKNIC OS did not write is in it.
    assert!(remove_customer_files(&connection, paths, &nid(1)).is_err());
    exec(
        paths,
        &format!(
            "INSERT INTO customer_trash (customer_id, trashed_at) VALUES ('{}', 'now')",
            nid(1)
        ),
    );
    let result = remove_customer_files(&connection, paths, &nid(1)).unwrap();
    assert_eq!(
        result.removed,
        vec![format!(
            "Customers{sep}{folder_name}{sep}Tax Invoices{sep}INV_2026-27_001.pdf"
        )]
    );
    assert_eq!(result.kept.len(), 2);
    assert!(!i_copy.exists());
    assert!(
        i_generated.is_file(),
        "the active invoice keeps its canonical PDF"
    );
    assert!(user_note.is_file() && lookalike.is_file());
    assert!(!invoices.exists() && quotations.is_dir());
    assert!(twin_file.is_file());
    fs::remove_file(&user_note).unwrap();
    fs::remove_file(&lookalike).unwrap();
    assert!(remove_customer_files(&connection, paths, &nid(1))
        .unwrap()
        .kept
        .is_empty());
    assert!(!folder.exists(), "an empty customer folder is removed");
    assert!(twin_file.is_file() && historical_source.is_file());
    assert!(backup.path.join("manifest.json").is_file());

    // Restoring the customer recreates its folder with the active documents' PDFs.
    assert!(restore_customer_files(&connection, paths, &nid(1)).is_err());
    exec(
        paths,
        &format!(
            "DELETE FROM customer_trash WHERE customer_id = '{}'",
            nid(1)
        ),
    );
    let copied = restore_customer_files(&connection, paths, &nid(1)).unwrap();
    assert_eq!(
        copied,
        vec![format!(
            "Customers{sep}{folder_name}{sep}Tax Invoices{sep}INV_2026-27_001.pdf"
        )]
    );
    assert_eq!(
        fs::read(folder.join("Tax Invoices").join("INV_2026-27_001.pdf")).unwrap(),
        teknic_pdf("INV/2026-27/001", "")
    );
    drop(connection);

    // A backup taken now keeps the Trash state; restoring it does not bring removed files back.
    let after = create_backup(
        paths,
        &office._temp.path().join("usb-later"),
        "0.1.0",
        at(1_700_000_333_000),
    )
    .unwrap();
    let database = Database::open(&paths.database_file).unwrap();
    restore_backup(
        &database,
        paths,
        &after.path,
        MIGRATIONS,
        at(1_700_000_444_000),
        false,
    )
    .unwrap();
    assert_eq!(
        query_string(
            paths,
            &format!(
                "SELECT count(*) || '' FROM document_trash WHERE document_id IN ('{}', '{}')",
                nid(5),
                nid(13)
            )
        ),
        "2"
    );
    assert!(!q_generated.exists());
    assert!(i_generated.is_file());
}

#[test]
fn a_pdf_name_another_active_document_uses_is_kept() {
    use crate::filesystem::trash_files::remove_document_files;
    let office = office();
    seed(&office);
    let paths = &office.paths;
    let shared = paths.generated.join("QTN_2026-27_001.pdf");
    fs::write(&shared, teknic_pdf("QTN/2026-27/001", "")).unwrap();
    // A proforma whose number gives the same file name (same prefix configured for two types).
    exec(
        paths,
        &format!(
            "INSERT INTO documents (id, document_type, customer_id) VALUES ('{id}', 'PROFORMA_INVOICE', '{c}');
             INSERT INTO document_versions (id, document_id, version_no, document_date, customer_name, tax_type,
               company_state_code, place_of_supply_state_code, issuer_snapshot, customer_snapshot, rounding_adjustment_paise,
               subtotal_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_tax_paise,
               grand_total_paise, total_advance_paise, balance_due_paise, is_final, finalized_at)
             VALUES ('{v}', '{id}', 1, '2026-08-10', 'Sample Customer', 'INTRA', '27', '27', '{{}}', '{{}}', 0,
               1, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1, '2026-08-10T00:00:00.000Z');
             UPDATE documents SET status = 'FINALIZED', fiscal_year = '2026-27', sequence_number = 1,
               display_number = 'QTN 2026-27 001', current_version_id = '{v}' WHERE id = '{id}';
             INSERT INTO document_trash (document_id, trashed_at) VALUES ('{q}', 'now');",
            id = nid(41),
            v = nid(42),
            c = nid(1),
            q = nid(5),
        ),
    );
    let connection = open_connection(&paths.database_file).unwrap();
    assert!(remove_document_files(&connection, paths, &nid(5))
        .unwrap()
        .is_empty());
    assert!(shared.is_file());
}

#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_removed_is_reported_and_the_record_stays_in_trash() {
    use crate::filesystem::trash_files::remove_document_files;
    use std::os::unix::fs::PermissionsExt;
    let office = office();
    seed(&office);
    let paths = &office.paths;
    let file = paths.generated.join("QTN_2026-27_001.pdf");
    fs::write(&file, teknic_pdf("QTN/2026-27/001", "")).unwrap();
    exec(
        paths,
        &format!(
            "INSERT INTO document_trash (document_id, trashed_at) VALUES ('{}', 'now')",
            nid(5)
        ),
    );
    fs::set_permissions(&paths.generated, fs::Permissions::from_mode(0o555)).unwrap();
    let connection = open_connection(&paths.database_file).unwrap();
    let error = remove_document_files(&connection, paths, &nid(5))
        .unwrap_err()
        .to_string();
    fs::set_permissions(&paths.generated, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(error.contains("could not remove 1 file(s)"), "{error}");
    assert!(error.contains("QTN_2026-27_001.pdf"), "{error}");
    assert!(file.is_file());
    assert_eq!(
        query_string(
            paths,
            &format!(
                "SELECT d.status || ':' || count(t.document_id) FROM documents d
                 LEFT JOIN document_trash t ON t.document_id = d.id WHERE d.id = '{}'",
                nid(5)
            )
        ),
        "FINALIZED:1"
    );
    assert_eq!(
        remove_document_files(&connection, paths, &nid(5))
            .unwrap()
            .len(),
        1
    );
}
