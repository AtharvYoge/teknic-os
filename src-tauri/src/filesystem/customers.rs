//! Customer-wise copies of finalized document PDFs.
//!
//! <root>/Customers/<Customer name> - <customer id>/
//!   Quotations/  Proforma Invoices/  Tax Invoices/
//!   Spiral Machinery/  Quotations/  Proforma Invoices/  Tax Invoices/
//!   Slicer Machinery/  Quotations/  Proforma Invoices/  Tax Invoices/
//!
//! Documents in the Spiral Machinery layout go to their own type folders under `Spiral Machinery/`,
//! and documents in the Slicer layout, which mirrors it, under `Slicer Machinery/`.
//!
//! The customer id (the database ULID) is the folder's identity; the name is only a label, taken
//! when the folder is first created. A renamed customer keeps its folder, so earlier PDFs stay
//! together. The canonical PDF stays under `generated/`; this is an organised copy, and the
//! database stays the record. Nothing here deletes, renames or overwrites an existing file, except
//! for a revised document: its new PDF replaces its own copy, and when the revision changed the
//! customer or the layout, its copy in the old folder is removed (`remove_moved_copies`).
//! Every path is built here from database values: the webview never names a folder.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};

use crate::error::{HostError, HostResult};
use crate::filesystem::trash_files::remove_moved_copies;

pub const CUSTOMERS_FOLDER: &str = "Customers";
/// Holds the type folders of documents in the Spiral Machinery layout.
pub const SPIRAL_FOLDER: &str = "Spiral Machinery";
/// Holds the type folders of documents in the Slicer layout (a mirror of Spiral Machinery).
pub const SLICER_FOLDER: &str = "Slicer Machinery";
/// Every machine-layout folder inside a customer folder.
pub const MACHINE_FOLDERS: [&str; 2] = [SPIRAL_FOLDER, SLICER_FOLDER];
/// SQL: the layout of the current version of document `d`: STANDARD, SPIRAL or SLICER.
/// The Slicer layout is the Spiral details with `"machine":"SLICER"`.
pub const LAYOUT_SQL: &str = "ifnull((SELECT CASE WHEN v.spiral IS NULL THEN 'STANDARD'
    WHEN json_extract(v.spiral, '$.machine') = 'SLICER' THEN 'SLICER' ELSE 'SPIRAL' END
    FROM document_versions v WHERE v.id = d.current_version_id), 'STANDARD')";
pub const TYPE_FOLDERS: [(&str, &str); 3] = [
    ("QUOTATION", "Quotations"),
    ("PROFORMA_INVOICE", "Proforma Invoices"),
    ("TAX_INVOICE", "Tax Invoices"),
];
const MAX_LABEL_CHARS: usize = 60;
const FALLBACK_LABEL: &str = "Customer";
/// Copies named `X (2).pdf` … before giving up. Each one means a different file already had the name.
const MAX_NAME_ATTEMPTS: u32 = 100;
const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn refuse(detail: impl Into<String>) -> HostError {
    HostError::invalid_argument(format!("customerFolder: {}", detail.into()))
}

/// A database ULID: 26 characters of Crockford base32. Anything else is refused before any path is built.
pub fn checked_customer_id(id: &str) -> HostResult<&str> {
    if id.len() == 26
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_uppercase())
    {
        Ok(id)
    } else {
        Err(refuse("invalid customer id"))
    }
}

pub fn type_folder(document_type: &str) -> HostResult<&'static str> {
    TYPE_FOLDERS
        .iter()
        .find(|(kind, _)| *kind == document_type)
        .map(|(_, folder)| *folder)
        .ok_or_else(|| refuse(format!("unknown document type {document_type}")))
}

/// The folder of a document type in a customer folder; Spiral and Slicer documents have their own.
pub fn document_dir(folder: &Path, document_type: &str, layout: &str) -> HostResult<PathBuf> {
    let base = match layout {
        "STANDARD" => folder.to_path_buf(),
        "SPIRAL" => folder.join(SPIRAL_FOLDER),
        "SLICER" => folder.join(SLICER_FOLDER),
        other => return Err(refuse(format!("unknown layout {other}"))),
    };
    Ok(base.join(type_folder(document_type)?))
}

