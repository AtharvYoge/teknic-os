//! Sign-in commands. Password checks run in Rust. The page receives a name and a role, not a hash.

use std::path::PathBuf;

use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

use crate::ai::KeyringStore;
use crate::auth::{self, AccessMode, AuthStatus, ListedUser, SignedInUser};
use crate::database::{open_connection, Database};
use crate::error::{HostError, HostResult};
use crate::time::UtcTimestamp;

fn path_of(database: &Database) -> HostResult<PathBuf> {
    database.path_for_auth()
}

/// Runs `work` on a maintenance connection off the UI thread.
async fn blocking<T: Send + 'static>(
    path: PathBuf,
    work: impl FnOnce(&Connection) -> HostResult<T> + Send + 'static,
) -> HostResult<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        work(&connection)
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))?
}

/// A secret the person must write down now. It is not stored anywhere in readable form.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WithRecoveryKey {
    pub user: SignedInUser,
    pub recovery_key: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub recovery_key_set: bool,
}

#[tauri::command]
pub async fn auth_status(database: State<'_, Database>) -> HostResult<AuthStatus> {
    let path = path_of(&database)?;
    let mode = database.access_mode()?;
    let (status, resumed) = blocking(path, move |connection| {
        let status = auth::status(connection, &mode)?;
        let resumed =
            if status.user.is_none() && !status.setup_required && mode == AccessMode::Locked {
                auth::resume(connection, &KeyringStore::session())?
            } else {
                None
            };
        Ok((status, resumed))
    })
    .await?;
    match resumed {
        Some(user) => {
            database.sign_in(user.clone())?;
            Ok(AuthStatus {
                setup_required: false,
                user: Some(user),
            })
        }
        None => Ok(status),
    }
}

#[tauri::command]
pub async fn auth_setup_owner(
    database: State<'_, Database>,
    display_name: String,
    username: String,
    password: String,
) -> HostResult<WithRecoveryKey> {
    let path = path_of(&database)?;
    let created = blocking(path, move |connection| {
        let transaction = connection.unchecked_transaction()?;
        let now = UtcTimestamp::now();
        let user = auth::setup_owner(&transaction, now, &display_name, &username, &password)?;
        let recovery_key = auth::issue_recovery_key(&transaction, &user.id, now)?;
        transaction.commit()?;
        Ok(WithRecoveryKey { user, recovery_key })
    })
    .await?;
    database.sign_in(created.user.clone())?;
    Ok(created)
}

#[tauri::command]
pub async fn auth_login(
    database: State<'_, Database>,
    username: String,
    password: String,
    remember: Option<bool>,
) -> HostResult<SignedInUser> {
    let path = path_of(&database)?;
    let remember = remember.unwrap_or(false);
    let user = blocking(path, move |connection| {
        let user = auth::authenticate(connection, &username, &password)?;
        let store = KeyringStore::session();
        let kept = if remember {
            auth::remember(connection, &user.id, &store)
        } else {
            auth::forget(connection, &user.id, &store)
        };
        if let Err(error) = kept {
            log::warn!("Could not update the remembered session: {error}");
        }
        Ok(user)
    })
    .await?;
    database.sign_in(user.clone())?;
    Ok(user)
}

#[tauri::command]
pub async fn auth_logout(database: State<'_, Database>) -> HostResult<()> {
    let current = database.signed_in_user()?;
    database.sign_out()?;
    if let Some(user) = current {
        let path = path_of(&database)?;
        blocking(path, move |connection| {
            auth::forget(connection, &user.id, &KeyringStore::session())
        })
        .await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn auth_session(database: State<'_, Database>) -> HostResult<Option<SignedInUser>> {
    let Some(user) = database.signed_in_user()? else {
        return Ok(None);
    };
    let path = path_of(&database)?;
    let refreshed = tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        let mut mode = AccessMode::SignedIn(user);
        auth::refresh(&connection, &mut mode)?;
        Ok(mode)
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))?;
    match refreshed {
        Ok(AccessMode::SignedIn(user)) => {
            database.sign_in(user.clone())?;
            Ok(Some(user))
        }
        Ok(_) => {
            database.sign_out()?;
            Ok(None)
        }
        Err(error) => {
            database.sign_out()?;
            Err(error)
        }
    }
}

