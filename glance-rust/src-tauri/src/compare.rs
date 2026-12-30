pub(crate) mod duplicates;
use crate::disk_scan::shell;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{Manager, State, ipc::Response};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    },
    WebMessageReceivedEventHandler, take_pwstr,
};
use windows_core::{Interface, PWSTR, w};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
};

type Result<T> = std::result::Result<T, String>;
const SKIP: u32 = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_REPARSE_POINT;
const STALE: &str = "The selection changed. Compare again.";

#[derive(Default)]
pub(crate) struct Folders(Mutex<Selection>);

#[derive(Default)]
struct Selection {
    roots: [Option<PathBuf>; 2],
    dropped: Vec<String>,
    duplicates: duplicates::Search,
    cancelled: Arc<AtomicBool>,
}

impl Folders {
    pub(crate) fn take_drop(&self) -> Result<Vec<String>> {
        Ok(std::mem::take(&mut self.0.lock().map_err(|_| STALE)?.dropped))
    }
}

pub(crate) fn listen_for_drops(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    window.with_webview(move |webview| {
        // SAFETY: WebView2 owns the handler and invokes it on the controller thread.
        unsafe {
            let Ok(view) = webview.controller().CoreWebView2() else {
                return;
            };
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |view, args| {
                let (Some(view), Some(args)) = (view, args) else {
                    return Ok(());
                };
                let Ok(items) = args
                    .cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?
                    .AdditionalObjects()
                else {
                    return Ok(());
                };
                let mut count = 0;
                items.Count(&mut count)?;
                if count == 0 {
                    return Ok(());
                }
                let mut paths = Vec::new();
                for index in 0..count {
                    let file = items.GetValueAtIndex(index)?.cast::<ICoreWebView2File>()?;
                    let mut path = PWSTR::null();
                    file.Path(&mut path)?;
                    paths.push(take_pwstr(path));
                }
                if let Ok(mut state) = app.state::<Folders>().0.lock() {
                    state.dropped = paths;
                }
                view.PostWebMessageAsString(w!("compare-drop-ready"))
            }));
            if let Err(error) = view.add_WebMessageReceived(&handler, &mut 0) {
                eprintln!("Folder drops unavailable: {error}");
            }
        }
    })
}

#[derive(Serialize)]
struct Entry {
    path: String,
    size: u64,
    modified: Option<u64>,
}

#[derive(Serialize, Default)]
struct Pair {
    files: [Option<Entry>; 2],
    kind: &'static str,
}

#[derive(Serialize)]
pub(crate) struct Report {
    same: usize,
    rows: Vec<Pair>,
}

fn check(cancelled: &AtomicBool) -> Result<()> {
    if cancelled.load(Ordering::Relaxed) {
        return Err("Comparison cancelled.".into());
    }
    Ok(())
}

fn collect(
    root: &Path,
    side: usize,
    pairs: &mut BTreeMap<String, Pair>,
    cancelled: &AtomicBool,
) -> Result<()> {
    let mut pending = vec![PathBuf::new()];
    while let Some(dir) = pending.pop() {
        check(cancelled)?;
        let folder = root.join(&dir);
        let entries = fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        for entry in entries {
            check(cancelled)?;
            let entry = entry.map_err(|e| e.to_string())?;
            let metadata = entry.metadata().map_err(|e| e.to_string())?;
            if metadata.file_attributes() & SKIP != 0 {
                continue;
            }
            let relative = dir.join(entry.file_name());
            if metadata.is_dir() {
                pending.push(relative);
            } else if metadata.is_file() {
                let path = relative
                    .into_os_string()
                    .into_string()
                    .map_err(|_| "Unsupported file name.")?;
                let slot = &mut pairs.entry(path.to_lowercase()).or_default().files[side];
                if slot.is_some() {
                    return Err(format!("Ambiguous file name: {path}"));
                }
                *slot = Some(Entry {
                    path,
                    size: metadata.len(),
                    modified: metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs()),
                });
            }
        }
    }
    Ok(())
}

fn equal(
    roots: &[PathBuf; 2],
    a: &Entry,
    b: &Entry,
    cancelled: &AtomicBool,
    buffer: &mut [u8],
) -> io::Result<bool> {
    if a.size != b.size {
        return Ok(false);
    }
    let mut left = File::open(roots[0].join(&a.path))?;
    let mut right = File::open(roots[1].join(&b.path))?;
    equal_files(&mut left, &mut right, cancelled, buffer)
}

fn equal_files(
    left: &mut File,
    right: &mut File,
    cancelled: &AtomicBool,
    buffer: &mut [u8],
) -> io::Result<bool> {
    let (x, y) = buffer.split_at_mut(buffer.len() / 2);
    while !cancelled.load(Ordering::Relaxed) {
        let n = left.read(x)?;
        if n == 0 {
            return Ok(right.read(y)? == 0);
        }
        right.read_exact(&mut y[..n])?;
        if x[..n] != y[..n] {
            return Ok(false);
        }
    }
    Ok(false)
}

fn compare(roots: [PathBuf; 2], cancelled: &AtomicBool) -> Result<Report> {
    let mut pairs = BTreeMap::new();
    for (side, root) in roots.iter().enumerate() {
        collect(root, side, &mut pairs, cancelled)?;
    }
    let mut report = Report {
        same: 0,
        rows: vec![],
    };
    let mut buffer = vec![0; 128 * 1024];
    for mut pair in pairs.into_values() {
        check(cancelled)?;
        pair.kind = match &pair.files {
            [Some(a), Some(b)] => match equal(&roots, a, b, cancelled, &mut buffer) {
                Ok(true) => {
                    report.same += 1;
                    continue;
                }
                Ok(false) => "Different",
                Err(_) => "Unreadable",
            },
            [Some(_), None] => "Only left",
            _ => "Only right",
        };
        report.rows.push(pair);
    }
    check(cancelled)?;
    Ok(report)
}

