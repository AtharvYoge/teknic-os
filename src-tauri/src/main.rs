// Hide the console window in Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = teknic_os_lib::ocr_worker() {
        std::process::exit(code);
    }
    teknic_os_lib::run();
}
