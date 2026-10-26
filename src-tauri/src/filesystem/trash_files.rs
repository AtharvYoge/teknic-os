//! Removing the PDFs of a record in Trash from the data folder, and putting them back on restore.
//!
//! Only files TEKNIC OS wrote are removed: a file must sit where the application writes that
//! document's PDF (`generated/`, or the type folder of the document's own customer, found by the
//! customer ID), carry one of the names the application gives it, and be a TEKNIC OS PDF of that
//! document number (checked in its metadata). Anything else is left alone. Folders are removed only
//! when empty, never recursively. The database record, audit rows, backups and historical evidence
//! are not touched here.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::error::{HostError, HostResult};
use crate::filesystem::customers::{
    checked_customer_id, document_dir, export_copy, folder_for_customer, LAYOUT_SQL,
    MACHINE_FOLDERS,
};
use crate::filesystem::AppPaths;

const TYPE_FOLDERS: [(&str, &str); 3] = [
    ("QUOTATION", "Quotations"),
    ("PROFORMA_INVOICE", "Proforma Invoices"),
    ("TAX_INVOICE", "Tax Invoices"),
];

fn refuse(detail: impl Into<String>) -> HostError {
    HostError::invalid_argument(format!("trashFiles: {}", detail.into()))
}

/// The file name base the webview gives a document's PDF (`fileNameFor`): every run of characters
/// other than ASCII letters, digits and `-` becomes one `_`.
pub fn pdf_file_base(display_number: &str) -> String {
    let mut base = String::new();
    let mut in_run = false;
    for c in display_number.chars() {
        if c.is_ascii_alphanumeric() || c == '-' {
            base.push(c);
            in_run = false;
        } else if !in_run {
            base.push('_');
            in_run = true;
        }
    }
    base
}

/// The file name base of one document's PDFs. Numbers may repeat (schema 24), so while another
/// document of its type has the same number (same text, any case) it gets `_<last 6 of its id>`
/// appended, and two documents never write the same file. Matches the webview's `fileSuffix`.
pub fn document_file_base(
    connection: &Connection,
    document_id: &str,
    document_type: &str,
    display_number: &str,
) -> HostResult<String> {
    let base = pdf_file_base(display_number);
    let shared: bool = connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM documents d WHERE d.document_type = ?1
           AND upper(d.display_number) = upper(?2) AND d.id <> ?3)",
        [document_type, display_number, document_id],
        |row| row.get(0),
    )?;
    if !shared {
        return Ok(base);
    }
    let tail: String = document_id
        .chars()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    Ok(format!("{base}_{tail}"))
}

/// English, Marathi, and their cancelled variants.
fn stems(base: &str) -> [String; 4] {
    [
        base.to_owned(),
        format!("{base}-mr"),
        format!("{base}-cancelled"),
        format!("{base}-mr-cancelled"),
    ]
}

/// `<stem>.pdf`, or `<stem> (N).pdf` as written when a different file already had the name.
fn is_copy_name(file_name: &str, stem: &str) -> bool {
    let Some(rest) = file_name.strip_prefix(stem) else {
        return false;
    };
    if rest == ".pdf" {
        return true;
    }
    rest.strip_prefix(" (")
        .and_then(|r| r.strip_suffix(").pdf"))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn xml_escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

/// A PDF written by TEKNIC OS for this document number: its XMP metadata names TEKNIC OS as the
/// creator and ends the title with the number.
pub(crate) fn is_document_pdf(path: &Path, display_number: &str) -> HostResult<bool> {
    let bytes = fs::read(path)?;
    let title_end = format!(" {}</rdf:li>", xml_escaped(display_number));
    Ok(bytes.starts_with(b"%PDF-")
        && contains(&bytes, b"<xmp:CreatorTool>TEKNIC OS</xmp:CreatorTool>")
        && contains(&bytes, title_end.as_bytes()))
}

/// A real directory (not a link that could lead outside the data folder).
fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_dir())
}

fn is_real_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file())
}

/// The customer's existing folder, found by the ` - <id>` suffix. Nothing is created.
pub fn find_customer_folder(customers_root: &Path, id: &str) -> HostResult<Option<PathBuf>> {
    let id = checked_customer_id(id)?;
    if !is_real_dir(customers_root) {
        return Ok(None);
    }
    let suffix = format!(" - {id}");
    let mut found: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(customers_root)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() && entry.file_name().to_string_lossy().ends_with(&suffix) {
            found.push(entry.path());
        }
    }
    found.sort();
    Ok(found.into_iter().next())
}

