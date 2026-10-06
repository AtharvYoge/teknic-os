//! Local users. The password hash is Argon2id. The webview never receives it.
//! The signed-in user lives on the database connection, not in a value the page can invent.

mod policy;

#[cfg(test)]
mod tests;

use std::sync::atomic::{AtomicU32, Ordering};

use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::{HostError, HostResult};
use crate::time::UtcTimestamp;

pub use policy::decide;

static USER_SEQUENCE: AtomicU32 = AtomicU32::new(0);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessMode {
    /// Tests and maintenance. Production startup replaces this with `Locked`.
    Unrestricted,
    /// No signed-in user. Business writes are refused.
    Locked,
    SignedIn(SignedInUser),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedInUser {
    pub id: String,
    pub display_name: String,
    pub username: String,
    pub role: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub setup_required: bool,
    pub user: Option<SignedInUser>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedUser {
    pub id: String,
    pub display_name: String,
    pub username: String,
    pub role: String,
    pub active: bool,
    pub created_at: String,
    pub updated_at: String,
}

fn auth_error(code: &str, detail: &str) -> HostError {
    HostError::invalid_argument(format!("auth.{code}: {detail}"))
}

fn new_user_id(now: UtcTimestamp) -> HostResult<String> {
    let sequence = USER_SEQUENCE.fetch_add(1, Ordering::Relaxed) % 10_000;
    let id = format!("U{}{sequence:04}00000", now.compact());
    if id.len() != 26 {
        return Err(auth_error("setup", "user id is the wrong length"));
    }
    Ok(id)
}

fn hash_password(password: &str) -> HostResult<String> {
    if password.len() < 8 || password.len() > 200 {
        return Err(auth_error("password", "use 8 to 200 characters"));
    }
    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|_| auth_error("password", "the password could not be saved"))?;
    Ok(hash.to_string())
}

fn password_matches(password: &str, encoded: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(encoded) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

fn normalize_username(username: &str) -> HostResult<String> {
    let username = username.trim().to_ascii_lowercase();
    let ok = !username.is_empty()
        && username.len() <= 64
        && username.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'_' | b'-')
        });
    if !ok {
        return Err(auth_error(
            "username",
            "use letters, digits, dots, underscores or hyphens",
        ));
    }
    Ok(username)
}

fn normalize_name(name: &str) -> HostResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(auth_error("setup", "enter the person's name"));
    }
    Ok(name.to_string())
}

fn user_count(connection: &Connection) -> HostResult<i64> {
    Ok(connection.query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))?)
}

fn insert_user(
    connection: &Connection,
    now: UtcTimestamp,
    display_name: &str,
    username: &str,
    role: &str,
    password: &str,
) -> HostResult<SignedInUser> {
    if role != "OWNER" && role != "STAFF" {
        return Err(auth_error("setup", "the role must be owner or staff"));
    }
    let display_name = normalize_name(display_name)?;
    let username = normalize_username(username)?;
    let password_hash = hash_password(password)?;
    let id = new_user_id(now)?;
    let stamp = now.iso();
    connection
        .execute(
            "INSERT INTO users (id, display_name, username, role, password_hash, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6)",
            params![id, display_name, username, role, password_hash, stamp],
        )
        .map_err(|error| {
            if error.to_string().to_ascii_lowercase().contains("unique") {
                auth_error("username", "that username is already in use")
            } else {
                HostError::from(error)
            }
        })?;
    Ok(SignedInUser {
        id,
        display_name,
        username,
        role: role.to_string(),
        active: true,
    })
}

pub fn setup_owner(
    connection: &Connection,
    now: UtcTimestamp,
    display_name: &str,
    username: &str,
    password: &str,
) -> HostResult<SignedInUser> {
    if user_count(connection)? > 0 {
        return Err(auth_error("setup", "an owner already exists"));
    }
    insert_user(connection, now, display_name, username, "OWNER", password)
}

pub fn create_staff(
    connection: &Connection,
    now: UtcTimestamp,
    display_name: &str,
    username: &str,
    password: &str,
) -> HostResult<ListedUser> {
    let user = insert_user(connection, now, display_name, username, "STAFF", password)?;
    load_listed(connection, &user.id)
}

