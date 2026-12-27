mod desktop;
mod system;
mod terminal;

pub fn run() -> tauri::Result<()> {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|arg| arg == "--exit") {
                app.exit(0);
            } else {
                desktop::activate(app, desktop::Trigger::Open);
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(terminal::Sessions::default())
        .setup(desktop::setup)
        .on_page_load(terminal::page_load)
        .invoke_handler(tauri::generate_handler![
            system::system_snapshot,
            terminal::terminal_open,
            terminal::terminal_validate_directory,
            terminal::terminal_read,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
        ])
        .run(tauri::generate_context!())
}
