//! Encrypted, authenticated channel between two TEKNIC OS computers.
//!
//! Noise `IK` with X25519, ChaCha20-Poly1305 and BLAKE2s (the `snow` crate). The connecting
//! computer must already know the other's public key from pairing, and the listening computer
//! accepts only public keys of computers it paired with. Messages are JSON, split into Noise
//! frames of at most 65535 bytes.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Serialize;
use snow::{Builder, HandshakeState, TransportState};

use crate::error::{HostError, HostResult};

pub const SYNC_PATTERN: &str = "Noise_IK_25519_ChaChaPoly_BLAKE2s";
pub const PAIR_PATTERN: &str = "Noise_NNpsk0_25519_ChaChaPoly_BLAKE2s";
const PROLOGUE: &[u8] = b"TEKNIC OS sync v1";
const NOISE_MAX: usize = 65535;
const CHUNK: usize = NOISE_MAX - 16;
pub const MAX_MESSAGE: usize = 96 * 1024 * 1024;
pub const IO_TIMEOUT: Duration = Duration::from_secs(60);

pub fn err(message: impl Into<String>) -> HostError {
    HostError::Io {
        message: message.into(),
    }
}

fn noise(error: snow::Error) -> HostError {
    err(format!("sync_noise: {error}"))
}

pub struct Keypair {
    pub private: Vec<u8>,
    pub public: Vec<u8>,
}

pub fn generate_keypair() -> HostResult<Keypair> {
    let pair = Builder::new(SYNC_PATTERN.parse().map_err(noise)?)
        .generate_keypair()
        .map_err(noise)?;
    Ok(Keypair {
        private: pair.private,
        public: pair.public,
    })
}

fn write_raw(stream: &mut TcpStream, bytes: &[u8]) -> HostResult<()> {
    let len = u16::try_from(bytes.len()).map_err(|_| err("sync_frame_too_large"))?;
    stream
        .write_all(&len.to_be_bytes())
        .map_err(|e| err(e.to_string()))?;
    stream.write_all(bytes).map_err(|e| err(e.to_string()))
}

fn read_raw(stream: &mut TcpStream) -> HostResult<Vec<u8>> {
    let mut len = [0u8; 2];
    stream
        .read_exact(&mut len)
        .map_err(|e| err(e.to_string()))?;
    let mut buf = vec![0u8; usize::from(u16::from_be_bytes(len))];
    stream
        .read_exact(&mut buf)
        .map_err(|e| err(e.to_string()))?;
    Ok(buf)
}

pub struct Channel {
    stream: TcpStream,
    transport: TransportState,
}

impl Channel {
    pub fn remote_static(&self) -> Option<Vec<u8>> {
        self.transport.get_remote_static().map(<[u8]>::to_vec)
    }

    pub fn send<T: Serialize>(&mut self, message: &T) -> HostResult<()> {
        let plain = serde_json::to_vec(message).map_err(|e| err(e.to_string()))?;
        if plain.len() > MAX_MESSAGE {
            return Err(err("sync_message_too_large"));
        }
        let mut header = vec![0u8; 4 + 16];
        let n = self
            .transport
            .write_message(&(plain.len() as u32).to_be_bytes(), &mut header)
            .map_err(noise)?;
        write_raw(&mut self.stream, &header[..n])?;
        let mut buf = vec![0u8; NOISE_MAX];
        for chunk in plain.chunks(CHUNK) {
            let n = self
                .transport
                .write_message(chunk, &mut buf)
                .map_err(noise)?;
            write_raw(&mut self.stream, &buf[..n])?;
        }
        self.stream.flush().map_err(|e| err(e.to_string()))
    }

