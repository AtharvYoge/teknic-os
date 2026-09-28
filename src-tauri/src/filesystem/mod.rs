mod paths;

pub use paths::{ensure_directories, layout, machine_root, resolve_root, AppPaths, DATA_ROOT_ENV};

#[cfg(test)]
pub use paths::RootSource;
