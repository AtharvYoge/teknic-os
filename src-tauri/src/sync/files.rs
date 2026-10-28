//! PDFs and customer copies: a content-hashed manifest (`sync_files`) with tombstones.
//!
//! Only `generated/` and `Customers/` are synced. Paths are stored relative to the data root
//! with `/` separators and are validated before any write, so a peer can never write outside
//! those two folders.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::rows::{device_id, now_iso};
use crate::error::{HostError, HostResult};

pub const SYNCED_FOLDERS: &[&str] = &["generated", "Customers"];
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const PARTIAL_SUFFIX: &str = ".sync-partial";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub path: String,
    pub hash: String,
    pub size: u64,
    pub deleted: bool,
    pub changed_at: String,
    pub origin: String,
    pub seq: i64,
}

fn io(error: std::io::Error) -> HostError {
    HostError::Io {
        message: error.to_string(),
    }
}

/// `generated/QTN-001.pdf` → `<root>/generated/QTN-001.pdf`, refusing anything that could leave
/// the two synced folders.
pub fn resolve(root: &Path, relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative);
    let mut components = path.components();
    let first = match components.next()? {
        Component::Normal(name) => name.to_str()?,
        _ => return None,
    };
    if !SYNCED_FOLDERS.contains(&first) || relative.contains('\\') {
        return None;
    }
    let mut out = root.join(first);
    let mut depth = 0;
    for component in components {
        match component {
            Component::Normal(name) => {
                let name = name.to_str()?;
                if name.starts_with('.') || name.ends_with(PARTIAL_SUFFIX) {
                    return None;
                }
                out.push(name);
                depth += 1;
            }
            _ => return None,
        }
    }
    (depth > 0).then_some(out)
}

pub fn hash_file(path: &Path) -> HostResult<String> {
    let mut hasher = blake3::Hasher::new();
    let mut file = fs::File::open(path).map_err(io)?;
    std::io::copy(&mut file, &mut hasher).map_err(io)?;
    Ok(hasher.finalize().to_hex().to_string())
}

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64)
}

fn walk(dir: &Path, relative: &str, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') || name.ends_with(PARTIAL_SUFFIX) {
            continue;
        }
        let path = entry.path();
        let rel = format!("{relative}/{name}");
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => walk(&path, &rel, out),
            Ok(kind) if kind.is_file() => out.push((rel, path)),
            _ => {}
        }
    }
}

fn next_seq(conn: &Connection) -> HostResult<i64> {
    Ok(conn.query_row(
        "SELECT coalesce(max(seq), 0) + 1 FROM sync_files",
        [],
        |r| r.get(0),
    )?)
}

/// Brings the manifest up to date with the folders: new or changed files get a new hash and
/// sequence number, vanished files become tombstones. Returns the number of entries changed.
pub fn scan(conn: &Connection, root: &Path) -> HostResult<u64> {
    let me = device_id(conn)?;
    let mut found = Vec::new();
    for folder in SYNCED_FOLDERS {
        walk(&root.join(folder), folder, &mut found);
    }
    let mut changed = 0;
    let mut seen = std::collections::HashSet::new();
    for (rel, path) in found {
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        seen.insert(rel.clone());
        let size = meta.len() as i64;
        let mtime = mtime_ms(&meta);
        let known: Option<(i64, i64, String, bool)> = conn
            .query_row(
                "SELECT size, mtime_ms, hash, deleted FROM sync_files WHERE path = ?1",
                [&rel],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? == 1)),
            )
            .optional()?;
        if let Some((s, m, _, false)) = &known {
            if *s == size && *m == mtime {
                continue;
            }
        }
        let Ok(hash) = hash_file(&path) else { continue };
        if let Some((_, _, old, false)) = &known {
            if *old == hash {
                conn.execute(
                    "UPDATE sync_files SET size = ?2, mtime_ms = ?3 WHERE path = ?1",
                    params![rel, size, mtime],
                )?;
                continue;
            }
        }
        conn.execute(
            "INSERT INTO sync_files (path, size, mtime_ms, hash, deleted, changed_at, origin, seq)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7)
             ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms,
               hash = excluded.hash, deleted = 0, changed_at = excluded.changed_at,
               origin = excluded.origin, seq = excluded.seq",
            params![rel, size, mtime, hash, now_iso(), me, next_seq(conn)?],
        )?;
        changed += 1;
    }
    let live: Vec<String> = {
        let mut stmt = conn.prepare("SELECT path FROM sync_files WHERE deleted = 0")?;
        let rows = stmt
            .query_map([], |r| r.get(0))?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    for rel in live {
        if !seen.contains(&rel) {
            conn.execute(
                "UPDATE sync_files SET deleted = 1, changed_at = ?2, origin = ?3, seq = ?4
                 WHERE path = ?1",
                params![rel, now_iso(), me, next_seq(conn)?],
            )?;
            changed += 1;
        }
    }
    Ok(changed)
}

