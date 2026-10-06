//! Sign-in commands. Password checks run in Rust. The page receives a name and a role, not a hash.

use std::path::PathBuf;

use tauri::State;

use crate::auth::{self, AccessMode, AuthStatus, ListedUser, SignedInUser};
use crate::database::{open_connection, Database};
use crate::error::{HostError, HostResult};
use crate::time::UtcTimestamp;

fn path_of(database: &Database) -> HostResult<PathBuf> {
    database.path_for_auth()
}

#[tauri::command]
pub async fn auth_status(database: State<'_, Database>) -> HostResult<AuthStatus> {
    let path = path_of(&database)?;
    let mode = database.access_mode()?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        auth::status(&connection, &mode)
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))?
}

#[tauri::command]
pub async fn auth_setup_owner(
    database: State<'_, Database>,
    display_name: String,
    username: String,
    password: String,
) -> HostResult<SignedInUser> {
    let path = path_of(&database)?;
    let user = tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        auth::setup_owner(
            &connection,
            UtcTimestamp::now(),
            &display_name,
            &username,
            &password,
        )
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))??;
    database.sign_in(user.clone())?;
    Ok(user)
}

#[tauri::command]
pub async fn auth_login(
    database: State<'_, Database>,
    username: String,
    password: String,
) -> HostResult<SignedInUser> {
    let path = path_of(&database)?;
    let user = tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        auth::authenticate(&connection, &username, &password)
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))??;
    database.sign_in(user.clone())?;
    Ok(user)
}

#[tauri::command]
pub async fn auth_logout(database: State<'_, Database>) -> HostResult<()> {
    database.sign_out()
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

#[tauri::command]
pub async fn auth_create_user(
    database: State<'_, Database>,
    display_name: String,
    username: String,
    password: String,
) -> HostResult<ListedUser> {
    database.require_owner()?;
    let path = path_of(&database)?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        auth::create_staff(
            &connection,
            UtcTimestamp::now(),
            &display_name,
            &username,
            &password,
        )
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))?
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
    let user = tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        auth::set_active(&connection, &user_id, active, UtcTimestamp::now())
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))??;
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
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_connection(&path)?;
        auth::list_users(&connection)
    })
    .await
    .map_err(|_| HostError::unavailable("sign-in was interrupted"))?
}
