use serde::Deserialize;
use serde_json::{Value, json};
use std::{fs, io, path::Path};
use tauri::window::{Effect, EffectsBuilder};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub(crate) fn open_capture(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("capture") {
        return window.set_focus();
    }
    WebviewWindowBuilder::new(app, "capture", WebviewUrl::App("index.html".into()))
        .title("Glance Quick Capture")
        .inner_size(540., 110.)
        .center()
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .build()?;
    Ok(())
}

fn read_optional(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text.trim_start_matches('\u{feff}').to_owned())),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn read_notes(dir: &Path) -> io::Result<Vec<Value>> {
    let mut notes: Vec<Value> = if let Some(raw) = read_optional(&dir.join("notes.json"))? {
        serde_json::from_str(&raw)?
    } else if let Some(text) = read_optional(&dir.join("notes.txt"))? {
        vec![json!({"Title":"Notes", "Text":text})]
    } else {
        Vec::new()
    };
    if let Some(raw) = read_optional(&dir.join("stickies.json"))? {
        for mut note in serde_json::from_str::<Vec<Value>>(&raw)? {
            let shown = note.get("Shown").and_then(Value::as_bool).unwrap_or(true);
            let fields = note
                .as_object_mut()
                .ok_or_else(|| io::Error::other("Invalid sticky"))?;
            fields.insert("Sticky".into(), shown.into());
            notes.push(note);
        }
    }
    Ok(notes)
}

#[tauri::command]
pub(crate) async fn legacy_notes(app: AppHandle) -> Result<Vec<Value>, String> {
    let dir = app
        .path()
        .data_dir()
        .map_err(|e| e.to_string())?
        .join("Glance");
    read_notes(&dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn reveal_sticky(app: AppHandle, id: String) -> Result<(), String> {
    let window = app
        .get_webview_window(&format!("sticky-{id}"))
        .ok_or("Sticky unavailable")?;
    window
        .show()
        .and_then(|_| window.unminimize())
        .and_then(|_| window.set_focus())
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct Placement {
    id: String,
    left: Option<f64>,
    top: Option<f64>,
    width: f64,
    height: f64,
}

#[tauri::command]
pub(crate) async fn sync_stickies(app: AppHandle, pins: Vec<Placement>) -> Result<(), String> {
    if pins
        .iter()
        .any(|p| p.id.len() != 32 || !p.id.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err("Invalid sticky identifier".into());
    }
    for (label, window) in app.webview_windows() {
        if let Some(id) = label.strip_prefix("sticky-")
            && !pins.iter().any(|p| p.id == id)
        {
            window.destroy().map_err(|e| e.to_string())?;
        }
    }
    for (index, pin) in pins.iter().enumerate() {
        let label = format!("sticky-{}", pin.id);
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let mut builder =
            WebviewWindowBuilder::new(&app, label, WebviewUrl::App("index.html".into()))
                .title("Glance sticky")
                .decorations(false)
                .transparent(true)
                .effects(EffectsBuilder::new().effect(Effect::Acrylic).build())
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .min_inner_size(240., 150.);
        if let Some(primary) = app.primary_monitor().map_err(|e| e.to_string())? {
            let area = primary.work_area();
            let origin = area.position.to_logical::<f64>(primary.scale_factor());
            let size = area.size.to_logical::<f64>(primary.scale_factor());
            let width = pin.width.clamp(240., size.width.max(240.));
            let height = pin.height.clamp(150., size.height.max(150.));
            let offset = (index % 6) as f64 * 28.;
            let saved = pin.left.zip(pin.top).filter(|&(x, y)| {
                app.available_monitors()
                    .unwrap_or_default()
                    .iter()
                    .any(|monitor| {
                        let area = monitor.work_area();
                        let pos = area.position.to_logical::<f64>(monitor.scale_factor());
                        let size = area.size.to_logical::<f64>(monitor.scale_factor());
                        x >= pos.x
                            && x + 80. <= pos.x + size.width
                            && y >= pos.y
                            && y + 40. <= pos.y + size.height
                    })
            });
            let (x, y) = saved.unwrap_or((
                origin.x + (size.width - width - 24. - offset).max(0.),
                origin.y + 72. + offset,
            ));
            builder = builder.inner_size(width, height).position(x, y);
        }
        builder.build().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imports_without_modifying_sources() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        fs::write(dir.join("notes.txt"), "old pad").unwrap();
        assert_eq!(read_notes(dir).unwrap()[0]["Text"], "old pad");
        let raw = r#"[{"Text":"newer"}]"#;
        fs::write(dir.join("notes.json"), raw).unwrap();
        fs::write(dir.join("stickies.json"), r#"[{},{"Shown":false}]"#).unwrap();
        assert_eq!(
            read_notes(dir).unwrap(),
            vec![
                json!({"Text":"newer"}),
                json!({"Sticky":true}),
                json!({"Shown":false,"Sticky":false})
            ]
        );
        assert_eq!(fs::read_to_string(dir.join("notes.json")).unwrap(), raw);
        fs::write(dir.join("notes.json"), "[").unwrap();
        assert!(read_notes(dir).is_err());
    }
}
