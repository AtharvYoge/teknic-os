pub mod customers;
mod paths;
pub mod relocate;
pub mod trash_files;

pub use paths::{ensure_directories, layout, machine_root, resolve_root, AppPaths, DATA_ROOT_ENV};

#[cfg(test)]
pub use paths::RootSource;