/// The customer name as a Windows-safe folder label: no path separators or reserved characters,
/// no leading or trailing dots and spaces, not a reserved device name, at most 60 characters.
pub fn folder_label(name: &str) -> String {
    let mut label = String::new();
    for c in name.chars() {
        let c = if c.is_control()
            || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        {
            '_'
        } else {
            c
        };
        if c.is_whitespace() {
            if !label.is_empty() && !label.ends_with(' ') {
                label.push(' ');
            }
        } else {
            label.push(c);
        }
    }
    let label: String = label.chars().take(MAX_LABEL_CHARS).collect();
    let label = label.trim_matches(|c: char| c == '.' || c == ' ');
    if label.is_empty() {
        return FALLBACK_LABEL.to_owned();
    }
    let stem = label
        .split('.')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_uppercase();
    if RESERVED_NAMES.contains(&stem.as_str()) {
        format!("_{label}")
    } else {
        label.to_owned()
    }
}

/// The customer's folder: the existing one whose name ends with ` - <id>`, else a new one named
/// after the current customer name. The three document-type folders are created inside it.
pub fn customer_folder(customers_root: &Path, id: &str, name: &str) -> HostResult<PathBuf> {
    let id = checked_customer_id(id)?;
    fs::create_dir_all(customers_root)?;
    let suffix = format!(" - {id}");
    let mut existing: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(customers_root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        if entry.file_name().to_string_lossy().ends_with(&suffix) {
            existing.push(entry.path());
        }
    }
    existing.sort();
    let folder = match existing.into_iter().next() {
        Some(folder) => folder,
        None => customers_root.join(format!("{}{suffix}", folder_label(name))),
    };
    for (_, sub) in TYPE_FOLDERS {
        fs::create_dir_all(folder.join(sub))?;
    }
    Ok(folder)
}

/// Writes `source` into `folder` as `name`, replacing the file there. Used only for a revised
/// document, whose PDF takes the place of the one it revises. The copy is read back and compared.
pub fn replace_copy(source: &Path, folder: &Path, name: &str) -> HostResult<PathBuf> {
    let bytes = fs::read(source)?;
    fs::create_dir_all(folder)?;
    let target = folder.join(name);
    let partial = folder.join(format!(".{name}.partial"));
    fs::write(&partial, &bytes)?;
    fs::rename(&partial, &target)?;
    if fs::read(&target)? != bytes {
        return Err(refuse("the copied PDF did not match the generated PDF"));
    }
    Ok(target)
}

