//! TEKNIC OS desktop host: a thin platform layer (database connection, migrations, filesystem,
//! logging). Business rules live in the TypeScript application, not here.

mod ai;
mod auth;
mod backup;
mod commands;
mod database;
mod design;
mod error;
mod filesystem;
mod ocr;
mod pdf;
mod startup;
mod sync;
mod time;
mod trash;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

use error::{HostError, HostResult};
use filesystem::AppPaths;
use startup::StartupReport;

/// Result of the startup sequence, reported to the UI by `startup_status`.
pub struct StartupState(pub HostResult<StartupReport>);

const LOG_FILE_MAX_BYTES: u128 = 5 * 1024 * 1024;

fn prepare_storage(app: &tauri::App) -> HostResult<AppPaths> {
    let resolver = app.path();
    let io = |error: tauri::Error| HostError::Io {
        message: error.to_string(),
    };

    let machine_root = filesystem::machine_root(resolver.app_local_data_dir().map_err(io)?)?;
    let (root, source) = filesystem::resolve_root(
        machine_root.clone(),
        &machine_root,
        std::env::var(filesystem::DATA_ROOT_ENV).ok(),
    )?;
    let paths = filesystem::layout(root, source, resolver.app_log_dir().map_err(io)?);
    filesystem::ensure_directories(&paths)?;
    log::info!(
        "Data root: {} ({:?})",
        paths.root.display(),
        paths.root_source
    );
    Ok(paths)
}

/// The window is created only after startup finished, so the UI can never run against a database
/// that is still being migrated.
fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("TEKNIC OS")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1100.0, 700.0)
        .center()
        .build()?;
    Ok(())
}

/// Starts LAN sync once the database is migrated. A failure (no keyring, no network) is logged
/// and shown on the Sync screen; the rest of the app runs normally.
fn start_sync(
    app: &tauri::App,
    report: &HostResult<StartupReport>,
) -> Result<std::sync::Arc<sync::Engine>, String> {
    use tauri::Emitter;
    let report = report.as_ref().map_err(|e| e.to_string())?;
    let handle = app.handle().clone();
    let config = sync::Config {
        db_path: report.paths.database_file.clone(),
        data_root: report.paths.root.clone(),
        paths: Some(report.paths.clone()),
        port: sync::DEFAULT_PORT,
        discovery: true,
    };
    let on_change = Box::new(move || {
        let _ = handle.emit("sync://changed", ());
    });
    let engine = sync::Engine::new(config, &sync::KeyringStore, on_change)
        .and_then(|engine| engine.start().map(|()| engine))
        .map_err(|e| {
            log::warn!("Sync is not running: {e}");
            e.to_string()
        })?;
    Ok(engine)
}

/// The OCR and PDF-text child processes (see `ocr::isolated`). Returns the exit code when this
/// process was started as one, so `main` exits before any window is created.
pub fn ocr_worker() -> Option<i32> {
    let job = ocr::isolated::Job::from_flag(&std::env::args().nth(1)?)?;
    Some(ocr::isolated::worker_main(job))
}

pub fn run() {
    // A panic would otherwise leave nothing in the log file; record it before the default hook.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("panic: {info}");
        default_hook(info);
    }));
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
            let (report, database) = startup::start(prepare_storage(app));
            // Draft previews never outlive a session.
            if let Err(error) = pdf::preview::clear(&pdf::preview::preview_dir()) {
                log::warn!("Could not clear old previews: {error}");
            }
            let ocr_status = ocr::probe();
            log::info!(
                "OCR subsystem: {} available={}",
                ocr_status.engine,
                ocr_status.available
            );
            app.manage(commands::sync::SyncState(start_sync(app, &report)));
            app.manage(StartupState(report));
            app.manage(database);
            create_main_window(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::startup::startup_status,
            commands::db::db_select,
            commands::db::db_execute,
            commands::db::db_reset_session,
            commands::pdf::render_document_pdf,
            commands::pdf::open_generated_pdf,
            commands::pdf::customer_folder_provision,
            commands::pdf::customer_folder_open,
            commands::pdf::document_files_remove,
            commands::pdf::customer_files_remove,
            commands::pdf::customer_files_restore,
            commands::pdf::render_preview_pdf,
            commands::pdf::preview_clear,
            commands::pdf::trash_purge,
            commands::design::design_read_image,
            commands::design::design_save,
            commands::files::historical_list_files,
            commands::files::historical_read_file,
            commands::ocr::historical_ocr_status,
            commands::ocr::historical_ocr,
            commands::ocr::historical_pdf_text,
            commands::ai::ai_credential_status,
            commands::ai::ai_credential_set,
            commands::ai::ai_credential_clear,
            commands::ai::ai_complete,
            commands::auth::auth_status,
            commands::auth::auth_setup_owner,
            commands::auth::auth_login,
            commands::auth::auth_logout,
            commands::auth::auth_session,
            commands::auth::auth_create_user,
            commands::auth::auth_set_active,
            commands::auth::auth_list_users,
            commands::auth::auth_account,
            commands::auth::auth_change_password,
            commands::auth::auth_new_recovery_key,
            commands::auth::auth_recover,
            commands::auth::auth_reset_password,
            commands::storage::storage_move,
            commands::storage::app_restart,
            commands::backup::backup_create,
            commands::backup::backup_inspect,
            commands::backup::backup_restore,
            commands::sync::sync_status,
            commands::sync::sync_now,
            commands::sync::sync_pair_start,
            commands::sync::sync_pair_cancel,
            commands::sync::sync_pair_join,
            commands::sync::sync_unpair,
            commands::sync::sync_resolve,
        ])
        .build(tauri::generate_context!())
        .expect("failed to start TEKNIC OS")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Ok(engine) = &app.state::<commands::sync::SyncState>().0 {
                    engine.stop();
                }
            }
        });
}
