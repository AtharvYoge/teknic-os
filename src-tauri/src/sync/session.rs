//! One sync exchange over an authenticated channel. The connecting computer pulls first, then
//! hands the turn over and serves the other computer's pulls.

use std::sync::Arc;

use base64::Engine as _;
use rusqlite::params;
use serde::{Deserialize, Serialize};

use super::files::{self, FileAction, FileEntry};
use super::rows::{self, Change};
use super::transport::{err, Channel};
use super::Engine;
use crate::error::HostResult;

const BATCH: usize = 400;
const FILE_BATCH: usize = 200;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum Msg {
    Hello {
        device_id: String,
        schema: u32,
    },
    Pull {
        since: i64,
        limit: usize,
    },
    Batch {
        changes: Vec<Change>,
        last_seq: i64,
        more: bool,
    },
    FilesSince {
        since: i64,
    },
    FileList {
        entries: Vec<FileEntry>,
        last_seq: i64,
        more: bool,
    },
    GetFile {
        path: String,
    },
    FileData {
        data: String,
    },
    Missing,
    Turn,
    Done,
    Refused {
        code: String,
    },
}

fn schema() -> u32 {
    crate::database::migrations::MIGRATIONS
        .last()
        .map_or(0, |m| m.version)
}

pub fn run(engine: &Arc<Engine>, mut ch: Channel, peer: &str, initiator: bool) -> HostResult<()> {
    let hello = Msg::Hello {
        device_id: engine.identity.device_id.clone(),
        schema: schema(),
    };
    let theirs: Msg = if initiator {
        ch.send(&hello)?;
        ch.recv()?
    } else {
        let theirs = ch.recv()?;
        ch.send(&hello)?;
        theirs
    };
    match theirs {
        Msg::Hello {
            device_id,
            schema: s,
        } if device_id == peer && s == schema() => {}
        Msg::Hello { .. } => {
            return Err(err("sync_version_mismatch"));
        }
        _ => return Err(err("sync_protocol")),
    }
    {
        let conn = engine.connection()?;
        files::scan(&conn, &engine.config.data_root)?;
    }
    if initiator {
        pull(engine, &mut ch, peer)?;
        ch.send(&Msg::Turn)?;
        serve(engine, &mut ch, peer)?;
    } else {
        serve(engine, &mut ch, peer)?;
        pull(engine, &mut ch, peer)?;
        ch.send(&Msg::Done)?;
    }
    Ok(())
}

fn pull(engine: &Arc<Engine>, ch: &mut Channel, peer: &str) -> HostResult<()> {
    let mut conn = engine.connection()?;
    let mut changed = false;
    loop {
        let since: i64 = conn.query_row(
            "SELECT pulled_seq FROM sync_peers WHERE device_id = ?1",
            [peer],
            |r| r.get(0),
        )?;
        ch.send(&Msg::Pull {
            since,
            limit: BATCH,
        })?;
        let Msg::Batch {
            changes,
            last_seq,
            more,
        } = ch.recv()?
        else {
            return Err(err("sync_protocol"));
        };
        if !changes.is_empty() {
            let _guard = engine.lock_apply();
            let report = rows::apply_batch(&mut conn, peer, &changes, last_seq)?;
            changed |= report.applied > 0;
        }
        if !more {
            break;
        }
    }
    loop {
        let since: i64 = conn.query_row(
            "SELECT pulled_file_seq FROM sync_peers WHERE device_id = ?1",
            [peer],
            |r| r.get(0),
        )?;
        ch.send(&Msg::FilesSince { since })?;
        let Msg::FileList {
            entries,
            last_seq,
            more,
        } = ch.recv()?
        else {
            return Err(err("sync_protocol"));
        };
        let root = &engine.config.data_root;
        for entry in &entries {
            match files::decide(&conn, root, entry)? {
                FileAction::Nothing => {}
                FileAction::Delete => {
                    files::remove(&conn, root, entry)?;
                    changed = true;
                }
                FileAction::Fetch => {
                    ch.send(&Msg::GetFile {
                        path: entry.path.clone(),
                    })?;
                    match ch.recv()? {
                        Msg::FileData { data } => {
                            let bytes = base64::engine::general_purpose::STANDARD
                                .decode(data)
                                .map_err(|_| err("sync_bad_file"))?;
                            changed |= files::store(&conn, root, entry, &bytes)?;
                        }
                        Msg::Missing => {}
                        _ => return Err(err("sync_protocol")),
                    }
                }
            }
        }
        files::set_pulled(&conn, peer, last_seq)?;
        if !more {
            break;
        }
    }
    if changed {
        engine.changed();
    }
    Ok(())
}

fn serve(engine: &Arc<Engine>, ch: &mut Channel, peer: &str) -> HostResult<()> {
    let conn = engine.connection()?;
    let mut served = 0usize;
    loop {
        match ch.recv()? {
            Msg::Pull { since, limit } => {
                conn.execute(
                    "UPDATE sync_peers SET acked_seq = max(acked_seq, ?2) WHERE device_id = ?1",
                    params![peer, since],
                )?;
                let drop_after = *engine
                    .drop_after_batches
                    .lock()
                    .unwrap_or_else(|p| p.into_inner());
                if drop_after.is_some_and(|n| served >= n) {
                    ch.shutdown();
                    return Err(err("sync_test_dropped"));
                }
                let (changes, more) = rows::collect(&conn, since, limit.clamp(1, BATCH))?;
                let last_seq = changes.last().map_or(since, |c| c.seq);
                ch.send(&Msg::Batch {
                    changes,
                    last_seq,
                    more,
                })?;
                served += 1;
            }
            Msg::FilesSince { since } => {
                let (entries, more) = files::collect(&conn, since, FILE_BATCH)?;
                let last_seq = entries.last().map_or(since, |e| e.seq);
                ch.send(&Msg::FileList {
                    entries,
                    last_seq,
                    more,
                })?;
            }
            Msg::GetFile { path } => match files::read_for_peer(&engine.config.data_root, &path) {
                Ok(bytes) => ch.send(&Msg::FileData {
                    data: base64::engine::general_purpose::STANDARD.encode(bytes),
                })?,
                Err(_) => ch.send(&Msg::Missing)?,
            },
            Msg::Turn | Msg::Done => return Ok(()),
            _ => return Err(err("sync_protocol")),
        }
    }
}
