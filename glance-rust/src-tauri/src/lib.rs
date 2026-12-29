mod analysis;
mod desktop;
mod disk_clean;
mod disk_scan;
mod registration;
mod speed;
mod startup;
mod system;
mod terminal;

use tauri::{Emitter, Manager};

pub fn run() -> tauri::Result<()> {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|arg| arg == "--exit") {
                app.exit(0);
            } else {
                if app.state::<terminal::Sessions>().queue_cli(args)
                    && let Err(error) = app.emit("glance-cli", ())
                {
                    eprintln!("Could not notify Glance of Explorer request: {error}");
                }
                desktop::activate(app, desktop::Trigger::Open);
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(terminal::Sessions::default())
        .manage(disk_scan::Scans::default())
        .setup(|app| {
            app.state::<terminal::Sessions>()
                .queue_cli(std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()));
            desktop::setup(app)
        })
        .on_page_load(terminal::page_load)
        .invoke_handler(tauri::generate_handler![
            desktop::shortcut::shortcut_status,
            desktop::shortcut::shortcut_set,
            registration::registration_status,
            registration::registration_set,
            terminal::terminal_requests,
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
            speed::network_public_ip,
            speed::network_speed_start,
            system::network::network_adapters,
            system::network::network_connections,
            system::network::network_latency,
            system::network::network_dns,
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
