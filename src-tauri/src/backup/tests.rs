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
    assert_eq!(report.schema_version, 12);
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
    assert_eq!(restored.schema_version, 12);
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
    assert_eq!(restored.schema_version, 12);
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
    assert_eq!(version, 12);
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
