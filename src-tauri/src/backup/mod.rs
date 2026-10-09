//! Versioned backup and restore of TEKNIC OS business data.
//!
//! A backup is a folder, not a copy of the application. It holds a consistent SQLite snapshot,
//! the generated PDFs, and the other files TEKNIC OS already manages. Original historical
//! documents stay at their external paths; the backup keeps the stored path, name and SHA-256
//! and says so in the manifest. The folder is not encrypted.

#[cfg(test)]
mod tests;

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use rusqlite::{backup::Backup, params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::database::migrations::{self, Migration};
use crate::database::{maintenance, open_connection, Database};
use crate::error::{HostError, HostResult};
use crate::filesystem::AppPaths;
use crate::time::UtcTimestamp;

pub const FORMAT_VERSION: u32 = 1;
const BACKUP_PREFIX: &str = "TEKNIC-OS-BACKUP-";
const STAGING_PREFIX: &str = ".teknic-staging-";
const SOURCE_NOTE: &str = "Original historical files stay at their external paths. This backup stores those paths, file names, sizes and SHA-256 values. It does not contain the original files.";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    pub path: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format_version: u32,
    pub application_version: String,
    pub schema_version: u32,
    pub created_at: String,
    pub database_sha256: String,
    pub components: Vec<String>,
    pub historical_source_files_included: bool,
    pub historical_source_note: String,
    pub completeness: String,
    pub file_count: u64,
    pub total_bytes: u64,
    pub files: Vec<ManifestFile>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupReport {
    pub path: PathBuf,
    pub created_at: String,
    pub schema_version: u32,
    pub file_count: u64,
    pub total_bytes: u64,
    pub integrity: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InspectedBackup {
    pub manifest: Manifest,
    /// `compatible`, `needsMigration`, `incompatible`, `corrupt`, or `incomplete`.
    pub compatibility: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub schema_version: u32,
    pub migrated_from: Option<u32>,
    pub safety_backup: Option<PathBuf>,
    pub integrity: String,
}

fn backup_error(code: &str, detail: impl Into<String>) -> HostError {
    HostError::invalid_argument(format!("backup.{code}: {}", detail.into()))
}

fn app_schema(migrations: &[Migration]) -> u32 {
    migrations
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0)
}

fn backup_folder_name(now: UtcTimestamp) -> String {
    format!(
        "{BACKUP_PREFIX}{}-{:03}",
        now.compact(),
        now.unix_millis() % 1000
    )
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

pub(crate) fn sha256_file(path: &Path) -> HostResult<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 65_536];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex_encode(&hasher.finalize()))
}

fn sidecar(database_file: &Path, suffix: &str) -> PathBuf {
    let mut name = database_file.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    database_file.with_file_name(name)
}

