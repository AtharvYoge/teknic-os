//! "Delete permanently" and "Empty trash": the one routine behind every manual Trash purge.
//!
//! The rules are the existing Trash rules. An issued document is never deleted: it becomes a
//! tombstone (a `trash_purged` row) that hides it from Trash for good, and its PDFs are removed
//! with the same file rules as before (`trash_files::document_files`). A customer is deleted only
//! when no document and no historical evidence refers to it; otherwise it is kept and the report
//! names what refers to it. Database changes happen in one transaction with an audit entry per
//! item and one for the action; files are removed only after the commit. A file that cannot be
//! removed (locked, permission) is reported per item, flagged, and retried by the next purge.

use std::fs;
use std::path::{Path, PathBuf};

use rand_core::{OsRng, RngCore};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::auth::SignedInUser;
use crate::error::{HostError, HostResult};
use crate::filesystem::trash_files;
use crate::filesystem::AppPaths;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Document,
    Customer,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Document => "document",
            Kind::Customer => "customer",
        }
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub kind: Kind,
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PurgeRequest {
    /// The chosen items. None: everything in Trash ("Empty trash").
    pub items: Option<Vec<Target>>,
    /// Count only; nothing is changed.
    pub dry_run: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    /// Deleted (customer) or tombstoned (document). In a dry run: would be.
    Purged,
    /// A customer something still refers to; kept.
    InUse,
    /// Not in Trash (or already purged); untouched.
    NotInTrash,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ItemReport {
    pub kind: Kind,
    pub id: String,
    /// Customer name, or the document type code.
    pub name: String,
    pub number: Option<String>,
    pub customer: Option<String>,
    pub outcome: Outcome,
    /// PDFs removed (or, in a dry run, to be removed), relative to the data folder.
    pub files: Vec<String>,
    pub bytes: u64,
    /// Files that could not be removed, with the reason. Retried by the next purge.
    pub failed_files: Vec<String>,
    /// What keeps an in-use customer: document numbers, and historical evidence.
    pub referenced_by: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PurgeReport {
    pub dry_run: bool,
    pub items: Vec<ItemReport>,
    /// Files left by an earlier purge and removed now.
    pub retried: Vec<String>,
    /// Files left by an earlier purge that still cannot be removed.
    pub still_failing: Vec<String>,
}

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// A ULID: 48-bit milliseconds and 80 random bits, 26 characters.
pub(crate) fn ulid() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut random = [0u8; 10];
    OsRng.fill_bytes(&mut random);
    let mut value = (millis & 0xFFFF_FFFF_FFFF) << 80;
    for (index, byte) in random.iter().enumerate() {
        value |= u128::from(*byte) << (72 - 8 * index);
    }
    (0..26)
        .rev()
        .map(|index| CROCKFORD[((value >> (5 * index)) & 31) as usize] as char)
        .collect()
}

fn relative(paths: &AppPaths, path: &Path) -> String {
    path.strip_prefix(&paths.root)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

fn everything_in_trash(connection: &Connection) -> HostResult<Vec<Target>> {
    let mut targets = Vec::new();
    let mut documents = connection.prepare(
        "SELECT t.document_id FROM document_trash t
         WHERE NOT EXISTS (SELECT 1 FROM trash_purged p
                           WHERE p.entity_type = 'document' AND p.entity_id = t.document_id)",
    )?;
    for id in documents.query_map([], |row| row.get::<_, String>(0))? {
        targets.push(Target {
            kind: Kind::Document,
            id: id?,
        });
    }
    let mut customers = connection.prepare(
        "SELECT t.customer_id FROM customer_trash t
         WHERE NOT EXISTS (SELECT 1 FROM trash_purged p
                           WHERE p.entity_type = 'customer' AND p.entity_id = t.customer_id)",
    )?;
    for id in customers.query_map([], |row| row.get::<_, String>(0))? {
        targets.push(Target {
            kind: Kind::Customer,
            id: id?,
        });
    }
    Ok(targets)
}

/// The number the document was issued with. In Trash its number is released (a placeholder
/// `XXX~<id>`); the issued number is the one in its `document.number_released` audit row.
fn issued_number(
    connection: &Connection,
    id: &str,
    number: Option<String>,
) -> HostResult<Option<String>> {
    match number {
        Some(number) if number.starts_with("XXX~") => Ok(connection
            .query_row(
                "SELECT json_extract(old_value, '$.displayNumber') FROM audit_logs
                 WHERE action = 'document.number_released' AND entity_id = ?1
                 ORDER BY occurred_at DESC, id DESC LIMIT 1",
                [id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()),
        other => Ok(other),
    }
}

/// Documents that name the customer, as the buyer or as a revision's customer.
const REFERS_TO_CUSTOMER: &str = "(d.customer_id = ?1 OR EXISTS (SELECT 1 FROM document_versions v
     WHERE v.document_id = d.id AND v.revision_customer_id = ?1))";

/// Any document at all, tombstones included, still holds a foreign key to the customer.
fn still_referenced(connection: &Connection, id: &str) -> HostResult<bool> {
    let sql = format!("SELECT EXISTS (SELECT 1 FROM documents d WHERE {REFERS_TO_CUSTOMER})");
    Ok(connection.query_row(&sql, [id], |row| row.get::<_, bool>(0))?)
}

struct Planned {
    report: ItemReport,
    files: Vec<PathBuf>,
}

fn plan(connection: &Connection, paths: &AppPaths, target: &Target) -> HostResult<Planned> {
    let mut report = ItemReport {
        kind: target.kind,
        id: target.id.clone(),
        name: String::new(),
        number: None,
        customer: None,
        outcome: Outcome::NotInTrash,
        files: Vec::new(),
        bytes: 0,
        failed_files: Vec::new(),
        referenced_by: Vec::new(),
    };
    let mut files = Vec::new();
    match target.kind {
        Kind::Document => {
            let row: Option<(String, Option<String>, Option<String>)> = connection
                .query_row(
                    "SELECT d.document_type, d.display_number, COALESCE(v.customer_name, c.name)
                     FROM documents d
                     JOIN document_trash t ON t.document_id = d.id
                     LEFT JOIN document_versions v ON v.id = d.current_version_id
                     LEFT JOIN customers c ON c.id = d.customer_id
                     WHERE d.id = ?1
                       AND NOT EXISTS (SELECT 1 FROM trash_purged p
                                       WHERE p.entity_type = 'document' AND p.entity_id = d.id)",
                    [&target.id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?;
            if let Some((kind, number, customer)) = row {
                let issued = issued_number(connection, &target.id, number)?;
                files = trash_files::document_files_numbered(
                    connection,
                    paths,
                    &target.id,
                    issued.as_deref(),
                )?;
                report.name = kind;
                report.number = issued;
                report.customer = customer;
                report.outcome = Outcome::Purged;
            }
        }
        Kind::Customer => {
            let name: Option<String> = connection
                .query_row(
                    "SELECT c.name FROM customers c
                     JOIN customer_trash t ON t.customer_id = c.id WHERE c.id = ?1
                     AND NOT EXISTS (SELECT 1 FROM trash_purged p
                                     WHERE p.entity_type = 'customer' AND p.entity_id = c.id)",
                    [&target.id],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(name) = name {
                report.name = name.clone();
                report.customer = Some(name);
                let mut statement = connection.prepare(&format!(
                    "SELECT COALESCE(d.display_number, d.document_type || ' (draft)')
                     FROM documents d WHERE {REFERS_TO_CUSTOMER}
                     AND NOT EXISTS (SELECT 1 FROM trash_purged p
                                     WHERE p.entity_type = 'document' AND p.entity_id = d.id)
                     ORDER BY d.display_number, d.id"
                ))?;
                for number in statement.query_map([&target.id], |row| row.get::<_, String>(0))? {
                    report.referenced_by.push(number?);
                }
                let evidence: i64 = connection.query_row(
                    "SELECT count(*) FROM historical_document_links
                     WHERE entity_type = 'customer' AND entity_id = ?1",
                    [&target.id],
                    |row| row.get(0),
                )?;
                if evidence > 0 {
                    report
                        .referenced_by
                        .push(format!("historical evidence: {evidence}"));
                }
                report.outcome = if report.referenced_by.is_empty() {
                    Outcome::Purged
                } else {
                    Outcome::InUse
                };
            }
        }
    }
    report.files = files.iter().map(|file| relative(paths, file)).collect();
    report.bytes = files
        .iter()
        .filter_map(|file| fs::metadata(file).ok())
        .map(|meta| meta.len())
        .sum();
    Ok(Planned { report, files })
}

fn audit(
    connection: &Connection,
    actor: Option<&SignedInUser>,
    action: &str,
    entity: (&str, &str),
    value: serde_json::Value,
    summary: &str,
) -> HostResult<()> {
    connection.execute(
        "INSERT INTO audit_logs (id, user_id, actor_name, action, entity_type, entity_id, new_value, summary)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            ulid(),
            actor.map(|user| user.id.as_str()),
            actor.map(|user| user.display_name.as_str()),
            action,
            entity.0,
            entity.1,
            value.to_string(),
            summary
        ],
    )?;
    Ok(())
}

/// Removes each file; a failure is reported for that file, never raised.
fn remove_files(paths: &AppPaths, files: &[PathBuf]) -> (Vec<String>, Vec<String>) {
    let mut removed = Vec::new();
    let mut failed = Vec::new();
    for file in files {
        if !file.starts_with(&paths.root) {
            failed.push(format!("{}: outside the data folder", file.display()));
            continue;
        }
        match fs::remove_file(file) {
            Ok(()) => removed.push(relative(paths, file)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => failed.push(format!("{}: {error}", relative(paths, file))),
        }
    }
    (removed, failed)
}

/// The files of one purged record: removed after the commit.
fn purge_files(
    connection: &Connection,
    paths: &AppPaths,
    kind: Kind,
    id: &str,
    planned: &[PathBuf],
) -> (Vec<String>, Vec<String>) {
    match kind {
        Kind::Document => remove_files(paths, planned),
        Kind::Customer => match trash_files::remove_customer_files(connection, paths, id) {
            Ok(files) => (files.removed, Vec::new()),
            Err(error) => (Vec::new(), vec![error.to_string()]),
        },
    }
}

fn retry_pending(
    connection: &Connection,
    paths: &AppPaths,
) -> HostResult<(Vec<String>, Vec<String>)> {
    let mut statement = connection.prepare(
        "SELECT entity_type, entity_id FROM trash_purged WHERE files_pending = 1 ORDER BY entity_id",
    )?;
    let pending: Vec<(String, String)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let mut retried = Vec::new();
    let mut failing = Vec::new();
    for (kind, id) in pending {
        let (kind, files) = if kind == "document" {
            let number: Option<String> = connection
                .query_row(
                    "SELECT display_number FROM documents WHERE id = ?1",
                    [&id],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            let issued = issued_number(connection, &id, number)?;
            (
                Kind::Document,
                trash_files::document_files_numbered(connection, paths, &id, issued.as_deref())?,
            )
        } else {
            (Kind::Customer, Vec::new())
        };
        let (removed, failed) = purge_files(connection, paths, kind, &id, &files);
        retried.extend(removed);
        if failed.is_empty() {
            connection.execute(
                "UPDATE trash_purged SET files_pending = 0 WHERE entity_type = ?1 AND entity_id = ?2",
                params![kind.as_str(), id],
            )?;
        }
        failing.extend(failed);
    }
    Ok((retried, failing))
}

/// The one purge routine: single item, selected items and "Empty trash" all come here.
pub fn purge(
    connection: &Connection,
    paths: &AppPaths,
    actor: Option<&SignedInUser>,
    request: &PurgeRequest,
) -> HostResult<PurgeReport> {
    let (mode, mut targets) = match &request.items {
        None => ("all", everything_in_trash(connection)?),
        Some(items) if items.len() == 1 => ("single", items.clone()),
        Some(items) => ("selected", items.clone()),
    };
    targets.sort();
    targets.dedup();
    let mut planned = Vec::with_capacity(targets.len());
    for target in &targets {
        planned.push(plan(connection, paths, target)?);
    }
    if request.dry_run {
        return Ok(PurgeReport {
            dry_run: true,
            items: planned.into_iter().map(|item| item.report).collect(),
            retried: Vec::new(),
            still_failing: Vec::new(),
        });
    }

    let (retried, still_failing) = retry_pending(connection, paths)?;
    let purging: Vec<&Planned> = planned
        .iter()
        .filter(|item| item.report.outcome == Outcome::Purged)
        .collect();
    if !purging.is_empty() {
        let user = actor.map(|user| user.id.as_str());
        let transaction = connection.unchecked_transaction()?;
        for item in &purging {
            let report = &item.report;
            transaction.execute(
                "INSERT INTO trash_purged (entity_type, entity_id, purged_at, user_id)
                 VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?3)",
                params![report.kind.as_str(), report.id, user],
            )?;
            if report.kind == Kind::Customer && still_referenced(&transaction, &report.id)? {
                // Only documents already deleted permanently refer to it. Those stay (issued
                // records are immutable), so the customer row stays too, as a tombstone: hidden
                // for good, and its GSTIN/PAN freed so the customer can be added again.
                transaction.execute(
                    "UPDATE customers SET gstin = NULL, pan = NULL WHERE id = ?1",
                    [&report.id],
                )?;
            } else if report.kind == Kind::Customer {
                let changed =
                    transaction.execute("DELETE FROM customers WHERE id = ?1", [&report.id])?;
                if changed != 1 {
                    return Err(HostError::invalid_argument(format!(
                        "trash: customer {} was not deleted",
                        report.id
                    )));
                }
            }
            let (action, summary) = match report.kind {
                Kind::Document => (
                    "trash.document_deleted_permanently",
                    "Deleted document permanently from Trash (kept as a tombstone)",
                ),
                Kind::Customer => (
                    "trash.customer_deleted_permanently",
                    "Deleted customer permanently from Trash",
                ),
            };
            audit(
                &transaction,
                actor,
                action,
                (report.kind.as_str(), &report.id),
                serde_json::json!({
                    "mode": mode,
                    "name": report.name,
                    "number": report.number,
                    "customer": report.customer,
                    "files": report.files.len(),
                    "bytes": report.bytes,
                    "userId": user,
                }),
                summary,
            )?;
        }
        let ids = |kind: Kind| -> Vec<&str> {
            purging
                .iter()
                .filter(|item| item.report.kind == kind)
                .map(|item| item.report.id.as_str())
                .collect()
        };
        let kept: Vec<&str> = planned
            .iter()
            .filter(|item| item.report.outcome == Outcome::InUse)
            .map(|item| item.report.id.as_str())
            .collect();
        let action_id = ulid();
        audit(
            &transaction,
            actor,
            "trash.purged",
            ("trash", &action_id),
            serde_json::json!({
                "mode": mode,
                "documentIds": ids(Kind::Document),
                "customerIds": ids(Kind::Customer),
                "keptInUse": kept,
                "documents": ids(Kind::Document).len(),
                "customers": ids(Kind::Customer).len(),
                "files": purging.iter().map(|item| item.files.len()).sum::<usize>(),
                "userId": user,
            }),
            "Deleted items permanently from Trash",
        )?;
        transaction.commit()?;
    }

    let mut items = Vec::with_capacity(planned.len());
    for item in planned {
        let mut report = item.report;
        if report.outcome == Outcome::Purged {
            let (removed, failed) =
                purge_files(connection, paths, report.kind, &report.id, &item.files);
            if report.kind == Kind::Customer {
                report.files = removed;
            }
            if !failed.is_empty() {
                connection.execute(
                    "UPDATE trash_purged SET files_pending = 1
                     WHERE entity_type = ?1 AND entity_id = ?2",
                    params![report.kind.as_str(), report.id],
                )?;
                audit(
                    connection,
                    actor,
                    "trash.files_not_removed",
                    (report.kind.as_str(), &report.id),
                    serde_json::json!({ "failed": failed }),
                    "Some files could not be removed; the next purge retries them",
                )?;
            }
            report.failed_files = failed;
        }
        items.push(report);
    }
    Ok(PurgeReport {
        dry_run: false,
        items,
        retried,
        still_failing,
    })
}

#[cfg(test)]
mod tests;
