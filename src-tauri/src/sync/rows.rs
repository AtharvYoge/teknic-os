//! Record changes: reading them out of `sync_rows` and applying a peer's changes.
//!
//! A change carries the whole current record (or a tombstone), never a field-level patch, so
//! financial fields are never merged: one side's complete record wins and, when both computers
//! changed it since they last synced, the other side's record is kept in `sync_conflicts`
//! marked REVIEW_REQUIRED. The immutability triggers stay in force: a change they refuse is
//! recorded in `sync_problems` and retried on the next sync.

use std::collections::{BTreeMap, HashSet};

use base64::Engine;
use rusqlite::types::{Value, ValueRef};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};

use crate::error::HostResult;

/// Synced tables in apply order (parents before children; document lines before their version,
/// because a finalized version accepts no new lines) and their primary key columns.
pub const TABLES: &[(&str, &[&str])] = &[
    ("app_settings", &["key"]),
    ("users", &["id"]),
    ("audit_logs", &["id"]),
    ("brand_kit", &["id"]),
    ("design_assets", &["sha256"]),
    ("design_templates", &["id"]),
    ("document_designs", &["document_type", "layout"]),
    ("companies", &["id"]),
    ("company_addresses", &["id"]),
    ("company_bank_accounts", &["id"]),
    ("company_contacts", &["id"]),
    ("company_document_defaults", &["id"]),
    ("customers", &["id"]),
    ("customer_addresses", &["id"]),
    ("customer_aliases", &["id"]),
    ("customer_contacts", &["id"]),
    ("products", &["id"]),
    ("product_aliases", &["id"]),
    ("product_prices", &["id"]),
    ("document_number_series", &["document_type"]),
    ("document_sequences", &["document_type", "fiscal_year"]),
    ("document_lines", &["id"]),
    ("document_advances", &["id"]),
    ("document_versions", &["id"]),
    ("documents", &["id"]),
    ("document_relations", &["id"]),
    ("document_trash", &["document_id"]),
    ("document_gst_filings", &["document_id"]),
    ("trash_purged", &["entity_type", "entity_id"]),
    ("customer_trash", &["customer_id"]),
    ("inventory_categories", &["id"]),
    ("inventory_units", &["id"]),
    ("inventory_locations", &["id"]),
    ("suppliers", &["id"]),
    ("inventory_items", &["id"]),
    ("item_suppliers", &["id"]),
    ("inventory_balances", &["item_id"]),
    ("inventory_counters", &["name"]),
    ("bom_revisions", &["id"]),
    ("bom_lines", &["id"]),
    ("manufacturing_orders", &["id"]),
    ("mo_requirements", &["id"]),
    ("stock_movements", &["id"]),
    ("reservation_entries", &["id"]),
    ("mo_completions", &["id"]),
    ("finished_serials", &["id"]),
    ("purchase_requirements", &["id"]),
    ("purchase_requirement_lines", &["id"]),
    ("purchase_orders", &["id"]),
    ("purchase_order_lines", &["id"]),
    ("goods_receipts", &["id"]),
    ("goods_receipt_lines", &["id"]),
    ("supplier_returns", &["id"]),
    ("dispatches", &["id"]),
    ("inventory_operations", &["idempotency_key"]),
    ("alert_acknowledgements", &["alert_key"]),
];

/// Columns that never leave this computer.
const LOCAL_COLUMNS: &[(&str, &str)] = &[("users", "session_hash")];

/// Rows that are never replaced by last-write-wins: the higher counter always wins.
const MAX_MERGED: &str = "document_sequences";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub tbl: String,
    pub pk: String,
    pub op: String,
    pub changed_at: String,
    pub origin: String,
    pub seq: i64,
    pub row: Option<Map<String, Json>>,
}

#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    pub applied: u64,
    pub skipped: u64,
    pub conflicts: u64,
    pub problems: u64,
}

fn table_pk(tbl: &str) -> Option<&'static [&'static str]> {
    TABLES
        .iter()
        .find(|(name, _)| *name == tbl)
        .map(|(_, pk)| *pk)
}

fn rank(tbl: &str) -> usize {
    TABLES
        .iter()
        .position(|(name, _)| *name == tbl)
        .unwrap_or(usize::MAX)
}

fn is_local_column(tbl: &str, column: &str) -> bool {
    LOCAL_COLUMNS.iter().any(|(t, c)| *t == tbl && *c == column)
}

pub fn device_id(conn: &Connection) -> HostResult<String> {
    Ok(conn.query_row(
        "SELECT value FROM sync_state WHERE key = 'device_id'",
        [],
        |r| r.get(0),
    )?)
}