fn discard_sidecars(database_file: &Path) -> HostResult<()> {
    for suffix in ["-wal", "-shm"] {
        let path = sidecar(database_file, suffix);
        if path.exists() {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn canonical(path: &Path) -> HostResult<PathBuf> {
    fs::canonicalize(path).map_err(|error| backup_error("destination", error.to_string()))
}

fn is_inside(path: &Path, parent: &Path) -> bool {
    path == parent || path.starts_with(parent)
}

fn is_published_backup(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with(BACKUP_PREFIX))
        && path.join("manifest.json").is_file()
}

/// Rejects a destination that would copy the live database directory or the backup into itself.
pub fn validate_destination(paths: &AppPaths, destination: &Path) -> HostResult<PathBuf> {
    if !destination.is_absolute() {
        return Err(backup_error(
            "destination",
            "choose an absolute folder on this PC or on a USB drive",
        ));
    }
    if destination.exists() && !destination.is_dir() {
        return Err(backup_error(
            "destination",
            "the destination is not a folder",
        ));
    }
    fs::create_dir_all(destination)?;
    let destination = canonical(destination)?;
    let root = canonical(&paths.root)?;
    let protected = [
        canonical(&paths.data)?,
        canonical(&paths.generated)?,
        canonical(&paths.originals)?,
        canonical(&paths.documents)?,
        canonical(&paths.customers)?,
    ];
    if destination == root
        || protected
            .iter()
            .any(|folder| is_inside(&destination, folder))
    {
        return Err(backup_error(
            "destination",
            "a backup cannot be written inside the live database, documents, originals, generated or Customers folders",
        ));
    }
    let mut ancestor = Some(destination.as_path());
    while let Some(current) = ancestor {
        if is_published_backup(current) {
            return Err(backup_error(
                "destination",
                "a backup cannot be written inside another backup",
            ));
        }
        ancestor = current.parent();
    }
    Ok(destination)
}

fn relative_archive_path(path: &str) -> HostResult<PathBuf> {
    if path.is_empty() || path.starts_with('/') || path.starts_with('\\') {
        return Err(backup_error("corrupt", format!("unsafe path {path}")));
    }
    let mut out = PathBuf::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains('\\') {
            return Err(backup_error("corrupt", format!("unsafe path {path}")));
        }
        out.push(part);
    }
    Ok(out)
}

pub(crate) fn copy_tree(
    from: &Path,
    to: &Path,
    archive_prefix: &str,
    files: &mut Vec<ManifestFile>,
) -> HostResult<()> {
    if !from.exists() {
        fs::create_dir_all(to)?;
        return Ok(());
    }
    fs::create_dir_all(to)?;
    let mut pending = vec![from.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let file_type = entry.file_type()?;
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                pending.push(path);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let relative = path
                .strip_prefix(from)
                .map_err(|error| backup_error("failed", error.to_string()))?;
            let mut archive = PathBuf::from(archive_prefix);
            archive.push(relative);
            let archive_path = archive
                .components()
                .map(|component| component.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            let target = to.join(relative);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(&path, &target)?;
            let bytes = entry.metadata()?.len();
            files.push(ManifestFile {
                path: archive_path,
                sha256: sha256_file(&target)?,
                bytes,
            });
        }
    }
    Ok(())
}

struct Staging {
    path: PathBuf,
    published: bool,
}

impl Drop for Staging {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

pub(crate) fn snapshot_database(source: &Path, destination: &Path) -> HostResult<()> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    let source = open_connection(source)?;
    maintenance::integrity_check(&source)
        .map_err(|error| backup_error("failed", error.to_string()))?;
    let mut target = Connection::open(destination)?;
    Backup::new(&source, &mut target)
        .and_then(|backup| backup.run_to_completion(256, Duration::ZERO, None))
        .map_err(|error| backup_error("failed", error.to_string()))?;
    maintenance::integrity_check(&target)
        .map_err(|error| backup_error("failed", error.to_string()))?;
    foreign_keys_ok(&target)?;
    Ok(())
}

fn foreign_keys_ok(connection: &Connection) -> HostResult<()> {
    let count: i64 = connection
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .map_err(|error| backup_error("failed", error.to_string()))?;
    if count == 0 {
        Ok(())
    } else {
        Err(backup_error(
            "corrupt",
            "the database has broken references",
        ))
    }
}

fn schema_of(path: &Path) -> HostResult<u32> {
    let connection = open_connection(path)?;
    migrations::schema_version(&connection)
        .map_err(|error| backup_error("corrupt", error.to_string()))
}

#[derive(Clone)]
pub struct BackupActor {
    pub id: String,
    pub name: String,
}

/// Test entry with no signed-in actor. The command path uses `create_backup_as`.
#[cfg(test)]
pub fn create_backup(
    paths: &AppPaths,
    destination: &Path,
    application_version: &str,
    now: UtcTimestamp,
) -> HostResult<BackupReport> {
    create_backup_as(paths, destination, application_version, now, None)
}

pub fn create_backup_as(
    paths: &AppPaths,
    destination: &Path,
    application_version: &str,
    now: UtcTimestamp,
    actor: Option<BackupActor>,
) -> HostResult<BackupReport> {
    if !paths.database_file.is_file() {
        return Err(backup_error(
            "incomplete",
            "there is no database to back up",
        ));
    }
    let destination = validate_destination(paths, destination)?;
    let mut staging = Staging {
        path: destination.join(format!("{STAGING_PREFIX}{}", now.compact())),
        published: false,
    };
    if staging.path.exists() {
        fs::remove_dir_all(&staging.path)?;
    }
    fs::create_dir_all(staging.path.join("database"))?;
    let database_target = staging.path.join("database").join("teknic.db");
    snapshot_database(&paths.database_file, &database_target)?;
    record_audit(
        &database_target,
        "backup.created",
        &backup_folder_name(now),
        "Business backup created",
        &serde_json::json!({ "createdAt": now.iso() }).to_string(),
        now,
        1,
        actor.as_ref(),
    )?;
    {
        let connection = open_connection(&database_target)?;
        connection
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .map_err(|error| backup_error("failed", error.to_string()))?;
    }
    discard_sidecars(&database_target)?;
    let schema_version = schema_of(&database_target)?;
    if schema_version == 0 {
        return Err(backup_error(
            "incomplete",
            "the database has no schema version",
        ));
    }
    let mut files = Vec::new();
    let database_sha256 = sha256_file(&database_target)?;
    let database_bytes = fs::metadata(&database_target)?.len();
    files.push(ManifestFile {
        path: "database/teknic.db".into(),
        sha256: database_sha256.clone(),
        bytes: database_bytes,
    });
    copy_tree(
        &paths.generated,
        &staging.path.join("generated"),
        "generated",
        &mut files,
    )?;
    copy_tree(
        &paths.originals,
        &staging.path.join("originals"),
        "originals",
        &mut files,
    )?;
    copy_tree(
        &paths.documents,
        &staging.path.join("documents"),
        "documents",
        &mut files,
    )?;
    files.sort_by(|left, right| left.path.cmp(&right.path));
    let total_bytes = files.iter().map(|file| file.bytes).sum();
    let manifest = Manifest {
        format_version: FORMAT_VERSION,
        application_version: application_version.into(),
        schema_version,
        created_at: now.iso(),
        database_sha256,
        components: vec![
            "database".into(),
            "generated".into(),
            "originals".into(),
            "documents".into(),
        ],
        historical_source_files_included: false,
        historical_source_note: SOURCE_NOTE.into(),
        completeness: "complete".into(),
        file_count: files.len() as u64,
        total_bytes,
        files,
    };
    verify_payload(&staging.path, &manifest)?;
    let manifest_path = staging.path.join("manifest.json");
    fs::write(
        &manifest_path,
        serde_json::to_vec_pretty(&manifest)
            .map_err(|error| backup_error("failed", error.to_string()))?,
    )?;
    let published = destination.join(backup_folder_name(now));
    if published.exists() {
        return Err(backup_error(
            "destination",
            "a backup with this name already exists",
        ));
    }
    fs::rename(&staging.path, &published)?;
    staging.published = true;
    record_audit(
        &paths.database_file,
        "backup.created",
        &published.file_name().unwrap_or_default().to_string_lossy(),
        "Business backup created",
        &serde_json::json!({
            "schemaVersion": schema_version,
            "fileCount": manifest.file_count,
            "totalBytes": manifest.total_bytes,
        })
        .to_string(),
        now,
        1,
        actor.as_ref(),
    )?;
    log::info!(
        "Backup created at {} ({} files, schema {schema_version})",
        published.display(),
        manifest.file_count
    );
    Ok(BackupReport {
        path: published,
        created_at: manifest.created_at,
        schema_version,
        file_count: manifest.file_count,
        total_bytes: manifest.total_bytes,
        integrity: "ok".into(),
    })
}

fn verify_payload(root: &Path, manifest: &Manifest) -> HostResult<()> {
    if manifest.format_version != FORMAT_VERSION {
        return Err(backup_error(
            "incompatible",
            format!("backup format {} is not supported", manifest.format_version),
        ));
    }
    if manifest.completeness != "complete" {
        return Err(backup_error(
            "incomplete",
            "the backup is marked incomplete",
        ));
    }
    if manifest.files.len() as u64 != manifest.file_count {
        return Err(backup_error(
            "incomplete",
            "the file list does not match the file count",
        ));
    }
    if !manifest
        .components
        .iter()
        .any(|component| component == "database")
    {
        return Err(backup_error(
            "incomplete",
            "the database is missing from the backup",
        ));
    }
    let mut seen = 0_u64;
    for file in &manifest.files {
        let relative = relative_archive_path(&file.path)?;
        let path = root.join(&relative);
        let canonical_root = canonical(root)?;
        let canonical_file = canonical(&path)
            .map_err(|_| backup_error("incomplete", format!("{} is missing", file.path)))?;
        if !is_inside(&canonical_file, &canonical_root) {
            return Err(backup_error(
                "corrupt",
                format!("unsafe path {}", file.path),
            ));
        }
        if !canonical_file.is_file() {
            return Err(backup_error(
                "incomplete",
                format!("{} is missing", file.path),
            ));
        }
        let bytes = fs::metadata(&canonical_file)?.len();
        if bytes != file.bytes {
            return Err(backup_error(
                "corrupt",
                format!("{} size changed", file.path),
            ));
        }
        let actual = sha256_file(&canonical_file)?;
        if actual != file.sha256 {
            return Err(backup_error(
                "corrupt",
                format!("{} checksum does not match", file.path),
            ));
        }
        seen += bytes;
    }
    if seen != manifest.total_bytes {
        return Err(backup_error(
            "incomplete",
            "the backup size does not match its files",
        ));
    }
    let database = manifest
        .files
        .iter()
        .find(|file| file.path == "database/teknic.db");
    let Some(database) = database else {
        return Err(backup_error("incomplete", "database/teknic.db is missing"));
    };
    if database.sha256 != manifest.database_sha256 {
        return Err(backup_error(
            "corrupt",
            "the database checksum does not match the manifest",
        ));
    }
    let schema = schema_of(&root.join("database").join("teknic.db"))?;
    if schema != manifest.schema_version {
        return Err(backup_error(
            "corrupt",
            "the database schema does not match the manifest",
        ));
    }
    Ok(())
}

fn compatibility(
    manifest: &Manifest,
    schema: u32,
    app_schema: u32,
) -> Result<&'static str, HostError> {
    if manifest.completeness != "complete" || manifest.file_count == 0 {
        return Err(backup_error("incomplete", "the backup is not complete"));
    }
    if schema == 0 {
        return Err(backup_error(
            "incomplete",
            "the backup database has no schema",
        ));
    }
    if schema > app_schema {
        return Err(backup_error(
            "incompatible",
            format!("backup schema {schema} is newer than this application ({app_schema})"),
        ));
    }
    if schema < app_schema {
        Ok("needsMigration")
    } else {
        Ok("compatible")
    }
}