#[tauri::command]
pub(crate) async fn compare_pick(
    window: tauri::Window,
    folders: State<'_, Folders>,
    side: usize,
    dropped: bool,
) -> Result<Vec<String>> {
    let (paths, roots) = pick_roots(window, &folders, dropped, false).await?;
    if !roots.is_empty() {
        let start = if roots.len() == 2 { 0 } else { side };
        let mut selection = folders.0.lock().map_err(|_| STALE)?;
        for (index, root) in roots.into_iter().enumerate() {
            *selection.roots.get_mut(start + index).ok_or(STALE)? = Some(root);
        }
        selection.cancelled.store(true, Ordering::Relaxed);
    }
    Ok(paths)
}

async fn pick_roots(
    window: tauri::Window,
    folders: &Folders,
    dropped: bool,
    multiple: bool,
) -> Result<(Vec<String>, Vec<PathBuf>)> {
    let pending = if dropped {
        Some(folders.take_drop()?)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let paths = match pending {
            Some(paths) => paths,
            None => shell::pick_paths(window, true, multiple)?,
        };
        if !multiple && paths.len() > 2 {
            return Err(STALE.into());
        }
        let mut roots = Vec::new();
        for path in &paths {
            let root = fs::canonicalize(path).map_err(|e| e.to_string())?;
            if !root.is_dir() {
                return Err("Drop folders here. For files, use the Files tab.".into());
            }
            roots.push(root);
        }
        Ok((paths, roots))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn compare_clear(
    folders: State<'_, Folders>,
    reset: bool,
    closing: Option<bool>,
) -> Result<()> {
    let mut selection = folders.0.lock().map_err(|_| STALE)?;
    selection.cancelled.store(true, Ordering::Relaxed);
    if reset {
        selection.roots = [None, None];
        selection.dropped.clear();
    }
    if closing == Some(true) {
        selection.duplicates.cancel();
        selection.duplicates = duplicates::Search::default();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn compare_folders(folders: State<'_, Folders>) -> Result<Report> {
    let (roots, cancelled) = {
        let mut selection = folders.0.lock().map_err(|_| STALE)?;
        let [Some(a), Some(b)] = selection.roots.clone() else {
            return Err(STALE.into());
        };
        selection.cancelled.store(true, Ordering::Relaxed);
        selection.cancelled = Arc::default();
        ([a, b], selection.cancelled.clone())
    };
    tauri::async_runtime::spawn_blocking(move || compare(roots, &cancelled))
        .await
        .map_err(|e| e.to_string())?
}

fn target(folders: &Folders, side: usize, relative: &str) -> Result<PathBuf> {
    let root = folders
        .0
        .lock()
        .map_err(|_| STALE)?
        .roots
        .get(side)
        .cloned()
        .flatten()
        .ok_or(STALE)?;
    if relative.is_empty()
        || relative.contains(':')
        || !Path::new(relative)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return Err(STALE.into());
    }
    let path = root.join(relative);
    let canonical = fs::canonicalize(&path).map_err(|e| e.to_string())?;
    if canonical != path || !canonical.starts_with(&root) || !canonical.is_file() {
        return Err(STALE.into());
    }
    Ok(canonical)
}

#[tauri::command]
pub(crate) async fn compare_reveal(
    folders: State<'_, Folders>,
    side: usize,
    relative: String,
) -> Result<()> {
    let path = target(&folders, side, &relative)?;
    tauri::async_runtime::spawn_blocking(move || shell::reveal(path.to_str().ok_or(STALE)?))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn compare_read(
    folders: State<'_, Folders>,
    side: usize,
    relative: String,
) -> Result<Response> {
    let path = target(&folders, side, &relative)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut bytes = vec![];
        const LIMIT: u64 = 2 * 1024 * 1024;
        File::open(path)
            .and_then(|file| file.take(LIMIT + 1).read_to_end(&mut bytes))
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > LIMIT {
            return Err("Preview limited to 2 MiB per file.".into());
        }
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_relative_paths_and_content() {
        let dir = tempfile::tempdir().unwrap();
        let roots = ["a", "b"].map(|s| dir.path().join(s));
        for root in &roots {
            fs::create_dir_all(root.join("sub")).unwrap();
            fs::write(root.join("sub/same"), "same").unwrap();
        }
        fs::write(roots[0].join("sub/edit"), "one").unwrap();
        fs::write(roots[1].join("sub/EDIT"), "two").unwrap();
        fs::write(roots[0].join("a"), "").unwrap();
        fs::write(roots[1].join("b"), "").unwrap();
        assert!(compare(roots.clone(), &AtomicBool::new(true)).is_err());
        let report = compare(roots.clone(), &AtomicBool::new(false)).unwrap();
        assert_eq!(report.same, 1);
        assert_eq!(
            report.rows.iter().map(|row| row.kind).collect::<Vec<_>>(),
            ["Only left", "Only right", "Different"]
        );
        let state = Folders::default();
        state.0.lock().unwrap().roots[0] = Some(roots[0].canonicalize().unwrap());
        assert!(target(&state, 0, "a").is_ok());
        assert!(target(&state, 0, r"..\b\b").is_err());
    }
}
