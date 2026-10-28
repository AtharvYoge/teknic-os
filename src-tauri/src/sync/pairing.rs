//! Pairing with a 6-digit code.
//!
//! SPAKE2 (symmetric, Ed25519 group) turns the short code into a 32-byte key; an eavesdropper
//! learns nothing and an active attacker gets exactly one guess, because the window closes after
//! the first attempt. Under that key (Noise NNpsk0) both computers send their device id, name
//! and long-term public key, which are then pinned in `sync_peers`.

use std::net::TcpStream;
use std::sync::Arc;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use spake2::{Ed25519Group, Identity, Password, Spake2};

use super::rows::now_iso;
use super::transport::{self, err};
use super::{hex, unhex, Engine};
use crate::error::HostResult;

const SPAKE_ID: &[u8] = b"TEKNIC OS pairing v1";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairHello {
    device_id: String,
    name: String,
    public_key: String,
    schema: u32,
}

fn me(engine: &Engine) -> PairHello {
    PairHello {
        device_id: engine.identity.device_id.clone(),
        name: engine.identity.name.clone(),
        public_key: hex(&engine.identity.public),
        schema: crate::database::migrations::MIGRATIONS
            .last()
            .map_or(0, |m| m.version),
    }
}

fn key_from(code: &str, theirs: &[u8], state: Spake2<Ed25519Group>) -> HostResult<[u8; 32]> {
    let _ = code;
    let key = state
        .finish(theirs)
        .map_err(|_| err("sync_pairing_failed"))?;
    key.try_into().map_err(|_| err("sync_pairing_failed"))
}

fn remember(engine: &Engine, peer: &PairHello, address: Option<&str>) -> HostResult<()> {
    if peer.device_id == engine.identity.device_id || unhex(&peer.public_key).is_none() {
        return Err(err("sync_pairing_failed"));
    }
    engine.connection()?.execute(
        "INSERT INTO sync_peers (device_id, name, public_key, address, paired_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (device_id) DO UPDATE SET name = excluded.name,
           public_key = excluded.public_key, address = coalesce(excluded.address, address)",
        params![
            peer.device_id,
            peer.name,
            peer.public_key,
            address,
            now_iso()
        ],
    )?;
    Ok(())
}

/// The computer showing the code.
pub fn host_accept(engine: &Arc<Engine>, mut stream: TcpStream) -> HostResult<()> {
    let Some(code) = engine.take_pairing_code() else {
        return Err(err("sync_not_pairing"));
    };
    let result = (|| {
        let (state, ours) = Spake2::<Ed25519Group>::start_symmetric(
            &Password::new(code.as_bytes()),
            &Identity::new(SPAKE_ID),
        );
        let theirs = transport::read_plain(&mut stream)?;
        transport::write_plain(&mut stream, &ours)?;
        let key = key_from(&code, &theirs, state)?;
        let mut channel = transport::pairing_channel(stream, &key, false)?;
        let peer: PairHello = channel.recv()?;
        channel.send(&me(engine))?;
        if peer.schema != me(engine).schema {
            return Err(err("sync_version_mismatch"));
        }
        remember(engine, &peer, None)?;
        Ok(peer.name)
    })();
    match &result {
        Ok(name) => engine.set_pairing_result(&format!("paired:{name}")),
        Err(_) => engine.set_pairing_result("failed"),
    }
    result.map(|_| engine.sync_soon())
}

/// The computer where the code is typed.
pub fn join(
    engine: &Arc<Engine>,
    mut stream: TcpStream,
    code: &str,
    address: &str,
) -> HostResult<String> {
    use std::io::Write;
    stream
        .set_read_timeout(Some(transport::IO_TIMEOUT))
        .map_err(|e| err(e.to_string()))?;
    stream.write_all(b"P").map_err(|e| err(e.to_string()))?;
    let (state, ours) = Spake2::<Ed25519Group>::start_symmetric(
        &Password::new(code.as_bytes()),
        &Identity::new(SPAKE_ID),
    );
    transport::write_plain(&mut stream, &ours)?;
    let theirs = transport::read_plain(&mut stream).map_err(|_| err("sync_pairing_failed"))?;
    let key = key_from(code, &theirs, state)?;
    let mut channel =
        transport::pairing_channel(stream, &key, true).map_err(|_| err("sync_pairing_failed"))?;
    channel.send(&me(engine))?;
    let peer: PairHello = channel.recv().map_err(|_| err("sync_pairing_failed"))?;
    if peer.schema != me(engine).schema {
        return Err(err("sync_version_mismatch"));
    }
    remember(engine, &peer, Some(address))?;
    Ok(peer.device_id)
}