pub fn inspect_backup(backup_dir: &Path, app_schema: u32) -> HostResult<InspectedBackup> {
    let manifest = read_manifest(backup_dir)?;
    verify_payload(backup_dir, &manifest)?;
    let schema = schema_of(&backup_dir.join("database").join("teknic.db"))?;
    let compatibility = compatibility(&manifest, schema, app_schema)?.to_string();
    Ok(InspectedBackup {
        manifest,
        compatibility,
    })
}

fn read_manifest(backup_dir: &Path) -> HostResult<Manifest> {
    let path = backup_dir.join("manifest.json");
    if !path.is_file() {
        return Err(backup_error("incomplete", "manifest.json is missing"));
    }
    let text = fs::read_to_string(&path)?;
    serde_json::from_str(&text).map_err(|error| backup_error("corrupt", error.to_string()))
}

fn clear_directory(path: &Path) -> HostResult<()> {
    if path.exists() {
        fs::remove_dir_all(path)?;
    }
    fs::create_dir_all(path)?;
    Ok(())
}

fn install_component(backup_dir: &Path, name: &str, live: &Path) -> HostResult<()> {
    clear_directory(live)?;
    let source = backup_dir.join(name);
    if source.is_dir() {
        copy_tree(&source, live, name, &mut Vec::new())?;
    }
    Ok(())
}

