mod capture;

use crate::desktop::shortcut::SETTINGS;
use serde::Serialize;
use std::{sync::Mutex, time::SystemTime};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, ipc::Response};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

const PREF: &str = "ClipboardMode";
const MAX_BYTES: usize = 64 * 1024 * 1024;
pub(crate) type History = Mutex<Store>;

#[derive(Default)]
pub(crate) struct Store {
    mode: u32,
    worker: Option<u32>,
    generation: u64,
    next: u64,
    clips: Vec<Entry>,
}

struct Clip {
    text: String,
    png: Vec<u8>,
    thumbnail: Option<String>,
}

struct Entry {
    id: u64,
    time: u64,
    clip: Clip,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    id: u64,
    time: u64,
    text: String,
    thumbnail: Option<String>,
}

impl Store {
    fn insert(&mut self, clip: Clip) {
        self.clips
            .retain(|entry| entry.clip.text != clip.text || entry.clip.png != clip.png);
        self.next += 1;
        let time = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        self.clips.insert(
            0,
            Entry {
                id: self.next,
                time,
                clip,
            },
        );
        self.clips.truncate(100);
        let mut bytes = 0;
        let mut images = 0;
        self.clips.retain(|entry| {
            let item = &entry.clip;
            images += usize::from(!item.png.is_empty());
            if images > 20 && !item.png.is_empty() {
                return false;
            }
            bytes +=
                item.png.len() + item.text.len() + item.thumbnail.as_ref().map_or(0, String::len);
            bytes <= MAX_BYTES
        });
    }
}

fn configure(app: &AppHandle, mode: u32, save: bool) -> Result<(), String> {
    if mode > 2 {
        return Err("Invalid recording mode".into());
    }
    let history = app.state::<History>();
    let mut store = history.lock().map_err(|_| "Clipboard unavailable")?;
    if mode != 0 && store.worker.is_none() {
        store.worker = Some(capture::start(app.clone())?);
    }
    if save {
        let saved = RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(SETTINGS)
            .and_then(|(key, _)| key.set_value(PREF, &mode));
        if saved.is_err() {
            if store.mode == 0 {
                capture::stop(store.worker.take());
            }
            return Err("Could not save clipboard settings".into());
        }
    }
    if mode == 0 {
        capture::stop(store.worker.take());
    }
    store.mode = mode;
    store.generation += 1;
    Ok(())
}

pub(crate) fn setup(app: &AppHandle) {
    if let Ok(mode) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(SETTINGS)
        .and_then(|key| key.get_value::<u32, _>(PREF))
        && let Err(error) = configure(app, mode, false)
    {
        eprintln!("{error}");
    }
}

fn check(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn clipboard_mode(window: WebviewWindow, mode: Option<u32>) -> Result<u32, String> {
    check(&window)?;
    if let Some(mode) = mode {
        configure(window.app_handle(), mode, true)?;
    }
    Ok(window
        .state::<History>()
        .lock()
        .map_err(|_| "Clipboard unavailable")?
        .mode)
}

#[tauri::command]
pub(crate) async fn clipboard_list(
    window: WebviewWindow,
    query: String,
) -> Result<Vec<Preview>, String> {
    check(&window)?;
    let query = query.to_lowercase();
    let history = window.state::<History>();
    let store = history.lock().map_err(|_| "Clipboard unavailable")?;
    Ok(store
        .clips
        .iter()
        .filter(|e| query.is_empty() || e.clip.text.to_lowercase().contains(&query))
        .map(|e| Preview {
            id: e.id,
            time: e.time,
            text: e.clip.text.chars().take(400).collect(),
            thumbnail: e.clip.thumbnail.clone(),
        })
        .collect())
}

#[tauri::command]
pub(crate) async fn clipboard_read(window: WebviewWindow, id: u64) -> Result<Response, String> {
    check(&window)?;
    let history = window.state::<History>();
    let store = history.lock().map_err(|_| "Clipboard unavailable")?;
    let item = &store
        .clips
        .iter()
        .find(|e| e.id == id)
        .ok_or("Item removed")?
        .clip;
    Ok(Response::new(if item.png.is_empty() {
        item.text.as_bytes().to_vec()
    } else {
        item.png.clone()
    }))
}

#[tauri::command]
pub(crate) fn clipboard_remove(
    window: WebviewWindow,
    id: Option<u64>,
    all: bool,
) -> Result<(), String> {
    check(&window)?;
    let history = window.state::<History>();
    let mut store = history.lock().map_err(|_| "Clipboard unavailable")?;
    if all {
        store.generation += 1;
        store.clips.clear();
    } else {
        store.clips.retain(|entry| Some(entry.id) != id);
    }
    drop(store);
    window
        .emit_to("main", "clipboard-changed", ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_limits_and_recency() {
        let mut store = Store::default();
        let text = |n: u8| Clip {
            text: n.to_string(),
            png: vec![],
            thumbnail: None,
        };
        for n in 0..110 {
            store.insert(text(n));
        }
        store.insert(text(10));
        assert_eq!(store.clips.len(), 100);
        assert_eq!(store.clips[0].clip.text, "10");
        assert_eq!(store.clips[1].clip.text, "109");
        for n in 0..24 {
            store.insert(Clip {
                png: vec![n],
                ..text(n)
            });
        }
        assert_eq!(
            store
                .clips
                .iter()
                .filter(|e| !e.clip.png.is_empty())
                .count(),
            20
        );
        assert!(
            store
                .clips
                .iter()
                .any(|e| e.clip.text == "10" && e.clip.png.is_empty())
        );
    }
}
