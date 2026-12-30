pub(crate) mod shell;
mod tree;
mod windirstat;

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{State, ipc::Channel};

use tree::{Folder, Tree};

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Default, Serialize)]
enum Source {
    #[default]
    Glance,
    WinDirStat,
}

#[derive(Clone, Default)]
pub(crate) struct Scans {
    tree: Arc<Mutex<Tree>>,
    cancellations: Arc<AtomicU64>,
}

impl Scans {
    async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut Tree) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let tree = Arc::clone(&self.tree);
        tauri::async_runtime::spawn_blocking(move || {
            let mut tree = tree.try_lock().map_err(|_| "Disk scan is busy.")?;
            work(&mut tree)
        })
        .await
        .map_err(|_| "Disk scan worker stopped.".to_owned())?
    }
}

#[derive(Clone, Copy, Default, Serialize)]
pub(crate) struct Progress {
    files: u64,
    bytes: u64,
    source: Source,
}

#[tauri::command]
pub(crate) async fn disk_scan_start(
    scans: State<'_, Scans>,
    path: String,
    on_progress: Channel<Progress>,
    fast: Option<bool>,
) -> Result<Folder> {
    let cancellations = Arc::clone(&scans.cancellations);
    let initial = cancellations.load(Ordering::Relaxed);
    scans
        .run(move |tree| {
            let mut last: Option<Instant> = None;
            let check = |progress| {
                if cancellations.load(Ordering::Relaxed) != initial {
                    return Err("Scan cancelled.".into());
                }
                if last.is_none_or(|sent| sent.elapsed() >= Duration::from_millis(120)) {
                    on_progress.send(progress).map_err(|_| "Scan cancelled.")?;
                    last = Some(Instant::now());
                }
                Ok(())
            };
            let fast = fast.unwrap_or(false);
            if fast {
                let exe = windirstat::system_installation()
                    .ok_or("Fast scan requires WinDirStat installed in Program Files.")?;
                tree.scan_with_windirstat(&path, &exe, true, check)
            } else if let Some(exe) = windirstat::installed() {
                tree.scan_with_windirstat(&path, &exe, false, check)
            } else {
                tree.scan(&path, check)
            }
        })
        .await
}

#[tauri::command]
pub(crate) async fn disk_scan_fast_available() -> bool {
    tauri::async_runtime::spawn_blocking(|| windirstat::system_installation().is_some())
        .await
        .unwrap_or(false)
}

#[tauri::command]
pub(crate) fn disk_scan_cancel(scans: State<'_, Scans>) {
    scans.cancellations.fetch_add(1, Ordering::Relaxed);
}

#[tauri::command]
pub(crate) async fn disk_scan_clear(scans: State<'_, Scans>) -> Result<()> {
    scans
        .run(|tree| {
            tree.clear();
            Ok(())
        })
        .await
}

#[tauri::command]
pub(crate) async fn disk_scan_folder(
    scans: State<'_, Scans>,
    id: usize,
    offset: usize,
) -> Result<Folder> {
    scans.run(move |tree| tree.page(id, offset)).await
}

#[tauri::command]
pub(crate) async fn disk_scan_pick(window: tauri::Window) -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || shell::pick(window))
        .await
        .map_err(|_| "Folder picker stopped.".to_owned())?
}

#[tauri::command]
pub(crate) async fn disk_scan_reveal(
    scans: State<'_, Scans>,
    id: usize,
    index: usize,
) -> Result<()> {
    scans
        .run(move |tree| {
            let path = tree.target(id, index, None)?;
            shell::reveal(&path)
        })
        .await
}

#[tauri::command]
pub(crate) async fn disk_scan_recycle(
    scans: State<'_, Scans>,
    window: tauri::Window,
    id: usize,
    index: usize,
    confirmed_path: String,
) -> Result<Folder> {
    scans
        .run(move |tree| {
            let path = tree.target(id, index, Some(&confirmed_path))?;
            shell::recycle(window, &path)?;
            tree.remove(id, index);
            tree.page(id, 0)
        })
        .await
}