struct IssuedDocument {
    id: String,
    document_type: String,
    display_number: String,
    customer_id: Option<String>,
    trashed: bool,
    /// STANDARD, SPIRAL or SLICER.
    layout: String,
}

fn issued_documents(
    connection: &Connection,
    filter: &str,
    param: &str,
) -> HostResult<Vec<IssuedDocument>> {
    let sql = format!(
        "SELECT d.id, d.document_type, d.display_number, d.customer_id,
                EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = d.id), {LAYOUT_SQL}
         FROM documents d WHERE d.display_number IS NOT NULL AND {filter}"
    );
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map([param], |row| {
        Ok(IssuedDocument {
            id: row.get(0)?,
            document_type: row.get(1)?,
            display_number: row.get(2)?,
            customer_id: row.get(3)?,
            trashed: row.get(4)?,
            layout: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// After a revision that changed the customer or the standard/Spiral/Slicer layout: removes
/// this document's copies from the type folder it was in before, read from the latest
/// `document.revised` audit row. Only TEKNIC OS PDFs of this number under this document's own
/// file names are removed; the new copy is written by the caller. Returns what was removed.
pub fn remove_moved_copies(
    connection: &Connection,
    customers_root: &Path,
    current: (&str, &str, &str),
    customer_id: &str,
    layout: &str,
) -> HostResult<Vec<PathBuf>> {
    let (document_id, document_type, display_number) = current;
    // `layout` is recorded since Slicer; older rows only say whether it was Spiral.
    let before: Option<(Option<String>, Option<String>, Option<bool>)> = connection
        .query_row(
            "SELECT json_extract(old_value, '$.customerId'), json_extract(old_value, '$.layout'),
                    json_extract(old_value, '$.spiral')
             FROM audit_logs WHERE action = 'document.revised' AND entity_type = 'document'
               AND entity_id = ?1 ORDER BY rowid DESC LIMIT 1",
            [document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((Some(old_customer), old_layout, old_spiral)) = before else {
        return Ok(Vec::new());
    };
    let old_layout = match (old_layout, old_spiral) {
        (Some(old), _) => old,
        (None, Some(true)) => "SPIRAL".to_owned(),
        (None, Some(false)) => "STANDARD".to_owned(),
        (None, None) => layout.to_owned(),
    };
    if old_customer == customer_id && old_layout == layout {
        return Ok(Vec::new());
    }
    let Some(folder) = find_customer_folder(customers_root, &old_customer)? else {
        return Ok(Vec::new());
    };
    let dir = document_dir(&folder, document_type, &old_layout)?;
    let base = document_file_base(connection, document_id, document_type, display_number)?;
    let files = matching_files(&dir, &base, display_number)?;
    for file in &files {
        fs::remove_file(file)?;
    }
    Ok(files)
}

/// Files in `dir` named with `base` and holding the PDF of `display_number`.
fn matching_files(dir: &Path, base: &str, display_number: &str) -> HostResult<Vec<PathBuf>> {
    let mut found = Vec::new();
    if !is_real_dir(dir) {
        return Ok(found);
    }
    let stems = stems(base);
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if stems.iter().any(|stem| is_copy_name(&name, stem))
            && is_real_file(&path)
            && is_document_pdf(&path, display_number)?
        {
            found.push(path);
        }
    }
    found.sort();
    Ok(found)
}

/// Every PDF TEKNIC OS wrote for this document: under `generated/` and in its customer's type
/// folder. A file name another active document would also use is left alone.
pub fn document_files(
    connection: &Connection,
    paths: &AppPaths,
    document_id: &str,
) -> HostResult<Vec<PathBuf>> {
    document_files_numbered(connection, paths, document_id, None)
}

/// `document_files` for a document whose number was released in Trash: its files carry the
/// number it was issued with (`number`), not the placeholder it holds now.
pub fn document_files_numbered(
    connection: &Connection,
    paths: &AppPaths,
    document_id: &str,
    number: Option<&str>,
) -> HostResult<Vec<PathBuf>> {
    let Some(mut document) = issued_documents(connection, "d.id = ?1", document_id)?
        .into_iter()
        .next()
    else {
        return Ok(Vec::new());
    };
    if let Some(number) = number {
        document.display_number = number.to_owned();
    }
    let base = document_file_base(
        connection,
        &document.id,
        &document.document_type,
        &document.display_number,
    )?;
    let mut others: Vec<IssuedDocument> = Vec::new();
    for other in issued_documents(connection, "d.id <> ?1", document_id)? {
        let other_base = document_file_base(
            connection,
            &other.id,
            &other.document_type,
            &other.display_number,
        )?;
        if !other.trashed && other_base == base {
            others.push(other);
        }
    }

    let mut files = Vec::new();
    if others.is_empty() {
        files.extend(matching_files(
            &paths.generated,
            &base,
            &document.display_number,
        )?);
    }
    let shares_folder = others.iter().any(|other| {
        other.document_type == document.document_type
            && other.customer_id == document.customer_id
            && other.layout == document.layout
    });
    if let (Some(customer_id), false) = (&document.customer_id, shares_folder) {
        if let Some(folder) = find_customer_folder(&paths.customers, customer_id)? {
            let dir = document_dir(&folder, &document.document_type, &document.layout)?;
            files.extend(matching_files(&dir, &base, &document.display_number)?);
        }
    }
    Ok(files)
}

fn relative(paths: &AppPaths, path: &Path) -> String {
    path.strip_prefix(&paths.root)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

/// Removes every file in `files`; all failures are reported together, naming each file.
fn remove_all(paths: &AppPaths, files: &[PathBuf]) -> HostResult<Vec<String>> {
    let mut removed = Vec::new();
    let mut failed = Vec::new();
    for file in files {
        if !file.starts_with(&paths.root) {
            failed.push(format!("{}: outside the data folder", file.display()));
            continue;
        }
        match fs::remove_file(file) {
            Ok(()) => removed.push(relative(paths, file)),
            Err(error) => failed.push(format!("{}: {error}", relative(paths, file))),
        }
    }
    if failed.is_empty() {
        Ok(removed)
    } else {
        Err(HostError::Io {
            message: format!(
                "trashFiles: could not remove {} file(s): {}",
                failed.len(),
                failed.join("; ")
            ),
        })
    }
}

/// Removes the PDFs of a document that is in Trash. Returns the removed paths, relative to the
/// data folder. A document that is not in Trash is refused.
pub fn remove_document_files(
    connection: &Connection,
    paths: &AppPaths,
    document_id: &str,
) -> HostResult<Vec<String>> {
    let trashed: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM document_trash WHERE document_id = ?1",
            [document_id],
            |row| row.get(0),
        )
        .optional()?;
    if trashed.is_none() {
        return Err(refuse("only a document in Trash has its files removed"));
    }
    remove_all(paths, &document_files(connection, paths, document_id)?)
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CustomerFiles {
    /// Removed files, relative to the data folder.
    pub removed: Vec<String>,
    /// Files in the customer's folder that TEKNIC OS did not write; left in place.
    pub kept: Vec<String>,
}

/// Removes the PDFs TEKNIC OS wrote into the folder of a customer that is in Trash (or already
/// deleted), then the folder itself when nothing else is left in it. Other files stay.
pub fn remove_customer_files(
    connection: &Connection,
    paths: &AppPaths,
    customer_id: &str,
) -> HostResult<CustomerFiles> {
    let id = checked_customer_id(customer_id)?;
    let state: Option<bool> = connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM customer_trash t WHERE t.customer_id = c.id)
             FROM customers c WHERE c.id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    if state == Some(false) {
        return Err(refuse("only a customer in Trash has its folder removed"));
    }
    let Some(folder) = find_customer_folder(&paths.customers, id)? else {
        return Ok(CustomerFiles::default());
    };
    let documents = issued_documents(connection, "d.customer_id = ?1", id)?;

    let mut result = CustomerFiles::default();
    let mut owned = Vec::new();
    for document in &documents {
        let dir = document_dir(&folder, &document.document_type, &document.layout)?;
        let base = document_file_base(
            connection,
            &document.id,
            &document.document_type,
            &document.display_number,
        )?;
        owned.extend(matching_files(&dir, &base, &document.display_number)?);
    }
    result.removed = remove_all(paths, &owned)?;

    let machines = MACHINE_FOLDERS.map(|name| folder.join(name));
    for base in machines.iter().chain([&folder]) {
        for (_, sub) in TYPE_FOLDERS {
            let dir = base.join(sub);
            if is_real_dir(&dir) && fs::read_dir(&dir)?.next().is_none() {
                fs::remove_dir(&dir)?;
            }
        }
    }
    for machine in &machines {
        if is_real_dir(machine) && fs::read_dir(machine)?.next().is_none() {
            fs::remove_dir(machine)?;
        }
    }
    let mut leftovers = Vec::new();
    collect_files(&folder, &mut leftovers)?;
    leftovers.sort();
    result.kept = leftovers.iter().map(|p| relative(paths, p)).collect();
    if fs::read_dir(&folder)?.next().is_none() {
        fs::remove_dir(&folder)?;
    }
    Ok(result)
}

/// Every entry under `dir` that is not a real directory, without following links.
fn collect_files(dir: &Path, out: &mut Vec<PathBuf>) -> HostResult<()> {
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if is_real_dir(&path) {
            collect_files(&path, out)?;
        } else {
            out.push(path);
        }
    }
    Ok(())
}

/// After a customer is restored: recreates its folder and copies back the PDFs of its active
/// issued documents that are still under `generated/`. Returns the copies, relative to the data folder.
pub fn restore_customer_files(
    connection: &Connection,
    paths: &AppPaths,
    customer_id: &str,
) -> HostResult<Vec<String>> {
    let id = checked_customer_id(customer_id)?;
    let trashed: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM customer_trash WHERE customer_id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    if trashed.is_some() {
        return Err(refuse("restore the customer before its folder"));
    }
    let folder = folder_for_customer(connection, &paths.customers, id)?;
    let mut copied = Vec::new();
    for document in issued_documents(connection, "d.customer_id = ?1", id)? {
        if document.trashed {
            continue;
        }
        // The generated file is only this document's when no other active document shares the name.
        let base = document_file_base(
            connection,
            &document.id,
            &document.document_type,
            &document.display_number,
        )?;
        let mut shared = false;
        for other in issued_documents(connection, "d.id <> ?1", &document.id)? {
            let other_base = document_file_base(
                connection,
                &other.id,
                &other.document_type,
                &other.display_number,
            )?;
            shared |= !other.trashed && other_base == base;
        }
        if shared {
            continue;
        }
        let dir = document_dir(&folder, &document.document_type, &document.layout)?;
        for stem in stems(&base) {
            let name = format!("{stem}.pdf");
            let source = paths.generated.join(&name);
            if is_real_file(&source) && is_document_pdf(&source, &document.display_number)? {
                copied.push(relative(paths, &export_copy(&source, &dir, &name)?));
            }
        }
    }
    Ok(copied)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_bases_and_copy_names_match_what_the_application_writes() {
        assert_eq!(pdf_file_base("QTN/2030-31/001"), "QTN_2030-31_001");
        assert_eq!(pdf_file_base("A //B"), "A_B");
        assert_eq!(pdf_file_base("टॅक्स/1"), "_1");
        assert!(is_copy_name("QTN_1.pdf", "QTN_1"));
        assert!(is_copy_name("QTN_1 (2).pdf", "QTN_1"));
        assert!(is_copy_name("QTN_1 (12).pdf", "QTN_1"));
        assert!(!is_copy_name("QTN_10.pdf", "QTN_1"));
        assert!(!is_copy_name("QTN_1 ().pdf", "QTN_1"));
        assert!(!is_copy_name("QTN_1 (x).pdf", "QTN_1"));
        assert!(!is_copy_name("QTN_1.pdf.bak", "QTN_1"));
        assert!(!is_copy_name("QTN_1-mr.pdf", "QTN_1"));
        assert!(is_copy_name("QTN_1-mr.pdf", "QTN_1-mr"));
    }

    #[test]
    fn only_a_teknic_pdf_of_that_number_counts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.pdf");
        let ours = b"%PDF-1.7 <xmp:CreatorTool>TEKNIC OS</xmp:CreatorTool> <rdf:li xml:lang=\"x-default\">QUOTATION Q&amp;1</rdf:li>";
        fs::write(&path, ours).unwrap();
        assert!(is_document_pdf(&path, "Q&1").unwrap());
        assert!(!is_document_pdf(&path, "Q&2").unwrap());
        fs::write(&path, b"%PDF-1.7 someone else's QUOTATION Q&amp;1</rdf:li>").unwrap();
        assert!(!is_document_pdf(&path, "Q&1").unwrap());
    }
}