fn install_database(backup_dir: &Path, database_file: &Path) -> HostResult<()> {
    let source = backup_dir.join("database").join("teknic.db");
    if !source.is_file() {
        return Err(backup_error("incomplete", "database/teknic.db is missing"));
    }
    if let Some(parent) = database_file.parent() {
        fs::create_dir_all(parent)?;
    }
    discard_sidecars(database_file)?;
    if database_file.exists() {
        fs::remove_file(database_file)?;
    }
    fs::copy(source, database_file)?;
    discard_sidecars(database_file)?;
    Ok(())
}

fn install_payload(backup_dir: &Path, paths: &AppPaths) -> HostResult<()> {
    install_database(backup_dir, &paths.database_file)?;
    install_component(backup_dir, "generated", &paths.generated)?;
    install_component(backup_dir, "originals", &paths.originals)?;
    install_component(backup_dir, "documents", &paths.documents)?;
    Ok(())
}

fn verify_installed(paths: &AppPaths, expected_schema: u32) -> HostResult<()> {
    let connection = open_connection(&paths.database_file)?;
    maintenance::integrity_check(&connection)
        .map_err(|error| backup_error("corrupt", error.to_string()))?;
    foreign_keys_ok(&connection)?;
    let schema = migrations::schema_version(&connection)
        .map_err(|error| backup_error("corrupt", error.to_string()))?;
    if schema != expected_schema {
        return Err(backup_error(
            "corrupt",
            "the restored database schema changed",
        ));
    }
    Ok(())
}

