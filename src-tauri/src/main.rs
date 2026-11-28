#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::ffi::OsStr;

const VERSION: &str = concat!(env!("CARGO_PKG_NAME"), " ", env!("CARGO_PKG_VERSION"));
const HELP: &str = concat!(
    "Usage: ",
    env!("CARGO_PKG_NAME"),
    " [OPTION]\n\n",
    "Run without arguments to open the desktop app.\n\n",
    "Options:\n",
    "  -h, --help     Show this help\n",
    "  -V, --version  Show the app version",
);

fn main() {
    let arg = std::env::args_os().nth(1);
    let output = match arg.as_deref().and_then(OsStr::to_str) {
        Some("-h" | "--help") => HELP.to_owned(),
        Some("-V" | "--version") => version_with_build(),
        _ => return cats_configurator_lib::run(),
    };

    #[cfg(windows)]
    attach_parent_console_if_needed();

    println!("{output}");
}

fn version_with_build() -> String {
    match (
        option_env!("CATS_BUILD_REVISION"),
        option_env!("CATS_BUILD_TIMESTAMP"),
    ) {
        (Some(revision), Some(time)) => format!("{VERSION} ({revision}, built {time})"),
        (Some(revision), None) => format!("{VERSION} ({revision})"),
        (None, Some(time)) => format!("{VERSION} (built {time})"),
        (None, None) => VERSION.to_owned(),
    }
}

#[cfg(windows)]
fn attach_parent_console_if_needed() {
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::Console::{ATTACH_PARENT_PROCESS, AttachConsole, GetStdHandle, STD_OUTPUT_HANDLE},
    };

    // SAFETY: Both Win32 calls take only fixed values and borrow no memory.
    // Keep stdout intact when the caller already provided a console or pipe.
    unsafe {
        let output = GetStdHandle(STD_OUTPUT_HANDLE);
        if output.is_null() || output == INVALID_HANDLE_VALUE {
            AttachConsole(ATTACH_PARENT_PROCESS);
        }
    }
}