pub fn authenticate(
    connection: &Connection,
    username: &str,
    password: &str,
) -> HostResult<SignedInUser> {
    let username = normalize_username(username).unwrap_or_default();
    let found = connection
        .query_row(
            "SELECT id, display_name, username, role, password_hash, is_active FROM users WHERE username = ?1",
            [&username],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            },
        )
        .ok();
    let Some((id, display_name, username, role, password_hash, active)) = found else {
        let _ = password_matches(
            password,
            &hash_password("sample-password").unwrap_or_default(),
        );
        return Err(auth_error(
            "credentials",
            "the username or password is wrong",
        ));
    };
    if !password_matches(password, &password_hash) {
        return Err(auth_error(
            "credentials",
            "the username or password is wrong",
        ));
    }
    if active != 1 {
        return Err(auth_error("inactive", "this account is inactive"));
    }
    Ok(SignedInUser {
        id,
        display_name,
        username,
        role,
        active: true,
    })
}

/// Re-reads the signed-in row. A deactivated account is no longer signed in.
pub fn refresh(connection: &Connection, mode: &mut AccessMode) -> HostResult<()> {
    let AccessMode::SignedIn(user) = mode else {
        return Ok(());
    };
    let id = user.id.clone();
    let row = connection
        .query_row(
            "SELECT display_name, username, role, is_active FROM users WHERE id = ?1",
            [&id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )
        .ok();
    match row {
        Some((display_name, username, role, 1)) => {
            *mode = AccessMode::SignedIn(SignedInUser {
                id,
                display_name,
                username,
                role,
                active: true,
            });
            Ok(())
        }
        _ => {
            *mode = AccessMode::Locked;
            Err(auth_error("inactive", "this account is inactive"))
        }
    }
}

pub fn set_active(
    connection: &Connection,
    user_id: &str,
    active: bool,
    now: UtcTimestamp,
) -> HostResult<ListedUser> {
    if !active {
        let owners: i64 = connection.query_row(
            "SELECT COUNT(*) FROM users WHERE role = 'OWNER' AND is_active = 1 AND id <> ?1",
            [user_id],
            |row| row.get(0),
        )?;
        let is_owner: i64 = connection.query_row(
            "SELECT COUNT(*) FROM users WHERE id = ?1 AND role = 'OWNER' AND is_active = 1",
            [user_id],
            |row| row.get(0),
        )?;
        if is_owner == 1 && owners == 0 {
            return Err(auth_error(
                "forbidden",
                "the last active owner cannot be deactivated",
            ));
        }
    }
    let changes = connection.execute(
        "UPDATE users SET is_active = ?1, updated_at = ?2 WHERE id = ?3",
        params![i64::from(active), now.iso(), user_id],
    )?;
    if changes != 1 {
        return Err(auth_error("setup", "that user does not exist"));
    }
    load_listed(connection, user_id)
}

pub fn list_users(connection: &Connection) -> HostResult<Vec<ListedUser>> {
    let mut statement = connection.prepare(
        "SELECT id, display_name, username, role, is_active, created_at, updated_at
         FROM users ORDER BY username",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(ListedUser {
            id: row.get(0)?,
            display_name: row.get(1)?,
            username: row.get(2)?,
            role: row.get(3)?,
            active: row.get::<_, i64>(4)? == 1,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(HostError::from)
}

fn load_listed(connection: &Connection, id: &str) -> HostResult<ListedUser> {
    list_users(connection)?
        .into_iter()
        .find(|user| user.id == id)
        .ok_or_else(|| auth_error("setup", "that user does not exist"))
}

pub fn status(connection: &Connection, mode: &AccessMode) -> HostResult<AuthStatus> {
    Ok(AuthStatus {
        setup_required: user_count(connection)? == 0,
        user: match mode {
            AccessMode::SignedIn(user) if user.active => Some(user.clone()),
            _ => None,
        },
    })
}

/// Overwrites the actor columns on the canonical audit insert. The page cannot choose them.
pub fn stamp_audit(
    mode: &AccessMode,
    sql: &str,
    params: &mut [serde_json::Value],
) -> HostResult<()> {
    if matches!(mode, AccessMode::Unrestricted) {
        return Ok(());
    }
    let compact = sql.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = compact.to_ascii_lowercase();
    if !lower.contains("insert into audit_logs") {
        return Ok(());
    }
    if !lower.starts_with("insert into audit_logs (id, user_id, actor_name,") || params.len() < 3 {
        return Err(auth_error("forbidden", "audit actor is set by the session"));
    }
    match mode {
        AccessMode::SignedIn(user) => {
            params[1] = serde_json::Value::String(user.id.clone());
            params[2] = serde_json::Value::String(user.display_name.clone());
        }
        _ => {
            params[1] = serde_json::Value::Null;
            params[2] = serde_json::Value::Null;
        }
    }
    Ok(())
}