pub fn now_iso() -> String {
    crate::time::UtcTimestamp::now().iso()
}

fn to_json(value: ValueRef<'_>) -> Json {
    match value {
        ValueRef::Null => Json::Null,
        ValueRef::Integer(i) => Json::from(i),
        ValueRef::Real(f) => serde_json::Number::from_f64(f).map_or(Json::Null, Json::Number),
        ValueRef::Text(t) => Json::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => {
            let mut tagged = Map::new();
            let encoded = base64::engine::general_purpose::STANDARD.encode(b);
            tagged.insert("$blob".into(), Json::String(encoded));
            Json::Object(tagged)
        }
    }
}

fn to_sql(value: &Json) -> Value {
    match value {
        Json::Null => Value::Null,
        Json::Bool(b) => Value::Integer(i64::from(*b)),
        Json::Number(n) => n
            .as_i64()
            .map(Value::Integer)
            .unwrap_or_else(|| Value::Real(n.as_f64().unwrap_or(0.0))),
        Json::String(s) => Value::Text(s.clone()),
        Json::Object(o) => match o.get("$blob").and_then(Json::as_str) {
            Some(b) => Value::Blob(
                base64::engine::general_purpose::STANDARD
                    .decode(b)
                    .unwrap_or_default(),
            ),
            None => Value::Text(Json::Object(o.clone()).to_string()),
        },
        Json::Array(_) => Value::Text(value.to_string()),
    }
}

fn pk_values(pk: &str) -> Vec<Value> {
    serde_json::from_str::<Vec<Json>>(pk)
        .unwrap_or_default()
        .iter()
        .map(to_sql)
        .collect()
}

fn where_clause(cols: &[&str]) -> String {
    cols.iter()
        .enumerate()
        .map(|(i, c)| format!("\"{c}\" IS ?{}", i + 1))
        .collect::<Vec<_>>()
        .join(" AND ")
}

/// The current record, without local-only columns.
pub fn read_row(conn: &Connection, tbl: &str, pk: &str) -> HostResult<Option<Map<String, Json>>> {
    let Some(cols) = table_pk(tbl) else {
        return Ok(None);
    };
    let sql = format!("SELECT * FROM \"{tbl}\" WHERE {}", where_clause(cols));
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|n| n.to_string()).collect();
    let row = stmt
        .query_row(rusqlite::params_from_iter(pk_values(pk)), |r| {
            let mut map = Map::new();
            for (i, name) in names.iter().enumerate() {
                if !is_local_column(tbl, name) {
                    map.insert(name.clone(), to_json(r.get_ref(i)?));
                }
            }
            Ok(map)
        })
        .optional()?;
    Ok(row)
}