/// Copies `source` into `folder` as `name`. Identical bytes already there: nothing is written.
/// A different file with that name is kept and the copy becomes `name (2).pdf`, and so on.
/// The copy is read back and compared before it is reported.
pub fn export_copy(source: &Path, folder: &Path, name: &str) -> HostResult<PathBuf> {
    let bytes = fs::read(source)?;
    fs::create_dir_all(folder)?;
    let (stem, extension) = name.rsplit_once('.').unwrap_or((name, "pdf"));
    for attempt in 1..=MAX_NAME_ATTEMPTS {
        let candidate = if attempt == 1 {
            folder.join(name)
        } else {
            folder.join(format!("{stem} ({attempt}).{extension}"))
        };
        match fs::read(&candidate) {
            Ok(existing) if existing == bytes => return Ok(candidate),
            Ok(_) => continue,
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let partial = folder.join(format!(".{name}.partial"));
        fs::write(&partial, &bytes)?;
        if candidate.exists() {
            let _ = fs::remove_file(&partial);
            continue;
        }
        fs::rename(&partial, &candidate)?;
        if fs::read(&candidate)? != bytes {
            let _ = fs::remove_file(&candidate);
            return Err(refuse("the copied PDF did not match the generated PDF"));
        }
        return Ok(candidate);
    }
    Err(refuse(format!("too many different files named {name}")))
}

/// The folder of a customer that exists in the database.
pub fn folder_for_customer(
    connection: &Connection,
    customers_root: &Path,
    customer_id: &str,
) -> HostResult<PathBuf> {
    let id = checked_customer_id(customer_id)?;
    let name: Option<String> = connection
        .query_row("SELECT name FROM customers WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?;
    let name = name.ok_or_else(|| refuse("no such customer"))?;
    customer_folder(customers_root, id, &name)
}

/// Type, status, number, customer ID and customer name of one document.
type DocumentRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// Copies a generated PDF into the folder of the customer the finalized document is linked to,
/// under its type's folder. `number` must be the document's stored number. A revised document
/// (current version after the first) replaces its earlier PDF at the same path.
pub fn export_document(
    connection: &Connection,
    customers_root: &Path,
    document_id: &str,
    number: &str,
    generated_pdf: &Path,
    file_name: &str,
) -> HostResult<PathBuf> {
    let sql = format!(
        "SELECT d.document_type, d.status, d.display_number, d.customer_id, c.name, {LAYOUT_SQL},
         (SELECT v.version_no > 1 FROM document_versions v WHERE v.id = d.current_version_id)
         FROM documents d LEFT JOIN customers c ON c.id = d.customer_id WHERE d.id = ?1"
    );
    let row: Option<(DocumentRow, String, Option<bool>)> = connection
        .query_row(&sql, [document_id], |row| {
            Ok((
                (
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ),
                row.get(5)?,
                row.get(6)?,
            ))
        })
        .optional()?;
    let ((document_type, status, display_number, customer_id, customer_name), layout, revised) =
        row.ok_or_else(|| refuse("no such document"))?;
    if status == "DRAFT" || display_number.as_deref() != Some(number) {
        return Err(refuse(
            "only a finalized document with this number is exported",
        ));
    }
    let (Some(customer_id), Some(customer_name)) = (customer_id, customer_name) else {
        return Err(refuse("the document has no customer"));
    };
    let folder = customer_folder(customers_root, &customer_id, &customer_name)?;
    let dir = document_dir(&folder, &document_type, &layout)?;
    if revised == Some(true) && status == "FINALIZED" {
        // A revision may have moved the document to another customer or layout: its old copy goes.
        let current = (document_id, document_type.as_str(), number);
        remove_moved_copies(connection, customers_root, current, &customer_id, &layout)?;
        replace_copy(generated_pdf, &dir, file_name)
    } else {
        export_copy(generated_pdf, &dir, file_name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID_A: &str = "01TESTCUSTOMER000000000001";
    const ID_B: &str = "01TESTCUSTOMER000000000002";

    #[test]
    fn spiral_and_slicer_documents_have_their_own_type_folders() {
        let folder = Path::new("Customers").join("Sample - X");
        assert_eq!(
            document_dir(&folder, "QUOTATION", "STANDARD").unwrap(),
            folder.join("Quotations")
        );
        assert_eq!(
            document_dir(&folder, "TAX_INVOICE", "SPIRAL").unwrap(),
            folder.join("Spiral Machinery").join("Tax Invoices")
        );
        assert_eq!(
            document_dir(&folder, "PROFORMA_INVOICE", "SLICER").unwrap(),
            folder.join("Slicer Machinery").join("Proforma Invoices")
        );
        assert!(document_dir(&folder, "OTHER", "SPIRAL").is_err());
        assert!(document_dir(&folder, "QUOTATION", "CUTTER").is_err());
    }

    #[test]
    fn labels_are_safe_windows_folder_names() {
        assert_eq!(folder_label("ABC Industries"), "ABC Industries");
        assert_eq!(
            folder_label("A/B: \"Tools\" <Pune>?*|"),
            "A_B_ _Tools_ _Pune____"
        );
        assert_eq!(folder_label("..\\..\\escape"), "_.._escape");
        assert_eq!(folder_label("../.."), "_");
        assert_eq!(folder_label("   "), "Customer");
        assert_eq!(folder_label("..."), "Customer");
        assert_eq!(folder_label("CON"), "_CON");
        assert_eq!(folder_label("com1.Works"), "_com1.Works");
        assert_eq!(folder_label("Console Works"), "Console Works");
        assert_eq!(folder_label("Trailing dots..  "), "Trailing dots");
        assert_eq!(folder_label("Line\nbreak\ttab"), "Line_break_tab");
        assert_eq!(folder_label("सॅम्पल इंडस्ट्रीज"), "सॅम्पल इंडस्ट्रीज");
        assert_eq!(folder_label(&"x".repeat(200)).chars().count(), 60);
        for label in ["a/b", "..", "CON", "a\\b", "x:y"] {
            let label = folder_label(label);
            assert!(!label.contains(['/', '\\', ':']), "{label}");
            assert!(!label.starts_with('.'), "{label}");
        }
    }

    #[test]
    fn refuses_ids_that_are_not_ulids() {
        assert!(checked_customer_id(ID_A).is_ok());
        for bad in [
            "",
            "../../x",
            "01test",
            &format!("{ID_A}x"),
            "01TESTCUSTOMER00000000000/",
        ] {
            assert!(checked_customer_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn same_name_customers_get_different_folders_and_a_rename_keeps_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(CUSTOMERS_FOLDER);
        let a = customer_folder(&root, ID_A, "ABC Industries").unwrap();
        let b = customer_folder(&root, ID_B, "ABC Industries").unwrap();
        assert_ne!(a, b);
        assert_eq!(a, root.join(format!("ABC Industries - {ID_A}")));
        for sub in ["Quotations", "Proforma Invoices", "Tax Invoices"] {
            assert!(a.join(sub).is_dir());
            assert!(b.join(sub).is_dir());
        }
        fs::write(a.join("Quotations").join("QTN_1.pdf"), b"old").unwrap();
        let renamed = customer_folder(&root, ID_A, "ABC Industries Private Limited").unwrap();
        assert_eq!(renamed, a, "the id, not the name, finds the folder");
        assert_eq!(
            fs::read(renamed.join("Quotations").join("QTN_1.pdf")).unwrap(),
            b"old"
        );
    }

    #[test]
    fn copies_never_overwrite_a_different_file_and_repeat_exports_are_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("QTN_1.pdf");
        fs::write(&source, b"%PDF- one").unwrap();
        let folder = dir.path().join("Quotations");
        let first = export_copy(&source, &folder, "QTN_1.pdf").unwrap();
        assert_eq!(first, folder.join("QTN_1.pdf"));
        assert_eq!(export_copy(&source, &folder, "QTN_1.pdf").unwrap(), first);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);

        fs::write(&first, b"someone else's file").unwrap();
        let second = export_copy(&source, &folder, "QTN_1.pdf").unwrap();
        assert_eq!(second, folder.join("QTN_1 (2).pdf"));
        assert_eq!(fs::read(&first).unwrap(), b"someone else's file");
        assert_eq!(fs::read(&second).unwrap(), b"%PDF- one");
        assert_eq!(export_copy(&source, &folder, "QTN_1.pdf").unwrap(), second);
        assert!(!folder.join(".QTN_1.pdf.partial").exists());
    }

    #[test]
    fn a_revised_pdf_replaces_the_file_at_the_same_path() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("QTN_1.pdf");
        let folder = dir.path().join("Quotations");
        fs::write(&source, b"%PDF- one").unwrap();
        export_copy(&source, &folder, "QTN_1.pdf").unwrap();
        fs::write(&source, b"%PDF- revised").unwrap();
        let path = replace_copy(&source, &folder, "QTN_1.pdf").unwrap();
        assert_eq!(path, folder.join("QTN_1.pdf"));
        assert_eq!(fs::read(&path).unwrap(), b"%PDF- revised");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    }
}
