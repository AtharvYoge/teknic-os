# LAN sync

Two or more TEKNIC OS computers (Windows or Mac) on the same local network keep one set of company
data. Every computer has its own complete database and works fully offline; when paired computers
can reach each other they exchange changes in the background (every 20 seconds, and right after a
pairing or **Sync now**). Nothing goes through the internet or a server.

## Pairing

1. Install the same TEKNIC OS version on both computers and sign in as the owner on each.
2. On computer A open **System → Sync** and choose **Show pairing code**. A 6-digit code appears for
   3 minutes.
3. On computer B open **Sync**. Computer A usually appears under "Computers found on the network";
   click it (or type its address, for example `192.168.1.20:47321`). Type the code and choose **Pair**.
4. Both computers show each other under **Paired computers**. The first sync starts at once.

Each code works for exactly one attempt: a wrong code closes the window and a new code must be shown.
**Unpair** stops syncing with that computer; data already copied stays.

The first time a computer syncs it first writes a full backup to `backups/before-first-sync/`
(shown on the Sync screen).

**Windows firewall.** The first time TEKNIC OS listens, Windows asks whether to allow it on private
networks. Choose **Allow** for private networks. Sync uses TCP port 47321 (or another free port if
that one is taken; discovery announces the actual port) and mDNS (UDP 5353).

## What syncs

| Syncs | Never syncs |
|---|---|
| Documents: drafts, finalized documents, revisions, cancellations, Trash, permanent deletes, numbering | Sign-in sessions (`users.session_hash`) |
| Generated PDFs (`generated/`) and customer folders (`Customers/`) | AI provider keys and `ai.*` settings (each computer keeps its own) |
| Customers, contacts, addresses, aliases; machines/products and prices | Document Vault imports (`historical_*`) and their original files |
| Company profile, settings, designs, users and roles (including password hashes), audit log | The sync keys and pairing records themselves |

## How it works

- **Change log.** Migration 0026 adds triggers that record, for every synced record, its last change
  (current state or a tombstone), when, on which computer (device id) and a local sequence number in
  `sync_rows`. Files are tracked in `sync_files` by BLAKE3 hash.
- **Discovery.** mDNS / DNS-SD service `_teknicos._tcp` (pure Rust `mdns-sd`; no Bonjour install).
- **Pairing.** SPAKE2 turns the 6-digit code into a strong key without revealing the code; an
  attacker gets one guess per code. Under that key both sides exchange their long-term Curve25519
  public keys, which are pinned.
- **Transport.** Noise `IK` (X25519, ChaCha20-Poly1305, BLAKE2s). A computer only accepts a sync
  connection from a pinned key, and only connects to the key it pinned.
- **Exchange.** Each side pulls "everything after the sequence I last applied from you" in batches;
  each batch is applied in one transaction that also advances the cursor, so a dropped connection
  loses nothing and repeats nothing. Files are fetched only when their hash differs.
- **Immutability triggers stay on.** Applying a peer's change runs the same triggers as a local
  edit. A change they refuse (for example editing a finalized version) is not forced: it is listed
  under **Problems** and retried on every sync.

## Conflicts

- **Same record changed on both computers since they last synced** (for example the same draft):
  the later change wins on both computers. The other computer's version is kept in
  `sync_conflicts` and shown as **Review required**. Records are never merged field by field, so
  amounts, taxes and totals always come from one complete version.
- **Same document number used on two computers** (both were offline): both documents are kept and
  the clash is listed under **Problems**. Fix it with the normal tools (cancel and reissue, or
  Trash and restore, which renumbers).
- **Numbering** (`document_sequences`) always takes the higher counter, so after a sync neither
  computer reuses a number the other has issued.
- **Files:** a local file that would be replaced or deleted by sync is first kept next to it as
  `… (sync backup <time>).ext`.

## Limits

- Last write wins uses each computer's clock. Keep clocks set automatically (both Windows and macOS
  do this by default).
- Pair a fresh computer before creating its own owner account and company profile, or expect the
  second computer's records to appear alongside (two owners, two company rows to tidy up).
- Both computers must run the same schema version; otherwise sync stops with a version message
  until both are updated.
- Files larger than 64 MiB are not synced.
