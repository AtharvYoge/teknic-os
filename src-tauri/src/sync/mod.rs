//! Two-way LAN sync between paired TEKNIC OS computers. See docs/sync.md.
//!
//! - Discovery: mDNS/DNS-SD `_teknicos._tcp` (`discovery`).
//! - Pairing: a 6-digit code shown on one computer and typed on the other; SPAKE2 turns it into
//!   a strong shared key without ever sending it, and the computers swap long-term public keys
//!   under that key (`pairing`).
//! - Transport: Noise IK with the pinned keys (`transport`). Unpaired computers get nothing.
//! - Data: the per-record change log of migration 0026 (`rows`) and the PDF manifest (`files`).

pub mod discovery;
pub mod files;
pub mod pairing;
pub mod rows;
pub mod session;
pub mod transport;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::database::open_connection;
use crate::error::{HostError, HostResult};
use crate::filesystem::AppPaths;
use transport::err;

pub const DEFAULT_PORT: u16 = 47321;
const SYNC_INTERVAL: Duration = Duration::from_secs(20);
const PAIRING_WINDOW: Duration = Duration::from_secs(180);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const KEYRING_SERVICE: &str = "TEKNIC OS sync";

/// Where this computer's private sync key lives. Production: the OS keyring.
pub trait KeyStore: Send + Sync {
    fn load(&self, account: &str) -> Result<Option<String>, String>;
    fn save(&self, account: &str, value: &str) -> Result<(), String>;
}

pub struct KeyringStore;

impl KeyStore for KeyringStore {
    fn load(&self, account: &str) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn save(&self, account: &str, value: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account).map_err(|e| e.to_string())?;
        entry.set_password(value).map_err(|e| e.to_string())
    }
}

/// Test-only key store.
#[derive(Default)]
#[cfg(test)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

#[cfg(test)]
impl KeyStore for MemoryStore {
    fn load(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self
            .0
            .lock()
            .map_err(|e| e.to_string())?
            .get(account)
            .cloned())
    }

    fn save(&self, account: &str, value: &str) -> Result<(), String> {
        self.0
            .lock()
            .map_err(|e| e.to_string())?
            .insert(account.into(), value.into());
        Ok(())
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
        .collect()
}

pub struct Identity {
    pub device_id: String,
    pub name: String,
    pub private: Vec<u8>,
    pub public: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovered {
    pub device_id: String,
    pub name: String,
    pub address: String,
}

struct Pairing {
    code: String,
    expires: Instant,
}

#[derive(Default)]
struct Shared {
    pairing: Option<Pairing>,
    discovered: HashMap<String, (Discovered, Instant)>,
    syncing: bool,
    last_error: Option<String>,
    pairing_result: Option<String>,
}

pub struct Config {
    pub db_path: PathBuf,
    pub data_root: PathBuf,
    pub paths: Option<AppPaths>,
    pub port: u16,
    pub discovery: bool,
}

pub struct Engine {
    pub config: Config,
    pub identity: Identity,
    shared: Mutex<Shared>,
    wake: Condvar,
    apply_lock: Mutex<()>,
    port: AtomicU16,
    stopped: AtomicBool,
    on_change: Box<dyn Fn() + Send + Sync>,
    /// Tests: serve this many batches, then drop the connection.
    pub drop_after_batches: Mutex<Option<usize>>,
    discovery: Mutex<Option<discovery::Discovery>>,
}

fn device_name(conn: &Connection) -> HostResult<String> {
    if let Some(name) = conn
        .query_row(
            "SELECT value FROM sync_state WHERE key = 'device_name'",
            [],
            |r| r.get(0),
        )
        .optional()?
    {
        return Ok(name);
    }
    let name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| {
            if cfg!(target_os = "macos") {
                "Mac".into()
            } else {
                "Computer".into()
            }
        });
    Ok(name)
}