static AUDIT_SEQUENCE: AtomicU32 = AtomicU32::new(0);

#[allow(clippy::too_many_arguments)]
fn record_audit(
    database_file: &Path,
    action: &str,
    entity_id: &str,
    summary: &str,
    new_value: &str,
    now: UtcTimestamp,
    kind: u8,
    actor: Option<&BackupActor>,
) -> HostResult<()> {
    if !database_file.is_file() {
        return Ok(());
    }
    let connection = open_connection(database_file)?;
    let has_audit: bool = connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'audit_logs')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if !has_audit {
        return Ok(());
    }
    let sequence = AUDIT_SEQUENCE.fetch_add(1, Ordering::Relaxed) % 10_000;
    let id = format!("B{kind}{}{sequence:04}0000", now.compact());
    if id.len() != 26 {
        return Err(backup_error("failed", "audit id is the wrong length"));
    }
    let has_actor_name: bool = connection
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('audit_logs') WHERE name = 'actor_name'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0)
        == 1;
    if has_actor_name {
        connection.execute(
            "INSERT INTO audit_logs (id, user_id, actor_name, action, entity_type, entity_id, old_value, new_value, summary)
             VALUES (?1, ?2, ?3, ?4, 'backup', ?5, NULL, ?6, ?7)",
            params![
                id,
                actor.map(|person| person.id.as_str()),
                actor.map(|person| person.name.as_str()),
                action,
                entity_id,
                new_value,
                summary
            ],
        )?;
    } else {
        connection.execute(
            "INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, old_value, new_value, summary)
             VALUES (?1, NULL, ?2, 'backup', ?3, NULL, ?4, ?5)",
            params![id, action, entity_id, new_value, summary],
        )?;
    }
    Ok(())
}

