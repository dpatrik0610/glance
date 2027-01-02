mod analysis;
mod calendar;
mod protected;
mod clipboard;
mod compare;
mod converter;
mod desktop;
mod developer;
mod disk_clean;
mod disk_scan;
mod maps;
mod media;
mod money;
mod notes;
mod process_control;
mod registration;
mod reminders;
mod scripts;
mod secret;
mod speed;
mod startup;
mod stocks;
mod system;
mod terminal;
mod timers;
mod updates;

use tauri::{Emitter, Manager};

#[tauri::command]
fn overtone_settings() -> Vec<overtone::Setting> {
    overtone::settings()
}

#[tauri::command]
fn overtone_update(key: String, value: f32) -> Result<(), String> {
    overtone::update(&key, value)
}

#[tauri::command]
fn overtone_live() -> overtone::Live {
    overtone::live()
}

pub fn run() -> tauri::Result<()> {
    // Relaunching must not replay sign-in scripts or Explorer's --cli request.
    let mut restart_env = tauri::Env::default();
    restart_env.args_os.truncate(1);
    tauri::Builder::default()
        .manage(restart_env)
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(clipboard::History::default())
        .manage(media::Watch::default())
        .manage(terminal::Sessions::default())
        .manage(disk_scan::Scans::default())
        .manage(converter::Converter::default())
        .manage(compare::Folders::default())
        .setup(|app| {
            app.state::<terminal::Sessions>()
                .queue_cli(std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()));
            desktop::setup(app)
        })
        .on_page_load(|view, payload| {
            terminal::page_load(view, payload);
            if view.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                let _ = view.run_on_main_thread(maps::close);
            }
        })
        .invoke_handler(tauri::generate_handler![
            updates::check_update,
            updates::update_status,
            updates::install_update,
            scripts::scripts_database,
            scripts::scripts_active,
            scripts::scripts_list,
            scripts::scripts_save,
            scripts::scripts_delete,
            scripts::scripts_run,
            overtone_settings,
            overtone_update,
            overtone_live,
            desktop::island::top_bar,
            desktop::island::island_layout,
            desktop::island::island_open,
            desktop::island::island_lyrics,
            system::island_stats,
            desktop::shortcut::shortcut_status,
            maps::map_layout,
            calendar::calendar,
            media::media_watch,
            media::media_stop,
            media::media_control,
            money::money_load,
            money::money_save,
            reminders::bill_reminders,
            stocks::stock_quote,
            system::notifications::notifications,
            timers::timer_action,
            timers::timer_alert,
            timers::timer_open,
            secret::copy_secret,
            developer::git_repos,
            developer::git_details,
            developer::developer_open,
            developer::docker,
            developer::cloudflare,
            clipboard::clipboard_mode,
            clipboard::clipboard_list,
            clipboard::clipboard_read,
            clipboard::clipboard_remove,
            converter::converter_open,
            converter::converter_close,
            converter::converter_preview,
            converter::converter_probe,
            converter::converter_save,
            converter::converter_cancel,
            compare::compare_pick,
            compare::compare_folders,
            compare::compare_clear,
            compare::compare_reveal,
            compare::compare_read,
            compare::duplicates::duplicate_roots,
            compare::duplicates::duplicate_scan,
            compare::duplicates::duplicate_cancel,
            compare::duplicates::duplicate_reveal,
            compare::duplicates::duplicate_recycle,
            desktop::shortcut::shortcut_set,
            desktop::shortcut::capture_shortcut,
            notes::legacy_notes,
            notes::sync_stickies,
            notes::reveal_sticky,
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
            system::history::set_usage_recording,
            system::history::pending_usage,
            system::system_snapshot,
            system::process_details,
            system::ports::listening_ports,
            system::ports::stop_listener,
            system::ports::open_port,
            terminal::terminal_open,
            terminal::terminal_validate_directory,
            terminal::terminal_read,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
        ])
        .build(tauri::generate_context!())?
        .run(|app, event| {
            // In tray-only mode a timer alert can be the last window.
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
                && app
                    .try_state::<tauri::menu::MenuItem<tauri::Wry>>()
                    .is_some()
            {
                api.prevent_exit();
            }
        });
    Ok(())
}