fn signed_in(database: &Database) -> HostResult<SignedInUser> {
    database
        .signed_in_user()?
        .ok_or_else(|| HostError::invalid_argument("auth.forbidden: sign in first"))
}

#[tauri::command]
pub async fn auth_account(database: State<'_, Database>) -> HostResult<AccountStatus> {
    let user = signed_in(&database)?;
    let path = path_of(&database)?;
    blocking(path, move |connection| {
        Ok(AccountStatus {
            recovery_key_set: auth::has_recovery_key(connection, &user.id)?,
        })
    })
    .await
}

/// Changing the password ends remembered sessions, including the one on this PC.
#[tauri::command]
pub async fn auth_change_password(
    database: State<'_, Database>,
    current: String,
    next: String,
) -> HostResult<()> {
    let user = signed_in(&database)?;
    let path = path_of(&database)?;
    blocking(path, move |connection| {
        auth::change_password(connection, &user.id, &current, &next, UtcTimestamp::now())?;
        let _ = auth::forget(connection, &user.id, &KeyringStore::session());
        Ok(())
    })
    .await
}

/// A new recovery key for the signed-in owner. The current password is required.
#[tauri::command]
pub async fn auth_new_recovery_key(
    database: State<'_, Database>,
    password: String,
) -> HostResult<String> {
    let user = database
        .require_owner()?
        .ok_or_else(|| HostError::invalid_argument("auth.forbidden: sign in first"))?;
    let path = path_of(&database)?;
    blocking(path, move |connection| {
        auth::authenticate(connection, &user.username, &password)
            .map_err(|_| HostError::invalid_argument("auth.credentials: the password is wrong"))?;
        auth::issue_recovery_key(connection, &user.id, UtcTimestamp::now())
    })
    .await
}

/// Forgotten owner password, from the sign-in screen. Needs the recovery key from setup.
#[tauri::command]
pub async fn auth_recover(
    database: State<'_, Database>,
    username: String,
    recovery_key: String,
    next: String,
) -> HostResult<WithRecoveryKey> {
    let path = path_of(&database)?;
    let recovered = blocking(path, move |connection| {
        let transaction = connection.unchecked_transaction()?;
        let (user, recovery_key) = auth::recover_owner(
            &transaction,
            &username,
            &recovery_key,
            &next,
            UtcTimestamp::now(),
        )?;
        transaction.commit()?;
        let _ = auth::forget(connection, &user.id, &KeyringStore::session());
        Ok(WithRecoveryKey { user, recovery_key })
    })
    .await?;
    database.sign_in(recovered.user.clone())?;
    Ok(recovered)
}

/// The owner sets a new password for a user who forgot theirs.
#[tauri::command]
pub async fn auth_reset_password(
    database: State<'_, Database>,
    user_id: String,
    next: String,
) -> HostResult<ListedUser> {
    database.require_owner()?;
    let path = path_of(&database)?;
    blocking(path, move |connection| {
        auth::reset_password(connection, &user_id, &next, UtcTimestamp::now())
    })
    .await
}

#[tauri::command]
pub async fn auth_create_user(
    database: State<'_, Database>,
    display_name: String,
    username: String,
    password: String,
) -> HostResult<ListedUser> {
    database.require_owner()?;
    let path = path_of(&database)?;
    blocking(path, move |connection| {
        auth::create_staff(
            connection,
            UtcTimestamp::now(),
            &display_name,
            &username,
            &password,
        )
    })
    .await
}

#[tauri::command]
pub async fn auth_set_active(
    database: State<'_, Database>,
    user_id: String,
    active: bool,
) -> HostResult<ListedUser> {
    database.require_owner()?;
    let path = path_of(&database)?;
    let current = database.signed_in_user()?;
    let user = blocking(path, move |connection| {
        auth::set_active(connection, &user_id, active, UtcTimestamp::now())
    })
    .await?;
    if !active {
        if let Some(signed_in) = current {
            if signed_in.id == user.id {
                database.sign_out()?;
            }
        }
    }
    Ok(user)
}

#[tauri::command]
pub async fn auth_list_users(database: State<'_, Database>) -> HostResult<Vec<ListedUser>> {
    database.require_owner()?;
    let path = path_of(&database)?;
    blocking(path, auth::list_users).await
}