/// Replaces live business data with a validated backup. The current data is copied aside first.
pub fn restore_backup(
    database: &Database,
    paths: &AppPaths,
    backup_dir: &Path,
    migrations: &[Migration],
    now: UtcTimestamp,
    fail_after_install: bool,
) -> HostResult<RestoreReport> {
    let backup_dir = canonical(backup_dir)
        .map_err(|_| backup_error("incomplete", "the backup folder cannot be read"))?;
    let inspected = inspect_backup(&backup_dir, app_schema(migrations))?;
    if inspected.compatibility != "compatible" && inspected.compatibility != "needsMigration" {
        return Err(backup_error("incompatible", inspected.compatibility));
    }
    if paths.database_file.is_file() {
        let connection = open_connection(&paths.database_file)?;
        connection
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .map_err(|error| backup_error("failed", error.to_string()))?;
    }
    let mut safety_path = None;
    let mut migrated_from = None;
    let schema_before = inspected.manifest.schema_version;
    let actor = database.signed_in_user()?.map(|user| BackupActor {
        id: user.id,
        name: user.display_name,
    });
    let actor_for_swap = actor.clone();
    let swapped = database.replace_while_closed(|_| {
        if paths.database_file.is_file() {
            let _ = record_audit(
                &paths.database_file,
                "backup.restore_started",
                backup_dir
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .as_ref(),
                "Business restore started",
                &serde_json::json!({ "schemaVersion": schema_before }).to_string(),
                now,
                2,
                actor_for_swap.as_ref(),
            );
            let safety = create_backup_as(
                paths,
                &paths.backups.join("pre-restore"),
                env!("CARGO_PKG_VERSION"),
                now,
                actor_for_swap.clone(),
            )?;
            safety_path = Some(safety.path.clone());
        }
        let installed = (|| {
            install_payload(&backup_dir, paths)?;
            if fail_after_install {
                return Err(backup_error("failed", "restore was rolled back"));
            }
            verify_installed(paths, schema_before)
        })();
        if let Err(error) = installed {
            if let Some(safety) = &safety_path {
                install_payload(safety, paths)?;
            }
            return Err(error);
        }
        Ok(())
    });
    if let Err(error) = swapped {
        if paths.database_file.is_file() {
            let _ = record_audit(
                &paths.database_file,
                "backup.restore_failed",
                "restore",
                "Business restore failed",
                &serde_json::json!({ "reason": error.to_string() }).to_string(),
                now,
                4,
                actor.as_ref(),
            );
        }
        return Err(error);
    }
    if schema_before < app_schema(migrations) {
        migrated_from = Some(schema_before);
        if let Err(error) = crate::startup::migrate_database(paths, migrations, || now) {
            if let Some(safety) = &safety_path {
                let _ = database.replace_while_closed(|_| install_payload(safety, paths));
            }
            let _ = record_audit(
                &paths.database_file,
                "backup.restore_failed",
                "restore",
                "Business restore failed",
                &serde_json::json!({ "reason": error.to_string() }).to_string(),
                now,
                4,
                actor.as_ref(),
            );
            return Err(backup_error("failed", error.to_string()));
        }
    }
    verify_installed(paths, app_schema(migrations))?;
    record_audit(
        &paths.database_file,
        "backup.restore_completed",
        backup_dir
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .as_ref(),
        "Business restore completed",
        &serde_json::json!({
            "schemaVersion": app_schema(migrations),
            "migratedFrom": migrated_from,
        })
        .to_string(),
        now,
        3,
        actor.as_ref(),
    )?;
    log::info!("Restore completed from {}", backup_dir.display());
    Ok(RestoreReport {
        schema_version: app_schema(migrations),
        migrated_from,
        safety_backup: safety_path,
        integrity: "ok".into(),
    })
}
