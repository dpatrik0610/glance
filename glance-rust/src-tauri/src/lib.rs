mod analysis;
mod desktop;
mod disk_clean;
mod disk_scan;
mod startup;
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
        .manage(disk_scan::Scans::default())
        .setup(desktop::setup)
        .on_page_load(terminal::page_load)
        .invoke_handler(tauri::generate_handler![
            analysis::analysis_reports,
            analysis::analysis_stability,
            analysis::analysis_report_detail,
            analysis::analysis_open_tool,
            disk_clean::clean_preview,
            disk_clean::clean_selected,
            disk_clean::clean_reveal,
            disk_scan::disk_scan_start,
            disk_scan::disk_scan_fast_available,
            disk_scan::disk_scan_folder,
            disk_scan::disk_scan_cancel,
            disk_scan::disk_scan_clear,
            disk_scan::disk_scan_pick,
            disk_scan::disk_scan_reveal,
            disk_scan::disk_scan_recycle,
            startup::startup_list,
            startup::startup_action,
            system::system_snapshot,
            system::process_details,
            terminal::terminal_open,
            terminal::terminal_validate_directory,
            terminal::terminal_read,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
        ])
        .run(tauri::generate_context!())
}