    pub fn recv<T: DeserializeOwned>(&mut self) -> HostResult<T> {
        let mut buf = vec![0u8; NOISE_MAX];
        let header = read_raw(&mut self.stream)?;
        let n = self
            .transport
            .read_message(&header, &mut buf)
            .map_err(noise)?;
        if n != 4 {
            return Err(err("sync_bad_header"));
        }
        let total = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
        if total > MAX_MESSAGE {
            return Err(err("sync_message_too_large"));
        }
        let mut plain = Vec::with_capacity(total);
        while plain.len() < total {
            let frame = read_raw(&mut self.stream)?;
            let n = self
                .transport
                .read_message(&frame, &mut buf)
                .map_err(noise)?;
            plain.extend_from_slice(&buf[..n]);
        }
        if plain.len() != total {
            return Err(err("sync_bad_length"));
        }
        serde_json::from_slice(&plain).map_err(|e| err(format!("sync_bad_message: {e}")))
    }

    /// Closes the socket (used by tests to simulate a dropped connection).
    pub fn shutdown(&self) {
        let _ = self.stream.shutdown(std::net::Shutdown::Both);
    }
}

fn finish(mut stream: TcpStream, mut hs: HandshakeState) -> HostResult<Channel> {
    let mut buf = vec![0u8; NOISE_MAX];
    while !hs.is_handshake_finished() {
        if hs.is_my_turn() {
            let n = hs.write_message(&[], &mut buf).map_err(noise)?;
            write_raw(&mut stream, &buf[..n])?;
        } else {
            let msg = read_raw(&mut stream)?;
            hs.read_message(&msg, &mut buf).map_err(noise)?;
        }
    }
    Ok(Channel {
        stream,
        transport: hs.into_transport_mode().map_err(noise)?,
    })
}

fn prepare(stream: &TcpStream) -> HostResult<()> {
    stream
        .set_read_timeout(Some(IO_TIMEOUT))
        .map_err(|e| err(e.to_string()))?;
    stream
        .set_write_timeout(Some(IO_TIMEOUT))
        .map_err(|e| err(e.to_string()))?;
    stream.set_nodelay(true).map_err(|e| err(e.to_string()))
}

/// Connects to a paired computer whose public key we pinned at pairing time.
pub fn connect_sync(
    mut stream: TcpStream,
    private: &[u8],
    remote_public: &[u8],
) -> HostResult<Channel> {
    prepare(&stream)?;
    stream.write_all(b"S").map_err(|e| err(e.to_string()))?;
    let hs = Builder::new(SYNC_PATTERN.parse().map_err(noise)?)
        .prologue(PROLOGUE)
        .map_err(noise)?
        .local_private_key(private)
        .map_err(noise)?
        .remote_public_key(remote_public)
        .map_err(noise)?
        .build_initiator()
        .map_err(noise)?;
    finish(stream, hs)
}

/// Accepts a sync connection (after the mode byte); the caller checks `remote_static` against
/// the paired computers before answering anything.
pub fn accept_sync(stream: TcpStream, private: &[u8]) -> HostResult<Channel> {
    prepare(&stream)?;
    let hs = Builder::new(SYNC_PATTERN.parse().map_err(noise)?)
        .prologue(PROLOGUE)
        .map_err(noise)?
        .local_private_key(private)
        .map_err(noise)?
        .build_responder()
        .map_err(noise)?;
    finish(stream, hs)
}

/// The pairing channel: keyed by the SPAKE2 secret, so only someone who knows the code can
/// complete it.
pub fn pairing_channel(stream: TcpStream, key: &[u8; 32], initiator: bool) -> HostResult<Channel> {
    prepare(&stream)?;
    let builder = Builder::new(PAIR_PATTERN.parse().map_err(noise)?)
        .prologue(PROLOGUE)
        .map_err(noise)?
        .psk(0, key)
        .map_err(noise)?;
    let hs = if initiator {
        builder.build_initiator()
    } else {
        builder.build_responder()
    }
    .map_err(noise)?;
    finish(stream, hs)
}

pub fn write_plain(stream: &mut TcpStream, bytes: &[u8]) -> HostResult<()> {
    write_raw(stream, bytes)
}

pub fn read_plain(stream: &mut TcpStream) -> HostResult<Vec<u8>> {
    read_raw(stream)
}
