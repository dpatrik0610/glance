pub(crate) mod island;
pub(crate) mod shortcut;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{
    App, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    ICoreWebView2_19,
};
use windows_core::Interface;
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

pub(crate) enum Trigger {
    Open,
    Tray,
    Hotkey,
}

impl Trigger {
    fn should_hide(&self, visible: bool, minimized: bool, foreground: bool) -> bool {
        visible
            && !minimized
            && match self {
                Self::Open => false,
                Self::Tray => true,
                Self::Hotkey => foreground,
            }
    }
}

pub(crate) fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let has_flag = |flag: &str| std::env::args_os().any(|arg| arg == flag);
    if has_flag("--exit") {
        app.handle().exit(0);
        return Ok(());
    }
    let shortcut_status = shortcut::setup(app, has_flag("--no-hotkey"));
    let tray_ready = match install_tray(app, &shortcut_status) {
        Ok(()) => true,
        Err(error) => {
            eprintln!("Tray unavailable, closing the window will exit Glance: {error}");
            false
        }
    };

    if tray_ready {
        island::setup(app.handle());
    }
    crate::system::history::setup(app)?;
    crate::clipboard::setup(app.handle());
    crate::system::notifications::setup(app);
    crate::scripts::setup(
        app,
        has_flag("--tray") && crate::registration::starts_with_windows(),
    );
    crate::timers::setup(app);
    crate::updates::setup(app);
    crate::reminders::setup(app);
    crate::developer::monitor_cloudflare(app.handle().clone());
    if !tray_ready || !has_flag("--tray") {
        open_window(app.handle(), tray_ready)?;
    }
    Ok(())
}

fn open_window(app: &AppHandle, tray_ready: bool) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .ok_or(tauri::Error::WindowNotFound)?;
    let window = WebviewWindowBuilder::from_config(app, config)?.build()?;
    crate::compare::listen_for_drops(&window)?;
    if let Err(error) = size_startup_window(
        &window,
        LogicalSize::new(
            config.min_width.unwrap_or_default(),
            config.min_height.unwrap_or_default(),
        ),
    ) {
        eprintln!("Could not size the startup window: {error}");
    }
    let main = window.clone();
    let minimized = AtomicBool::new(false);
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } if tray_ready => {
            if main.hide().is_ok() {
                api.prevent_close();
                update_webview(&main, false);
            }
        }
        WindowEvent::Resized(size) => {
            let now_minimized = size.width == 0 || size.height == 0;
            if minimized.swap(now_minimized, Ordering::Relaxed) != now_minimized {
                update_webview(&main, !now_minimized && main.is_visible().unwrap_or(true));
            }
        }
        _ => {}
    });

    window.show()?;
    window.set_focus()
}

fn size_startup_window(window: &WebviewWindow, minimum: LogicalSize<f64>) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()? else {
        return Ok(());
    };
    let area = monitor.work_area();
    let minimum = minimum.to_physical::<u32>(monitor.scale_factor());
    let fitted_minimum = PhysicalSize::new(
        minimum.width.min(area.size.width),
        minimum.height.min(area.size.height),
    );
    if fitted_minimum != minimum {
        window.set_min_size(Some(fitted_minimum))?;
    }

    let size = startup_size(area.size, fitted_minimum);
    window.set_size(size)?;
    window.set_position(PhysicalPosition::new(
        area.position.x + ((area.size.width - size.width) / 2) as i32,
        area.position.y + ((area.size.height - size.height) / 2) as i32,
    ))
}

fn startup_size(area: PhysicalSize<u32>, minimum: PhysicalSize<u32>) -> PhysicalSize<u32> {
    PhysicalSize::new(
        (area.width - area.width / 10).max(minimum.width),
        (area.height - area.height / 10).max(minimum.height),
    )
}

