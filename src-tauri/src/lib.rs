//! TEKNIC OS desktop host: a thin platform layer (database connection, filesystem, logging).
//! Business rules live in the TypeScript application, not here.

mod commands;
mod database;
mod error;
mod filesystem;

use tauri::Manager;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

use database::Database;
use error::{HostError, HostResult};
use filesystem::AppPaths;

/// Resolved storage layout, or the reason it could not be prepared (shown by the startup screen).
pub struct StorageState(pub HostResult<AppPaths>);

const LOG_FILE_MAX_BYTES: u128 = 5 * 1024 * 1024;

fn prepare_storage(app: &tauri::App) -> HostResult<AppPaths> {
    let resolver = app.path();
    let io = |error: tauri::Error| HostError::Io {
        message: error.to_string(),
    };

    let (root, source) = filesystem::resolve_root(
        resolver.app_local_data_dir().map_err(io)?,
        &resolver.app_config_dir().map_err(io)?,
        std::env::var(filesystem::DATA_ROOT_ENV).ok(),
    )?;
    let paths = filesystem::layout(root, source, resolver.app_log_dir().map_err(io)?);
    filesystem::ensure_directories(&paths)?;
    Ok(paths)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .targets([
                    Target::new(TargetKind::LogDir {
                        file_name: Some("teknic-os".into()),
                    }),
                    Target::new(TargetKind::Stdout),
                ])
                .max_file_size(LOG_FILE_MAX_BYTES)
                .rotation_strategy(RotationStrategy::KeepSome(10))
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .build(),
        )
        .setup(|app| {
            let storage = prepare_storage(app);
            let database = match &storage {
                Ok(paths) => {
                    log::info!(
                        "Data root: {} ({:?})",
                        paths.root.display(),
                        paths.root_source
                    );
                    Database::open(&paths.database_file)
                }
                Err(error) => {
                    log::error!("Storage could not be prepared: {error}");
                    Database::unavailable(format!("storage unavailable: {error}"))
                }
            };
            app.manage(StorageState(storage));
            app.manage(database);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::paths::app_paths,
            commands::db::db_select,
            commands::db::db_execute,
            commands::db::db_execute_script,
            commands::db::db_reset_session,
        ])
        .run(tauri::generate_context!())
        .expect("failed to start TEKNIC OS");
}
