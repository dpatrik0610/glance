mod picture;
mod video;

use crate::{compare::Folders, disk_scan::shell};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{
    State,
    ipc::{Channel, InvokeBody, Request, Response},
};
use tempfile::Builder;

type Result<T> = std::result::Result<T, String>;
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Default)]
pub struct Converter {
    selections: Mutex<Vec<Arc<Selection>>>,
    active: Mutex<Option<Arc<AtomicBool>>>,
}

struct Selection {
    media: bool,
    id: String,
    paths: Vec<PathBuf>,
    paste: Option<Vec<u8>>,
}

impl Converter {
    fn get(&self, id: &str) -> Result<Arc<Selection>> {
        self.selections
            .lock()
            .map_err(error)?
            .iter()
            .find(|s| s.id == id)
            .cloned()
            .ok_or_else(|| "Reopen your files to continue.".into())
    }
}

#[tauri::command]
pub fn converter_open(
    state: State<'_, Converter>,
    folders: State<'_, Folders>,
    request: Request<'_>,
) -> Result<String> {
    let media = matches!(request.body(), InvokeBody::Json(data) if data["media"] == true);
    let (paths, paste) = match request.body() {
        InvokeBody::Raw(data) => {
            if data.len() > 64 * 1024 * 1024 {
                return Err("Paste an image under 64 MiB.".into());
            }
            (vec![PathBuf::from("Clipboard.png")], Some(data.clone()))
        }
        _ => {
            let paths = folders.take_drop()?;
            if paths.is_empty() || paths.iter().any(|p| !Path::new(p).is_absolute()) {
                return Err("Choose local files.".into());
            }
            (paths.into_iter().map(PathBuf::from).collect(), None)
        }
    };
    let id = getrandom::u64().map_err(error)?.to_string();
    let mut selections = state.selections.lock().map_err(error)?;
    selections.retain(|s| s.media != media);
    selections.push(Arc::new(Selection {
        media,
        id: id.clone(),
        paths,
        paste,
    }));
    Ok(id)
}

#[tauri::command]
pub fn converter_close(state: State<'_, Converter>, id: String) -> Result<()> {
    state
        .selections
        .lock()
        .map_err(error)?
        .retain(|s| s.id != id);
    Ok(())
}

#[tauri::command]
pub async fn converter_preview(
    state: State<'_, Converter>,
    id: String,
    index: usize,
    options: Option<picture::Options>,
    copy: bool,
) -> Result<Response> {
    let selection = state.get(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = selection.paths.get(index).ok_or("Select an image.")?;
        let image = picture::load(path, selection.paste.as_deref())?;
        picture::preview(image, options, copy).map(Response::new)
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub async fn converter_probe(
    state: State<'_, Converter>,
    id: String,
    options: video::Options,
) -> Result<video::Info> {
    let selection = state.get(&id)?;
    tauri::async_runtime::spawn_blocking(move || video::probe(&selection.paths[0], &options))
        .await
        .map_err(error)?
}

#[tauri::command]
pub fn converter_cancel(state: State<'_, Converter>) -> Result<()> {
    if let Some(flag) = state.active.lock().map_err(error)?.as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Export {
    Image(picture::Options),
    Media(video::Options),
}

#[derive(Serialize)]
pub struct Report {
    saved: usize,
    bytes: u64,
    folder: String,
    errors: Vec<String>,
    cancelled: bool,
}

fn target(folder: &Path, stem: &str, ext: &str, file: tempfile::TempPath) -> Result<()> {
    let mut temp = file;
    for n in 0..10000 {
        let name = if n == 0 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem} ({n}).{ext}")
        };
        match temp.persist_noclobber(folder.join(name)) {
            Ok(()) => return Ok(()),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => temp = e.path,
            Err(e) => return Err(error(e)),
        }
    }
    Err("Too many files with the same name.".into())
}

#[tauri::command]
pub async fn converter_save(
    window: tauri::Window,
    state: State<'_, Converter>,
    id: String,
    name: String,
    export: Export,
    progress: Channel<f64>,
) -> Result<Option<Report>> {
    let selection = state.get(&id)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = state.active.lock().map_err(error)?;
        if active.is_some() {
            return Err("Another export is running.".into());
        }
        *active = Some(cancel.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = shell::pick(window)? else {
            return Ok(None);
        };
        let mut report = Report {
            saved: 0,
            bytes: 0,
            folder,
            errors: vec![],
            cancelled: false,
        };
        let count = selection.paths.len();
        for (i, path) in selection.paths.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let stem = if count == 1 {
                name.trim()
            } else {
                path.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Converted")
            };
            let save = || -> Result<u64> {
                if stem.is_empty()
                    || stem.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
                    || stem.ends_with('.')
                {
                    return Err("Enter a valid file name.".into());
                }
                let ext = match &export {
                    Export::Image(o) => o.extension()?,
                    Export::Media(o) => o.extension()?,
                };
                let folder = Path::new(&report.folder);
                let temp = Builder::new()
                    .suffix(&format!(".{ext}"))
                    .tempfile_in(folder)
                    .map_err(error)?
                    .into_temp_path();
                match &export {
                    Export::Image(o) => {
                        let image = picture::load(path, selection.paste.as_deref())?;
                        std::fs::write(&temp, o.encode(image)?).map_err(error)?;
                    }
                    Export::Media(o) => {
                        video::convert(path, &temp, o, progress.clone(), cancel.clone())?
                    }
                }
                let size = temp.metadata().map_err(error)?.len();
                if size == 0 || cancel.load(Ordering::Relaxed) {
                    return Err("No output.".into());
                }
                target(folder, stem, ext, temp)?;
                Ok(size)
            };
            match save() {
                Ok(size) => {
                    report.saved += 1;
                    report.bytes += size;
                }
                Err(e) if !cancel.load(Ordering::Relaxed) => {
                    report.errors.push(format!("{} · {e}", path.display()))
                }
                Err(_) => break,
            }
            let _ = progress.send((i + 1) as f64 * 100.0 / count as f64);
        }
        report.cancelled = cancel.load(Ordering::Relaxed);
        Ok(Some(report))
    })
    .await;
    *state.active.lock().map_err(error)? = None;
    result.map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        for data in ["original", "converted"] {
            let temp = tempfile::NamedTempFile::new_in(dir.path())
                .unwrap()
                .into_temp_path();
            std::fs::write(&temp, data).unwrap();
            target(dir.path(), "sample", "png", temp).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(dir.path().join("sample.png")).unwrap(),
            "original"
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join("sample (1).png")).unwrap(),
            "converted"
        );
    }
}
