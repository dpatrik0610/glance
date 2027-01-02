// Tauri sets dev for the hot-reload server only.
#![cfg_attr(not(dev), windows_subsystem = "windows")]

fn main() -> tauri::Result<()> {
    glance_rust_lib::run()
}