fn install_tray(app: &App, shortcut_status: &str) -> Result<(), Box<dyn std::error::Error>> {
    let icon = app.default_window_icon().ok_or("Missing Glance icon")?;
    let open = MenuItem::with_id(
        app,
        "open",
        format!("Open Glance ({shortcut_status})"),
        true,
        None::<&str>,
    )?;
    let exit = MenuItem::with_id(app, "exit", "Exit", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "Restart Glance", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &restart, &exit])?;
    let title = if crate::updates::development(app.handle()) {
        "Glance Dev"
    } else {
        "Glance"
    };
    let (hover, hovered) = tokio::sync::watch::channel(false);
    let tray = TrayIconBuilder::new()
        .icon(icon.clone())
        .tooltip(title)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => activate(app, Trigger::Open),
            "restart" => app.request_restart(),
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| match event {
            TrayIconEvent::Enter { .. } => {
                hover.send_replace(true);
            }
            TrayIconEvent::Leave { .. } => {
                hover.send_replace(false);
            }
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => activate(tray.app_handle(), Trigger::Tray),
            _ => {}
        })
        .build(app)?;
    tauri::async_runtime::spawn(crate::system::tray::update(tray, title, hovered));
    app.manage(open);
    Ok(())
}

pub(crate) fn activate(app: &AppHandle, trigger: Trigger) {
    if let Err(error) = toggle(app, trigger) {
        eprintln!("Could not toggle Glance: {error}");
    }
}

fn toggle(app: &AppHandle, trigger: Trigger) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return open_window(app, true);
    };
    // SAFETY: GetForegroundWindow takes no parameters and we only compare the handle.
    let foreground = unsafe { GetForegroundWindow() } == window.hwnd()?.0;
    let minimized = window.is_minimized()?;
    let hide = trigger.should_hide(window.is_visible()?, minimized, foreground);
    if hide {
        window.hide()?;
    } else {
        if minimized {
            window.unminimize()?;
        }
        window.show()?;
    }
    update_webview(&window, !hide);
    if !hide {
        window.set_focus()?;
    }
    Ok(())
}

fn update_webview(window: &WebviewWindow, visible: bool) {
    if let Err(error) = window.emit("glance-visibility", visible) {
        eprintln!("Could not send visibility change: {error}");
    }
    if let Err(error) = window.with_webview(move |webview| {
        // SAFETY: with_webview runs on the controller's owning thread.
        unsafe {
            let controller = webview.controller();
            if let Err(error) = controller.SetIsVisible(visible) {
                eprintln!("Could not change WebView2 visibility: {error}");
            }
            let Ok(view) = controller
                .CoreWebView2()
                .and_then(|view| view.cast::<ICoreWebView2_19>())
            else {
                return;
            };
            let target = if visible {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            };
            if let Err(error) = view.SetMemoryUsageTargetLevel(target) {
                eprintln!("Could not change WebView2 memory target: {error}");
            }
        }
    }) {
        eprintln!("Could not access WebView2: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::{PhysicalSize, Trigger, startup_size};

    #[test]
    fn startup_window_fills_ninety_percent_of_the_work_area() {
        assert_eq!(
            startup_size(PhysicalSize::new(1920, 1040), PhysicalSize::new(820, 560)),
            PhysicalSize::new(1728, 936),
        );
    }

    #[test]
    fn startup_window_respects_the_minimum_on_small_displays() {
        assert_eq!(
            startup_size(PhysicalSize::new(900, 600), PhysicalSize::new(820, 560)),
            PhysicalSize::new(820, 560),
        );
    }

    #[test]
    fn hotkey_raises_a_buried_window_but_tray_click_hides_it() {
        assert!(!Trigger::Hotkey.should_hide(true, false, false));
        assert!(Trigger::Tray.should_hide(true, false, false));
    }

    #[test]
    fn hotkey_hides_the_foreground_window() {
        assert!(Trigger::Hotkey.should_hide(true, false, true));
    }

    #[test]
    fn hidden_or_minimized_windows_are_restored() {
        for trigger in [Trigger::Tray, Trigger::Hotkey, Trigger::Open] {
            assert!(!trigger.should_hide(false, false, false));
            assert!(!trigger.should_hide(true, true, false));
        }
    }

    #[test]
    fn second_launch_never_hides_the_foreground_window() {
        assert!(!Trigger::Open.should_hide(true, false, true));
    }
}
