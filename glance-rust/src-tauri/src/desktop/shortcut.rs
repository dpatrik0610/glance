use std::{io::ErrorKind, sync::Mutex};

use serde::Serialize;
use tauri::{App, AppHandle, Manager, State, Wry, menu::MenuItem};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

use super::{Trigger, activate};

const DEFAULT: &str = "Win+Shift+G";
pub(crate) const SETTINGS: &str = r"Software\GlanceRust";
const VALUE: &str = "ShowShortcut";

#[derive(Clone, Serialize)]
pub(crate) struct Status {
    shortcut: String,
    disabled: bool,
    error: Option<String>,
}

fn parse(text: &str) -> Result<Shortcut, &'static str> {
    const INVALID: &str = "Use Win, Ctrl, Alt or Shift with a key, such as Win+Shift+G.";
    if text.len() > 64
        || !text.is_ascii()
        || text.contains('&')
        || text.bytes().any(|b| b.is_ascii_control())
    {
        return Err(INVALID);
    }
    let shortcut: Shortcut = text
        .to_ascii_uppercase()
        .replace("WIN", "SUPER")
        .parse()
        .map_err(|_| INVALID)?;
    if shortcut.mods.is_empty()
        || shortcut.mods.bits().count_ones() as usize != text.matches('+').count()
    {
        return Err(INVALID);
    }
    Ok(shortcut)
}

fn load() -> Result<(String, Shortcut), String> {
    let saved = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(SETTINGS)
        .and_then(|key| key.get_value::<String, _>(VALUE));
    let value = match saved {
        Ok(value) => value,
        Err(error) if error.kind() == ErrorKind::NotFound => DEFAULT.into(),
        Err(error) => return Err(format!("Could not read the shortcut: {error}")),
    };
    let key = parse(&value)?;
    Ok((value, key))
}

fn save(value: &str) -> Result<(), String> {
    RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(SETTINGS)
        .and_then(|(key, _)| key.set_value(VALUE, &value))
        .map_err(|error| format!("Could not save the shortcut: {error}"))
}

fn register(app: &AppHandle, key: Shortcut) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(key, |app, _, event| {
            if event.state == ShortcutState::Pressed {
                activate(app, Trigger::Hotkey);
            }
        })
        .map_err(|_| "Shortcut unavailable. Another app may be using it.".into())
}

pub(super) fn setup(app: &App, disabled: bool) -> String {
    let mut status = Status {
        shortcut: DEFAULT.into(),
        disabled,
        error: None,
    };
    match load() {
        Ok((value, key)) => {
            status.shortcut = value;
            if !disabled {
                status.error = register(app.handle(), key).err();
            }
        }
        Err(error) => status.error = Some(error),
    }
    let label = if disabled {
        "Shortcut disabled".into()
    } else if status.error.is_some() {
        format!("{} unavailable", status.shortcut)
    } else {
        status.shortcut.clone()
    };
    app.manage(Mutex::new(status));
    label
}

#[tauri::command]
pub(crate) fn shortcut_status(state: State<'_, Mutex<Status>>) -> Result<Status, String> {
    Ok(state.try_lock().map_err(|_| "Shortcut is busy.")?.clone())
}

#[tauri::command]
pub(crate) fn shortcut_set(
    app: AppHandle,
    state: State<'_, Mutex<Status>>,
    shortcut: String,
) -> Result<Status, String> {
    let mut status = state.try_lock().map_err(|_| "Shortcut is busy.")?;
    if status.disabled {
        return Err("Shortcut disabled by --no-hotkey.".into());
    }
    let shortcut = shortcut.trim();
    let next = parse(shortcut)?;
    let previous = parse(&status.shortcut)?;
    let manager = app.global_shortcut();
    let active = manager.is_registered(previous);
    if active && next == previous {
        return Ok(status.clone());
    }

    // Reserve the new combination before releasing the working one.
    register(&app, next)?;
    if let Err(error) = save(shortcut) {
        manager
            .unregister(next)
            .map_err(|_| format!("{error} Restart Glance to release the extra shortcut."))?;
        return Err(error);
    }
    status.shortcut = shortcut.into();
    status.error = None;
    if active && manager.unregister(previous).is_err() {
        status.error = Some("Restart Glance to release the old shortcut.".into());
    }
    if let Some(item) = app.try_state::<MenuItem<Wry>>()
        && let Err(error) = item.set_text(format!("Open Glance ({shortcut})"))
    {
        eprintln!("Could not update the tray shortcut: {error}");
    }
    Ok(status.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_windows_notation_and_distinct_modified_keys() {
        assert_eq!(parse(DEFAULT), parse("Super+Shift+G"));
        for text in ["ctrl + alt + 1", "Win+F24", "Shift+F1", DEFAULT] {
            assert!(parse(text).is_ok(), "{text}");
        }
        for text in [
            "",
            "A",
            "Ctrl",
            "Win+Win+A",
            "Alt+X+Z",
            "Win++1",
            "Ctrl+&",
            "Shift+X\n",
        ] {
            assert!(parse(text).is_err(), "{text}");
        }
    }
}
