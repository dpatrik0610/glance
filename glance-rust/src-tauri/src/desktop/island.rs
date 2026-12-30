use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use windows_sys::Win32::{
    Foundation::RECT,
    UI::WindowsAndMessaging::{GetForegroundWindow, GetShellWindow, GetWindowRect, IsZoomed},
};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

const LABEL: &str = "island";

fn show(app: &AppHandle) -> tauri::Result<()> {
    let bar = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::default())
        .title("Glance top bar")
        .inner_size(440., 36.)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .visible(false)
        .disable_drag_drop_handler()
        .build()?;
    let handle = app.clone();
    bar.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            handle.state::<crate::media::Watch>().stop_window(LABEL);
            crate::system::stop_island_stats();
            overtone::enable(false, || {});
        }
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn island_lyrics(app: AppHandle) -> tauri::Result<()> {
    const LYRICS: &str = "lyrics";
    if let Some(panel) = app.get_webview_window(LYRICS) {
        return panel.set_focus();
    }

    let cursor = app.cursor_position()?;
    let mut builder = WebviewWindowBuilder::new(&app, LYRICS, WebviewUrl::default())
        .title("Glance lyrics")
        .inner_size(360., 600.)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .disable_drag_drop_handler();
    if let Some(monitor) = app.monitor_from_point(cursor.x, cursor.y)? {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let size = area.size.to_logical::<f64>(scale);
        let width = size.width.min(360.);
        let height = size.height.min(600.);
        let x = (cursor.x - width * scale / 2.).clamp(
            area.position.x as f64,
            area.position.x as f64 + (size.width - width) * scale,
        );
        let y = (cursor.y - 36. * scale).clamp(
            area.position.y as f64,
            area.position.y as f64 + (size.height - height) * scale,
        );
        builder = builder
            .inner_size(width, height)
            .position(x / scale, y / scale);
    }
    let panel = builder.build()?;
    panel.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            app.state::<crate::media::Watch>().stop_window(LYRICS);
        }
    });
    Ok(())
}

pub(super) fn setup(app: &AppHandle) {
    let enabled = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(super::shortcut::SETTINGS)
        .and_then(|key| key.get_value::<u32, _>("TopBar"))
        .unwrap_or(1);
    if enabled != 0
        && let Err(error) = show(app)
    {
        eprintln!("Could not open top bar: {error}");
    }
}

#[tauri::command]
pub(crate) async fn top_bar(app: AppHandle, enabled: Option<bool>) -> Result<bool, String> {
    let current = app.get_webview_window(LABEL);
    let Some(enabled) = enabled else {
        return Ok(current.is_some());
    };
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(super::shortcut::SETTINGS)
        .map_err(|e| e.to_string())?;
    let previous = current.is_some();
    key.set_value("TopBar", &u32::from(enabled))
        .map_err(|e| e.to_string())?;
    let result = match (current, enabled) {
        (None, true) => show(&app),
        (Some(bar), false) => bar.destroy(),
        _ => Ok(()),
    };
    if let Err(error) = result {
        let _ = key.set_value("TopBar", &u32::from(previous));
        return Err(error.to_string());
    }
    if previous != enabled {
        crate::timers::island_changed(&app, enabled);
    }
    Ok(enabled)
}

#[tauri::command]
pub(crate) async fn island_open(app: AppHandle) -> Result<(), String> {
    super::toggle(&app, super::Trigger::Open).map_err(|e| e.to_string())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Strip,
    Compact,
    Expanded,
}

fn bounds(width: u32, scale: f64, mode: Mode, bar_width: u32) -> (i32, PhysicalSize<u32>) {
    let open_width = f64::from(bar_width.clamp(400, 520));
    let (w, h) = match mode {
        Mode::Strip => (96., 8.),
        // Include the hover gap above the open island so revealing it keeps the pointer inside.
        Mode::Compact => (open_width, 44.),
        Mode::Expanded => (open_width, 182.),
    };
    let size = tauri::LogicalSize::new(w, h).to_physical::<u32>(scale);
    let size = PhysicalSize::new(size.width.min(width), size.height);
    ((width as i32 - size.width as i32) / 2, size)
}

#[tauri::command]
pub(crate) fn island_layout(
    window: WebviewWindow,
    mode: Mode,
    bar_width: u32,
    hide_fullscreen: bool,
    overtone_enabled: bool,
) -> Result<&'static str, String> {
    if window.label() != LABEL {
        return Err("Invalid window".into());
    }
    let island = window.clone();
    if overtone::enable(overtone_enabled, move || {
        let _ = island.emit("overtone-visibility", ());
    }) {
        if window.is_visible().map_err(|e| e.to_string())? {
            window.hide().map_err(|e| e.to_string())?;
        }
        return Ok("overtone");
    }
    layout(&window, mode, bar_width, hide_fullscreen).map_err(|e| e.to_string())
}

fn layout(
    window: &WebviewWindow,
    mode: Mode,
    bar_width: u32,
    hide_fullscreen: bool,
) -> tauri::Result<&'static str> {
    let Some(screen) = window.primary_monitor()? else {
        return Ok("normal");
    };
    let origin = screen.position();
    let size = screen.size();
    let mut rect = RECT::default();
    // SAFETY: Only inspect the foreground handle and write to our own rectangle.
    let state = unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null()
            || hwnd == GetShellWindow()
            || GetWindowRect(hwnd, &mut rect) == 0
            || rect.left > origin.x
            || rect.top > origin.y
            || rect.right < origin.x + size.width as i32
        {
            "normal"
        } else if rect.left == origin.x
            && rect.top == origin.y
            && rect.right == origin.x + size.width as i32
            && rect.bottom == origin.y + size.height as i32
        {
            "fullscreen"
        } else if IsZoomed(hwnd) != 0 {
            "maximized"
        } else if rect.bottom >= origin.y + size.height as i32 {
            "fullscreen"
        } else {
            "normal"
        }
    };
    if state == "fullscreen" && hide_fullscreen {
        if window.is_visible()? {
            window.hide()?;
        }
        return Ok(state);
    }
    let (offset, target) = bounds(size.width, screen.scale_factor(), mode, bar_width);
    let position = PhysicalPosition::new(
        origin.x + offset,
        origin.y + (2. * screen.scale_factor()).round() as i32,
    );
    if window.outer_size()? != target {
        window.set_size(target)?;
    }
    if window.outer_position()? != position {
        window.set_position(position)?;
    }
    if !window.is_visible()? {
        window.show()?;
    }
    Ok(if state == "fullscreen" {
        "normal"
    } else {
        state
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn open_width_is_bounded_and_strip_stays_small() {
        assert_eq!(bounds(1920, 1., Mode::Compact, 0).1.width, 400);
        assert_eq!(bounds(1920, 1., Mode::Expanded, 999).1.width, 520);
        assert_eq!(bounds(1920, 1., Mode::Strip, 520).1.width, 96);
    }

    #[test]
    fn stays_centered_at_fractional_dpi() {
        for mode in [Mode::Strip, Mode::Compact, Mode::Expanded] {
            let (left, size) = bounds(1921, 1.25, mode, 440);
            assert!((left * 2 + size.width as i32 - 1921).abs() <= 1);
        }
    }
}