pub fn load_identity(conn: &Connection, keys: &dyn KeyStore) -> HostResult<Identity> {
    let device_id = rows::device_id(conn)?;
    let account = format!("sync-key-{device_id}");
    let stored = keys
        .load(&account)
        .map_err(|e| err(format!("sync_keyring: {e}")))?;
    let pair = stored.and_then(|value| {
        let (private, public) = value.split_once(':')?;
        Some((unhex(private)?, unhex(public)?))
    });
    let (private, public) = match pair {
        Some(pair) => pair,
        None => {
            let pair = transport::generate_keypair()?;
            let value = format!("{}:{}", hex(&pair.private), hex(&pair.public));
            keys.save(&account, &value)
                .map_err(|e| err(format!("sync_keyring: {e}")))?;
            (pair.private, pair.public)
        }
    };
    Ok(Identity {
        device_id,
        name: device_name(conn)?,
        private,
        public,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerStatus {
    pub device_id: String,
    pub name: String,
    pub address: Option<String>,
    pub online: bool,
    pub paired_at: String,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemStatus {
    pub id: i64,
    pub kind: String,
    pub tbl: String,
    pub pk: String,
    pub detail: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictStatus {
    pub id: i64,
    pub tbl: String,
    pub pk: String,
    pub kept_origin: String,
    pub detected_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub device_id: String,
    pub device_name: String,
    pub port: u16,
    pub syncing: bool,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub pairing_code: Option<String>,
    pub pairing_seconds_left: Option<u64>,
    pub pairing_result: Option<String>,
    pub peers: Vec<PeerStatus>,
    pub discovered: Vec<Discovered>,
    pub problems: Vec<ProblemStatus>,
    pub conflicts: Vec<ConflictStatus>,
    pub backup_path: Option<String>,
}

impl Engine {
    pub fn new(
        config: Config,
        keys: &dyn KeyStore,
        on_change: Box<dyn Fn() + Send + Sync>,
    ) -> HostResult<Arc<Self>> {
        let conn = open_connection(&config.db_path)?;
        let identity = load_identity(&conn, keys)?;
        Ok(Arc::new(Self {
            port: AtomicU16::new(config.port),
            config,
            identity,
            shared: Mutex::new(Shared::default()),
            wake: Condvar::new(),
            apply_lock: Mutex::new(()),
            stopped: AtomicBool::new(false),
            on_change,
            drop_after_batches: Mutex::new(None),
            discovery: Mutex::new(None),
        }))
    }

    pub fn connection(&self) -> HostResult<Connection> {
        open_connection(&self.config.db_path)
    }

    fn shared(&self) -> std::sync::MutexGuard<'_, Shared> {
        self.shared
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn port(&self) -> u16 {
        self.port.load(Ordering::SeqCst)
    }

    pub(crate) fn lock_apply(&self) -> std::sync::MutexGuard<'_, ()> {
        self.apply_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn changed(&self) {
        (self.on_change)();
    }

    /// Binds the listener (falling back to any free port), starts discovery and the
    /// background exchange.
    pub fn start(self: &Arc<Self>) -> HostResult<()> {
        let listener = TcpListener::bind(("0.0.0.0", self.port()))
            .or_else(|_| TcpListener::bind(("0.0.0.0", 0)))
            .map_err(|e| err(e.to_string()))?;
        let port = listener
            .local_addr()
            .map_err(|e| err(e.to_string()))?
            .port();
        self.port.store(port, Ordering::SeqCst);
        let engine = Arc::clone(self);
        std::thread::Builder::new()
            .name("sync-listener".into())
            .spawn(move || engine.listen(listener))
            .map_err(|e| err(e.to_string()))?;
        if self.config.discovery {
            match discovery::Discovery::start(Arc::clone(self)) {
                Ok(d) => *self.discovery.lock().unwrap_or_else(|p| p.into_inner()) = Some(d),
                Err(error) => log::warn!("Sync discovery unavailable: {error}"),
            }
        }
        let engine = Arc::clone(self);
        std::thread::Builder::new()
            .name("sync-loop".into())
            .spawn(move || engine.run_loop())
            .map_err(|e| err(e.to_string()))?;
        log::info!(
            "Sync listening on port {port} as {}",
            self.identity.device_id
        );
        Ok(())
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.wake.notify_all();
        if let Some(d) = self
            .discovery
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take()
        {
            d.stop();
        }
        // Unblock accept().
        let _ = TcpStream::connect_timeout(
            &SocketAddr::from(([127, 0, 0, 1], self.port())),
            Duration::from_millis(200),
        );
    }

    fn listen(self: Arc<Self>, listener: TcpListener) {
        for stream in listener.incoming() {
            if self.stopped.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = stream else { continue };
            let engine = Arc::clone(&self);
            let _ = std::thread::Builder::new()
                .name("sync-connection".into())
                .spawn(move || {
                    if let Err(error) = engine.handle(stream) {
                        log::info!("Sync connection ended: {error}");
                    }
                });
        }
    }

    fn handle(self: &Arc<Self>, mut stream: TcpStream) -> HostResult<()> {
        use std::io::Read;
        stream
            .set_read_timeout(Some(transport::IO_TIMEOUT))
            .map_err(|e| err(e.to_string()))?;
        let mut mode = [0u8; 1];
        stream
            .read_exact(&mut mode)
            .map_err(|e| err(e.to_string()))?;
        match &mode {
            b"S" => {
                let channel = transport::accept_sync(stream, &self.identity.private)?;
                let remote = channel.remote_static().ok_or_else(|| err("sync_no_key"))?;
                let peer = self
                    .peer_by_key(&remote)?
                    .ok_or_else(|| err("sync_not_paired"))?;
                session::run(self, channel, &peer, false)
            }
            b"P" => pairing::host_accept(self, stream),
            _ => Err(err("sync_bad_mode")),
        }
    }

    fn peer_by_key(&self, public: &[u8]) -> HostResult<Option<String>> {
        let conn = self.connection()?;
        Ok(conn
            .query_row(
                "SELECT device_id FROM sync_peers WHERE public_key = ?1",
                [hex(public)],
                |r| r.get(0),
            )
            .optional()?)
    }

    fn run_loop(self: Arc<Self>) {
        loop {
            {
                let shared = self.shared();
                let _unused = self
                    .wake
                    .wait_timeout(shared, SYNC_INTERVAL)
                    .unwrap_or_else(|p| p.into_inner());
            }
            if self.stopped.load(Ordering::SeqCst) {
                break;
            }
            if let Err(error) = self.sync_all() {
                log::warn!("Sync failed: {error}");
            }
        }
    }

    pub fn sync_soon(&self) {
        self.wake.notify_all();
    }

    pub fn note_discovered(&self, found: Discovered) {
        if found.device_id == self.identity.device_id {
            return;
        }
        if let Ok(conn) = self.connection() {
            let _ = conn.execute(
                "UPDATE sync_peers SET address = ?2 WHERE device_id = ?1",
                params![found.device_id, found.address],
            );
        }
        self.shared()
            .discovered
            .insert(found.device_id.clone(), (found, Instant::now()));
    }

    pub fn forget_discovered(&self, device_id: &str) {
        self.shared().discovered.remove(device_id);
    }

    /// Backs up the database once, before the very first exchange.
    fn backup_before_first_sync(&self, conn: &Connection) -> HostResult<()> {
        let done: Option<String> = conn
            .query_row(
                "SELECT value FROM sync_state WHERE key = 'pre_sync_backup'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if done.is_some() {
            return Ok(());
        }
        let path = match &self.config.paths {
            Some(paths) => {
                let destination = paths.backups.join("before-first-sync");
                let report = crate::backup::create_backup_as(
                    paths,
                    &destination,
                    env!("CARGO_PKG_VERSION"),
                    crate::time::UtcTimestamp::now(),
                    None,
                )?;
                log::info!("Backup before first sync: {}", report.path.display());
                report.path.display().to_string()
            }
            None => "test".into(),
        };
        conn.execute(
            "INSERT OR REPLACE INTO sync_state (key, value) VALUES ('pre_sync_backup', ?1)",
            [path],
        )?;
        Ok(())
    }

    /// One exchange with every paired computer that can be reached.
    pub fn sync_all(self: &Arc<Self>) -> HostResult<()> {
        let conn = self.connection()?;
        let peers: Vec<(String, Option<String>)> = {
            let mut stmt = conn.prepare("SELECT device_id, address FROM sync_peers")?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        if peers.is_empty() {
            return Ok(());
        }
        self.backup_before_first_sync(&conn)?;
        for (peer, stored) in peers {
            let address = self
                .shared()
                .discovered
                .get(&peer)
                .map(|(d, _)| d.address.clone())
                .or(stored);
            let Some(address) = address else { continue };
            let result = self.sync_with(&peer, &address);
            let error = result.as_ref().err().map(ToString::to_string);
            conn.execute(
                "UPDATE sync_peers SET last_error = ?2,
                   last_sync_at = CASE WHEN ?2 IS NULL THEN ?3 ELSE last_sync_at END
                 WHERE device_id = ?1",
                params![peer, error, rows::now_iso()],
            )?;
            self.shared().last_error = error;
        }
        Ok(())
    }

    pub fn sync_with(self: &Arc<Self>, peer: &str, address: &str) -> HostResult<()> {
        let conn = self.connection()?;
        let key: String = conn.query_row(
            "SELECT public_key FROM sync_peers WHERE device_id = ?1",
            [peer],
            |r| r.get(0),
        )?;
        let key = unhex(&key).ok_or_else(|| err("sync_bad_key"))?;
        self.shared().syncing = true;
        let result = (|| {
            let stream = connect(address)?;
            let channel = transport::connect_sync(stream, &self.identity.private, &key)?;
            session::run(self, channel, peer, true)
        })();
        self.shared().syncing = false;
        result
    }

    pub fn status(&self) -> HostResult<SyncStatus> {
        let conn = self.connection()?;
        let shared = self.shared();
        let online = |id: &str| {
            shared
                .discovered
                .get(id)
                .is_some_and(|(_, seen)| seen.elapsed() < Duration::from_secs(300))
        };
        let mut stmt = conn.prepare(
            "SELECT device_id, name, address, paired_at, last_sync_at, last_error
             FROM sync_peers ORDER BY paired_at",
        )?;
        let peers = stmt
            .query_map([], |r| {
                Ok(PeerStatus {
                    device_id: r.get(0)?,
                    name: r.get(1)?,
                    address: r.get(2)?,
                    online: false,
                    paired_at: r.get(3)?,
                    last_sync_at: r.get(4)?,
                    last_error: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .map(|mut p| {
                p.online = online(&p.device_id);
                p
            })
            .collect::<Vec<_>>();
        let paired: Vec<&str> = peers.iter().map(|p| p.device_id.as_str()).collect();
        let discovered = shared
            .discovered
            .values()
            .filter(|(d, seen)| {
                !paired.contains(&d.device_id.as_str()) && seen.elapsed() < Duration::from_secs(300)
            })
            .map(|(d, _)| d.clone())
            .collect();
        let mut stmt = conn.prepare(
            "SELECT id, kind, tbl, pk, detail, created_at FROM sync_problems
             WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 200",
        )?;
        let problems = stmt
            .query_map([], |r| {
                Ok(ProblemStatus {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    tbl: r.get(2)?,
                    pk: r.get(3)?,
                    detail: r.get(4)?,
                    created_at: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut stmt = conn.prepare(
            "SELECT id, tbl, pk, kept_origin, detected_at FROM sync_conflicts
             WHERE status = 'REVIEW_REQUIRED' ORDER BY id DESC LIMIT 200",
        )?;
        let conflicts = stmt
            .query_map([], |r| {
                Ok(ConflictStatus {
                    id: r.get(0)?,
                    tbl: r.get(1)?,
                    pk: r.get(2)?,
                    kept_origin: r.get(3)?,
                    detected_at: r.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let backup_path = conn
            .query_row(
                "SELECT value FROM sync_state WHERE key = 'pre_sync_backup'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let pairing = shared
            .pairing
            .as_ref()
            .filter(|p| p.expires > Instant::now());
        Ok(SyncStatus {
            device_id: self.identity.device_id.clone(),
            device_name: self.identity.name.clone(),
            port: self.port(),
            syncing: shared.syncing,
            last_sync_at: peers.iter().filter_map(|p| p.last_sync_at.clone()).max(),
            last_error: shared.last_error.clone(),
            pairing_code: pairing.map(|p| p.code.clone()),
            pairing_seconds_left: pairing.map(|p| {
                p.expires
                    .saturating_duration_since(Instant::now())
                    .as_secs()
            }),
            pairing_result: shared.pairing_result.clone(),
            peers,
            discovered,
            problems,
            conflicts,
            backup_path,
        })
    }

    /// Opens a pairing window and returns its code.
    pub fn pair_start(&self) -> HostResult<String> {
        use rand_core::RngCore;
        let code = format!("{:06}", rand_core::OsRng.next_u32() % 1_000_000);
        let mut shared = self.shared();
        shared.pairing = Some(Pairing {
            code: code.clone(),
            expires: Instant::now() + PAIRING_WINDOW,
        });
        shared.pairing_result = None;
        Ok(code)
    }

    pub fn pair_cancel(&self) {
        self.shared().pairing = None;
    }

    /// The open pairing code, consumed by the first attempt (right or wrong), so a code
    /// cannot be guessed by trying many.
    pub(crate) fn take_pairing_code(&self) -> Option<String> {
        let mut shared = self.shared();
        let pairing = shared.pairing.take()?;
        (pairing.expires > Instant::now()).then_some(pairing.code)
    }

    pub(crate) fn set_pairing_result(&self, result: &str) {
        self.shared().pairing_result = Some(result.into());
    }

    pub fn pair_join(self: &Arc<Self>, address: &str, code: &str) -> HostResult<String> {
        let code = code.trim();
        if code.len() != 6 || !code.chars().all(|c| c.is_ascii_digit()) {
            return Err(err("sync_bad_code"));
        }
        let stream = connect(address)?;
        let peer = pairing::join(self, stream, code, address)?;
        self.sync_soon();
        Ok(peer)
    }

    pub fn unpair(&self, device_id: &str) -> HostResult<()> {
        self.connection()?
            .execute("DELETE FROM sync_peers WHERE device_id = ?1", [device_id])?;
        Ok(())
    }

    pub fn resolve(&self, kind: &str, id: i64) -> HostResult<()> {
        let conn = self.connection()?;
        let sql = match kind {
            "conflict" => {
                "UPDATE sync_conflicts SET status = 'RESOLVED', resolved_at = ?2 WHERE id = ?1"
            }
            "problem" => "UPDATE sync_problems SET resolved_at = ?2 WHERE id = ?1",
            _ => return Err(err("sync_bad_kind")),
        };
        conn.execute(sql, params![id, rows::now_iso()])?;
        Ok(())
    }
}

pub fn connect(address: &str) -> HostResult<TcpStream> {
    let addrs: Vec<SocketAddr> = address
        .to_socket_addrs()
        .map_err(|_| err("sync_bad_address"))?
        .collect();
    let mut last: Option<HostError> = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(stream) => return Ok(stream),
            Err(error) => last = Some(err(format!("sync_unreachable: {error}"))),
        }
    }
    Err(last.unwrap_or_else(|| err("sync_bad_address")))
}