pub fn collect(conn: &Connection, since: i64, limit: usize) -> HostResult<(Vec<FileEntry>, bool)> {
    let mut stmt = conn.prepare(
        "SELECT path, hash, size, deleted, changed_at, origin, seq FROM sync_files
         WHERE seq > ?1 ORDER BY seq LIMIT ?2",
    )?;
    let mut entries = stmt
        .query_map(params![since, limit as i64 + 1], |r| {
            Ok(FileEntry {
                path: r.get(0)?,
                hash: r.get(1)?,
                size: r.get::<_, i64>(2)? as u64,
                deleted: r.get::<_, i64>(3)? == 1,
                changed_at: r.get(4)?,
                origin: r.get(5)?,
                seq: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let more = entries.len() > limit;
    entries.truncate(limit);
    Ok((entries, more))
}

/// What to do with a peer's entry.
#[derive(Debug, PartialEq, Eq)]
pub enum FileAction {
    Nothing,
    Fetch,
    Delete,
}

pub fn decide(conn: &Connection, root: &Path, entry: &FileEntry) -> HostResult<FileAction> {
    let Some(path) = resolve(root, &entry.path) else {
        return Ok(FileAction::Nothing);
    };
    let local: Option<(String, String, String, bool)> = conn
        .query_row(
            "SELECT changed_at, origin, hash, deleted FROM sync_files WHERE path = ?1",
            [&entry.path],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? == 1)),
        )
        .optional()?;
    if let Some((at, origin, hash, deleted)) = &local {
        if (at.as_str(), origin.as_str()) >= (entry.changed_at.as_str(), entry.origin.as_str()) {
            return Ok(FileAction::Nothing);
        }
        if !entry.deleted && !deleted && *hash == entry.hash && path.is_file() {
            record(conn, &path, entry)?;
            return Ok(FileAction::Nothing);
        }
    }
    if entry.deleted {
        if path.is_file() {
            return Ok(FileAction::Delete);
        }
        record(conn, &path, entry)?;
        return Ok(FileAction::Nothing);
    }
    if entry.size > MAX_FILE_BYTES {
        return Ok(FileAction::Nothing);
    }
    Ok(FileAction::Fetch)
}

/// Stores the peer's entry as ours (after the file on disk matches it).
fn record(conn: &Connection, path: &Path, entry: &FileEntry) -> HostResult<()> {
    let (size, mtime) = fs::metadata(path)
        .map(|m| (m.len() as i64, mtime_ms(&m)))
        .unwrap_or((0, 0));
    conn.execute(
        "INSERT INTO sync_files (path, size, mtime_ms, hash, deleted, changed_at, origin, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms,
           hash = excluded.hash, deleted = excluded.deleted, changed_at = excluded.changed_at,
           origin = excluded.origin, seq = excluded.seq",
        params![
            entry.path,
            size,
            mtime,
            entry.hash,
            i64::from(entry.deleted),
            entry.changed_at,
            entry.origin,
            next_seq(conn)?
        ],
    )?;
    Ok(())
}

/// A copy of a local file that is about to be replaced while it had unsynced changes.
fn backup_name(path: &Path) -> PathBuf {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let stamp = crate::time::UtcTimestamp::now().compact();
    path.with_file_name(format!("{stem} (sync backup {stamp}){ext}"))
}

/// Writes fetched bytes after verifying their hash. A different local file is kept beside it.
pub fn store(conn: &Connection, root: &Path, entry: &FileEntry, bytes: &[u8]) -> HostResult<bool> {
    let Some(path) = resolve(root, &entry.path) else {
        return Ok(false);
    };
    if blake3::hash(bytes).to_hex().as_str() != entry.hash {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(io)?;
    }
    let partial = path.with_file_name(format!(
        "{}{PARTIAL_SUFFIX}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file")
    ));
    fs::write(&partial, bytes).map_err(io)?;
    if path.is_file() && hash_file(&path).ok().as_deref() != Some(entry.hash.as_str()) {
        let known: Option<String> = conn
            .query_row(
                "SELECT hash FROM sync_files WHERE path = ?1",
                [&entry.path],
                |r| r.get(0),
            )
            .optional()?;
        let on_disk = hash_file(&path).ok();
        if known.is_none() || known != on_disk {
            fs::copy(&path, backup_name(&path)).map_err(io)?;
        }
    }
    fs::rename(&partial, &path).map_err(io)?;
    record(conn, &path, entry)?;
    Ok(true)
}

/// Removes a file the peer deleted. A local file that changed since we last recorded it is kept.
pub fn remove(conn: &Connection, root: &Path, entry: &FileEntry) -> HostResult<()> {
    let Some(path) = resolve(root, &entry.path) else {
        return Ok(());
    };
    let known: Option<String> = conn
        .query_row(
            "SELECT hash FROM sync_files WHERE path = ?1",
            [&entry.path],
            |r| r.get(0),
        )
        .optional()?;
    if path.is_file() {
        let on_disk = hash_file(&path).ok();
        if known.is_some() && known == on_disk {
            fs::remove_file(&path).map_err(io)?;
        } else {
            fs::rename(&path, backup_name(&path)).map_err(io)?;
        }
    }
    record(conn, &path, entry)
}

pub fn read_for_peer(root: &Path, relative: &str) -> HostResult<Vec<u8>> {
    let path = resolve(root, relative).ok_or_else(|| HostError::Io {
        message: "sync_bad_path".into(),
    })?;
    let meta = fs::metadata(&path).map_err(io)?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(HostError::Io {
            message: "sync_file_too_large".into(),
        });
    }
    fs::read(&path).map_err(io)
}

pub fn set_pulled(conn: &Connection, peer: &str, seq: i64) -> HostResult<()> {
    conn.execute(
        "UPDATE sync_peers SET pulled_file_seq = max(pulled_file_seq, ?2) WHERE device_id = ?1",
        params![peer, seq],
    )?;
    Ok(())
}