/// Changes after `since`, oldest first, at most `limit`. Returns the changes and whether more
/// remain.
pub fn collect(conn: &Connection, since: i64, limit: usize) -> HostResult<(Vec<Change>, bool)> {
    let mut stmt = conn.prepare(
        "SELECT tbl, pk, op, changed_at, origin, seq FROM sync_rows WHERE seq > ?1
         ORDER BY seq LIMIT ?2",
    )?;
    let mut changes = stmt
        .query_map(params![since, limit as i64 + 1], |r| {
            Ok(Change {
                tbl: r.get(0)?,
                pk: r.get(1)?,
                op: r.get(2)?,
                changed_at: r.get(3)?,
                origin: r.get(4)?,
                seq: r.get(5)?,
                row: None,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let more = changes.len() > limit;
    changes.truncate(limit);
    for change in &mut changes {
        if change.op == "U" {
            change.row = read_row(conn, &change.tbl, &change.pk)?;
            if change.row.is_none() {
                change.op = "D".into();
            }
        }
    }
    Ok((changes, more))
}

struct LocalMeta {
    changed_at: String,
    origin: String,
    seq: i64,
}

fn local_meta(conn: &Connection, tbl: &str, pk: &str) -> HostResult<Option<LocalMeta>> {
    Ok(conn
        .query_row(
            "SELECT changed_at, origin, seq FROM sync_rows WHERE tbl = ?1 AND pk = ?2",
            params![tbl, pk],
            |r| {
                Ok(LocalMeta {
                    changed_at: r.get(0)?,
                    origin: r.get(1)?,
                    seq: r.get(2)?,
                })
            },
        )
        .optional()?)
}

fn set_meta(
    conn: &Connection,
    tbl: &str,
    pk: &str,
    op: &str,
    at: &str,
    origin: &str,
) -> HostResult<()> {
    conn.execute(
        "INSERT INTO sync_rows (tbl, pk, op, changed_at, origin, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, (SELECT coalesce(max(seq), 0) + 1 FROM sync_rows))
         ON CONFLICT (tbl, pk) DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
           origin = excluded.origin, seq = excluded.seq",
        params![tbl, pk, op, at, origin],
    )?;
    Ok(())
}

fn record_problem(
    conn: &Connection,
    peer: &str,
    kind: &str,
    change: &Change,
    detail: &str,
) -> HostResult<()> {
    conn.execute(
        "INSERT INTO sync_problems (peer_id, kind, tbl, pk, detail, change_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (kind, tbl, pk) DO UPDATE SET detail = excluded.detail,
           change_json = excluded.change_json, peer_id = excluded.peer_id, resolved_at = NULL",
        params![
            peer,
            kind,
            change.tbl,
            change.pk,
            detail,
            serde_json::to_string(change).unwrap_or_default(),
            now_iso()
        ],
    )?;
    Ok(())
}

fn keep_backup(
    conn: &Connection,
    change: &Change,
    row: &Map<String, Json>,
    kept_origin: &str,
    winner: &str,
) -> HostResult<()> {
    conn.execute(
        "INSERT INTO sync_conflicts (tbl, pk, kept_row, kept_origin, winner_origin, detected_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            change.tbl,
            change.pk,
            Json::Object(row.clone()).to_string(),
            kept_origin,
            winner,
            now_iso()
        ],
    )?;
    Ok(())
}

fn write_row(
    conn: &Connection,
    tbl: &str,
    pk: &str,
    row: &Map<String, Json>,
    exists: bool,
) -> rusqlite::Result<()> {
    let cols: Vec<(&String, &Json)> = row
        .iter()
        .filter(|(c, _)| !is_local_column(tbl, c))
        .collect();
    let pk_cols = table_pk(tbl).unwrap_or(&[]);
    if exists {
        let sets: Vec<String> = cols
            .iter()
            .enumerate()
            .map(|(i, (c, _))| format!("\"{c}\" = ?{}", i + 1))
            .collect();
        let wheres: Vec<String> = pk_cols
            .iter()
            .enumerate()
            .map(|(i, c)| format!("\"{c}\" IS ?{}", cols.len() + i + 1))
            .collect();
        let sql = format!(
            "UPDATE \"{tbl}\" SET {} WHERE {}",
            sets.join(", "),
            wheres.join(" AND ")
        );
        let mut values: Vec<Value> = cols.iter().map(|(_, v)| to_sql(v)).collect();
        values.extend(pk_values(pk));
        conn.execute(&sql, rusqlite::params_from_iter(values))?;
    } else {
        let names: Vec<String> = cols.iter().map(|(c, _)| format!("\"{c}\"")).collect();
        let marks: Vec<String> = (1..=cols.len()).map(|i| format!("?{i}")).collect();
        let sql = format!(
            "INSERT INTO \"{tbl}\" ({}) VALUES ({})",
            names.join(", "),
            marks.join(", ")
        );
        conn.execute(
            &sql,
            rusqlite::params_from_iter(cols.iter().map(|(_, v)| to_sql(v))),
        )?;
    }
    Ok(())
}

fn delete_row(conn: &Connection, tbl: &str, pk: &str) -> rusqlite::Result<usize> {
    let cols = table_pk(tbl).unwrap_or(&[]);
    let sql = format!("DELETE FROM \"{tbl}\" WHERE {}", where_clause(cols));
    conn.execute(&sql, rusqlite::params_from_iter(pk_values(pk)))
}

enum Outcome {
    Applied,
    Skipped,
    Conflict,
}

/// Applies one change inside the caller's savepoint. `acked` is how far the peer has already
/// pulled from us: a local change after it was not yet seen by the peer, so both sides edited.
fn apply_one(conn: &Connection, change: &Change, acked: i64, me: &str) -> HostResult<Outcome> {
    let local = local_meta(conn, &change.tbl, &change.pk)?;
    let current = read_row(conn, &change.tbl, &change.pk)?;

    if change.tbl == MAX_MERGED {
        let (Some(row), Some(cur)) = (&change.row, &current) else {
            if let (Some(row), None) = (&change.row, &current) {
                write_row(conn, &change.tbl, &change.pk, row, false)?;
                set_meta(
                    conn,
                    &change.tbl,
                    &change.pk,
                    "U",
                    &change.changed_at,
                    &change.origin,
                )?;
                return Ok(Outcome::Applied);
            }
            return Ok(Outcome::Skipped);
        };
        let theirs = row.get("next_sequence").and_then(Json::as_i64).unwrap_or(0);
        let ours = cur.get("next_sequence").and_then(Json::as_i64).unwrap_or(0);
        if theirs > ours {
            write_row(conn, &change.tbl, &change.pk, row, true)?;
            set_meta(
                conn,
                &change.tbl,
                &change.pk,
                "U",
                &change.changed_at,
                &change.origin,
            )?;
            return Ok(Outcome::Applied);
        }
        if ours > theirs {
            // Ours is higher: make sure the peer receives it.
            set_meta(conn, &change.tbl, &change.pk, "U", &now_iso(), me)?;
        }
        return Ok(Outcome::Skipped);
    }

    let mut conflict = false;
    if let Some(meta) = &local {
        let local_key = (meta.changed_at.as_str(), meta.origin.as_str());
        let remote_key = (change.changed_at.as_str(), change.origin.as_str());
        if local_key == remote_key {
            return Ok(Outcome::Skipped);
        }
        // Both computers changed the record since they last synced. Audit entries are
        // append-only and never conflict.
        conflict = meta.seq > acked
            && meta.origin != change.origin
            && current.as_ref() != change.row.as_ref()
            && change.tbl != "audit_logs";
        if local_key > remote_key {
            if let (true, Some(row)) = (conflict, &change.row) {
                keep_backup(conn, change, row, &change.origin, &meta.origin)?;
                return Ok(Outcome::Conflict);
            }
            return Ok(Outcome::Skipped);
        }
        if let (true, Some(row)) = (conflict, &current) {
            keep_backup(conn, change, row, &meta.origin, &change.origin)?;
        }
    }
    let op = match &change.row {
        Some(row) if change.op == "U" => {
            if current.as_ref() != Some(row) {
                write_row(conn, &change.tbl, &change.pk, row, current.is_some())?;
            }
            "U"
        }
        _ => {
            if current.is_some() {
                delete_row(conn, &change.tbl, &change.pk)?;
            }
            "D"
        }
    };
    set_meta(
        conn,
        &change.tbl,
        &change.pk,
        op,
        &change.changed_at,
        &change.origin,
    )?;
    Ok(if conflict {
        Outcome::Conflict
    } else {
        Outcome::Applied
    })
}

/// Applies a batch from `peer` and moves the peer's cursor to `last_seq`, all in one
/// transaction: a connection dropped mid-sync leaves nothing half-applied.
pub fn apply_batch(
    conn: &mut Connection,
    peer: &str,
    changes: &[Change],
    last_seq: i64,
) -> HostResult<ApplyReport> {
    let mut excluded: HashSet<(String, String)> = HashSet::new();
    for _ in 0..8 {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch("PRAGMA defer_foreign_keys = ON")?;
        tx.execute("INSERT OR IGNORE INTO sync_apply_guard (id) VALUES (1)", [])?;
        let me = device_id(&tx)?;
        let acked: i64 = tx
            .query_row(
                "SELECT acked_seq FROM sync_peers WHERE device_id = ?1",
                [peer],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let mut pending: Vec<Change> = retry_queue(&tx)?;
        pending.extend(changes.iter().cloned());
        let mut latest: BTreeMap<(String, String), Change> = BTreeMap::new();
        for change in pending {
            if table_pk(&change.tbl).is_none() {
                continue;
            }
            let key = (change.tbl.clone(), change.pk.clone());
            let newer = latest.get(&key).is_none_or(|old| {
                (&change.changed_at, &change.origin) >= (&old.changed_at, &old.origin)
            });
            if newer {
                latest.insert(key, change);
            }
        }
        let mut deletes: Vec<Change> = Vec::new();
        let mut upserts: Vec<Change> = Vec::new();
        for (key, change) in latest {
            if excluded.contains(&key) {
                continue;
            }
            if change.op == "U" && change.row.is_some() {
                upserts.push(change);
            } else {
                deletes.push(change);
            }
        }
        deletes.sort_by_key(|c| std::cmp::Reverse(rank(&c.tbl)));
        upserts.sort_by_key(|c| (rank(&c.tbl), c.seq));
        let mut queue: Vec<Change> = deletes.into_iter().chain(upserts).collect();
        let mut report = ApplyReport::default();
        let mut failed: Vec<(Change, String)>;
        // Further passes resolve order dependencies between triggers (for example a number
        // release needs its Trash row first). Stop when a pass makes no progress.
        loop {
            failed = Vec::new();
            let mut progress = false;
            for change in queue {
                tx.execute_batch("SAVEPOINT one")?;
                match apply_one(&tx, &change, acked, &me) {
                    Ok(outcome) => {
                        tx.execute_batch("RELEASE one")?;
                        progress = true;
                        tx.execute(
                            "UPDATE sync_problems SET resolved_at = ?3 WHERE tbl = ?1 AND pk = ?2
                             AND kind = 'refused' AND resolved_at IS NULL",
                            params![change.tbl, change.pk, now_iso()],
                        )?;
                        match outcome {
                            Outcome::Applied => report.applied += 1,
                            Outcome::Skipped => report.skipped += 1,
                            Outcome::Conflict => {
                                report.applied += 1;
                                report.conflicts += 1;
                            }
                        }
                    }
                    Err(error) => {
                        tx.execute_batch("ROLLBACK TO one; RELEASE one")?;
                        failed.push((change, error.to_string()));
                    }
                }
            }
            if failed.is_empty() || !progress {
                break;
            }
            queue = failed.iter().map(|(c, _)| c.clone()).collect();
        }
        // A record whose parent never arrived (or was refused) cannot be committed: set it
        // aside as a problem and apply the batch again without it.
        let orphans = foreign_key_orphans(&tx)?;
        if !orphans.is_empty() {
            drop(tx);
            let before = excluded.len();
            excluded.extend(orphans);
            if excluded.len() == before {
                return Err(crate::error::HostError::Io {
                    message: "sync_fk_loop".into(),
                });
            }
            continue;
        }
        for (change, detail) in &failed {
            record_problem(&tx, peer, "refused", change, detail)?;
            report.problems += 1;
        }
        for (tbl, pk) in &excluded {
            if let Some(change) = changes.iter().rev().find(|c| &c.tbl == tbl && &c.pk == pk) {
                record_problem(&tx, peer, "refused", change, "missing_parent")?;
                report.problems += 1;
            }
        }
        report.problems += flag_duplicate_numbers(&tx)?;
        tx.execute(
            "UPDATE sync_peers SET pulled_seq = max(pulled_seq, ?2) WHERE device_id = ?1",
            params![peer, last_seq],
        )?;
        tx.execute("DELETE FROM sync_apply_guard", [])?;
        tx.commit()?;
        return Ok(report);
    }
    Err(crate::error::HostError::Io {
        message: "sync_apply_gave_up".into(),
    })
}

/// Unresolved refused changes, retried with every batch.
fn retry_queue(conn: &Connection) -> HostResult<Vec<Change>> {
    let mut stmt = conn.prepare(
        "SELECT change_json FROM sync_problems WHERE kind = 'refused' AND resolved_at IS NULL",
    )?;
    let rows = stmt.query_map([], |r| r.get::<_, Option<String>>(0))?;
    let mut out = Vec::new();
    for json in rows {
        if let Some(change) = json?.and_then(|j| serde_json::from_str::<Change>(&j).ok()) {
            out.push(change);
        }
    }
    Ok(out)
}

fn foreign_key_orphans(conn: &Connection) -> HostResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare("PRAGMA foreign_key_check")?;
    let violations = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for (tbl, rowid) in violations {
        let Some(cols) = table_pk(&tbl) else { continue };
        let select = cols
            .iter()
            .map(|c| format!("\"{c}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!("SELECT json_array({select}) FROM \"{tbl}\" WHERE rowid = ?1");
        if let Some(pk) = conn
            .query_row(&sql, [rowid], |r| r.get::<_, String>(0))
            .optional()?
        {
            out.push((tbl, pk));
        }
    }
    Ok(out)
}

/// Two computers issued the same number: both documents are kept and flagged.
fn flag_duplicate_numbers(conn: &Connection) -> HostResult<u64> {
    let mut stmt = conn.prepare(
        "SELECT document_type, upper(display_number), json_group_array(id)
         FROM (SELECT * FROM documents ORDER BY id)
         WHERE display_number IS NOT NULL AND substr(display_number, 1, 4) <> 'XXX~'
         GROUP BY document_type, upper(display_number) HAVING count(*) > 1",
    )?;
    let clashes = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut added = 0;
    for (kind, number, ids) in clashes {
        added += conn.execute(
            "INSERT OR IGNORE INTO sync_problems (kind, tbl, pk, detail, created_at)
             VALUES ('duplicate_number', 'documents', ?1, ?2, ?3)",
            params![ids, format!("{kind} {number}"), now_iso()],
        )? as u64;
    }
    Ok(added)
}
