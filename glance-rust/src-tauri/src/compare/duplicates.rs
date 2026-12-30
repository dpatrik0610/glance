use super::{Folders, Result, SKIP, STALE, check, equal_files, pick_roots, shell};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, Read},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::{Instant, UNIX_EPOCH},
};
use tauri::{State, ipc::Channel};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_SHARE_DELETE, FILE_SHARE_READ, GetFileInformationByHandle,
};

#[derive(Default)]
pub(super) struct Search {
    roots: Vec<PathBuf>,
    stop: Arc<AtomicBool>,
    report: Option<Report>,
}

impl Search {
    pub(super) fn cancel(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
    fn begin(&mut self) -> Arc<AtomicBool> {
        self.cancel();
        self.stop = Arc::default();
        self.report = None;
        self.stop.clone()
    }
}

#[derive(Clone, Serialize)]
struct CopyFile {
    path: PathBuf,
    modified: u64,
    #[serde(skip)]
    stamp: u64,
}

#[derive(Clone, Serialize)]
struct Group {
    size: u64,
    files: Vec<CopyFile>,
}

#[derive(Clone, Serialize, Default)]
pub(crate) struct Report {
    version: u32,
    groups: Vec<Group>,
    skipped: usize,
    recycled: usize,
    error: Option<String>,
}

fn publish(folders: &Folders, stop: &AtomicBool, mut report: Report) -> Result<Report> {
    static VERSION: AtomicU32 = AtomicU32::new(1);
    let mut selection = folders.0.lock().map_err(|_| STALE)?;
    check(stop)?;
    report.version = VERSION.fetch_add(1, Ordering::Relaxed);
    selection.duplicates.report = Some(report.clone());
    Ok(report)
}

#[tauri::command]
pub(crate) async fn duplicate_roots(
    window: tauri::Window,
    folders: State<'_, Folders>,
    dropped: bool,
    remove: Option<usize>,
) -> Result<Vec<PathBuf>> {
    let roots = if remove.is_none() {
        pick_roots(window, &folders, dropped, true).await?.1
    } else {
        vec![]
    };
    let mut selection = folders.0.lock().map_err(|_| STALE)?;
    let search = &mut selection.duplicates;
    let before = search.roots.len();
    if let Some(i) = remove {
        if i >= before {
            return Err(STALE.into());
        }
        search.roots.remove(i);
    }
    for root in roots {
        if !search.roots.contains(&root) {
            search.roots.push(root);
        }
    }
    if before != search.roots.len() {
        search.begin();
    }
    Ok(search.roots.clone())
}

#[tauri::command]
pub(crate) fn duplicate_cancel(folders: State<'_, Folders>) -> Result<()> {
    folders.0.lock().map_err(|_| STALE)?.duplicates.cancel();
    Ok(())
}

impl CopyFile {
    fn shell_path(&self) -> Result<&str> {
        let path = self.path.to_str().ok_or(STALE)?;
        if let Some(local) = path.strip_prefix(r"\\?\")
            && local.as_bytes().get(1) == Some(&b':')
        {
            if fs::canonicalize(local).ok().as_ref() != Some(&self.path) {
                return Err(STALE.into());
            }
            return Ok(local);
        }
        Ok(path)
    }
}

fn open_copy(copy: &CopyFile, size: u64, keep: bool) -> io::Result<File> {
    let share = if keep {
        FILE_SHARE_READ
    } else {
        FILE_SHARE_READ | FILE_SHARE_DELETE
    };
    let file = File::options()
        .read(true)
        .share_mode(share)
        .open(&copy.path)?;
    let meta = file.metadata()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The live file owns the handle and info is writable for the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.nNumberOfLinks != 1
        || !meta.is_file()
        || meta.len() != size
        || meta.last_write_time() != copy.stamp
        || fs::canonicalize(&copy.path)? != copy.path
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

fn hash(copy: &CopyFile, size: u64, buffer: &mut [u8], stop: &AtomicBool) -> io::Result<[u8; 32]> {
    let mut file = open_copy(copy, size, false)?;
    let mut digest = Sha256::new();
    while !stop.load(Ordering::Relaxed) {
        let n = file.read(buffer)?;
        if n == 0 {
            return Ok(digest.finalize().into());
        }
        digest.update(&buffer[..n]);
    }
    Err(io::ErrorKind::Interrupted.into())
}

fn scan(
    mut pending: Vec<PathBuf>,
    stop: &AtomicBool,
    mut progress: impl FnMut(usize, usize),
) -> Result<Report> {
    let mut seen = HashSet::new();
    let mut sizes = HashMap::<u64, Vec<CopyFile>>::new();
    let mut report = Report::default();
    let mut count = 0;
    let mut last = Instant::now();
    while let Some(dir) = pending.pop() {
        check(stop)?;
        if !seen.insert(dir.clone()) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            report.skipped += 1;
            continue;
        };
        for entry in entries {
            check(stop)?;
            let Ok((path, meta)) = entry.and_then(|e| Ok((e.path(), e.metadata()?))) else {
                report.skipped += 1;
                continue;
            };
            if meta.file_attributes() & SKIP != 0 {
                continue;
            }
            if meta.is_dir() {
                pending.push(path);
            } else if meta.is_file() && meta.len() > 0 {
                if path.to_str().is_none() {
                    report.skipped += 1;
                    continue;
                }
                let modified = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |t| t.as_millis() as u64);
                sizes.entry(meta.len()).or_default().push(CopyFile {
                    path,
                    modified,
                    stamp: meta.last_write_time(),
                });
                count += 1;
                if last.elapsed().as_millis() >= 150 {
                    progress(count, 0);
                    last = Instant::now();
                }
            }
        }
    }
    drop(seen);
    sizes.retain(|_, files| files.len() > 1);
    let total = sizes.values().map(Vec::len).sum();
    let mut done = 0;
    let mut buffer = vec![0; 128 * 1024];
    for (size, files) in sizes {
        let mut hashes = HashMap::<_, Vec<_>>::new();
        for file in files {
            check(stop)?;
            if done == 0 || last.elapsed().as_millis() >= 150 {
                progress(done, total);
                last = Instant::now();
            }
            match hash(&file, size, &mut buffer, stop) {
                Ok(key) => hashes.entry(key).or_default().push(file),
                Err(_) => report.skipped += 1,
            }
            done += 1;
        }
        for mut files in hashes.into_values().filter(|v| v.len() > 1) {
            files.sort_unstable_by(|a, b| a.stamp.cmp(&b.stamp).then_with(|| a.path.cmp(&b.path)));
            report.groups.push(Group { size, files });
        }
    }
    check(stop)?;
    sort_groups(&mut report);
    Ok(report)
}

fn sort_groups(report: &mut Report) {
    report
        .groups
        .sort_by_key(|g| std::cmp::Reverse(g.size * (g.files.len() - 1) as u64));
}

#[tauri::command]
pub(crate) async fn duplicate_scan(
    folders: State<'_, Folders>,
    progress: Channel<(usize, usize)>,
) -> Result<Report> {
    let (roots, stop) = {
        let mut state = folders.0.lock().map_err(|_| STALE)?;
        let search = &mut state.duplicates;
        if search.roots.is_empty() {
            return Err(STALE.into());
        }
        (search.roots.clone(), search.begin())
    };
    let flag = stop.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        scan(roots, &flag, |n, total| {
            let _ = progress.send((n, total));
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    publish(&folders, &stop, report)
}

#[tauri::command]
pub(crate) async fn duplicate_reveal(
    folders: State<'_, Folders>,
    version: u32,
    group: usize,
    file: usize,
) -> Result<()> {
    let path = folders
        .0
        .lock()
        .map_err(|_| STALE)?
        .duplicates
        .report
        .as_ref()
        .filter(|r| r.version == version)
        .and_then(|r| r.groups.get(group))
        .and_then(|g| g.files.get(file))
        .ok_or(STALE)?
        .clone();
    tauri::async_runtime::spawn_blocking(move || shell::reveal(path.shell_path()?))
        .await
        .map_err(|e| e.to_string())?
}

fn recycle(
    report: &mut Report,
    group: Option<usize>,
    file: Option<usize>,
    stop: &AtomicBool,
    mut move_file: impl FnMut(&str) -> Result<()>,
) {
    let mut buffer = vec![0; 128 * 1024];
    report.error = None;
    report.recycled = 0;
    'groups: for (i, g) in report.groups.iter_mut().enumerate() {
        if group.is_some_and(|index| index != i) {
            continue;
        }
        let keep = usize::from(file == Some(0));
        for j in (0..g.files.len()).rev() {
            if j == keep || file.is_some_and(|index| index != j) {
                continue;
            }
            if stop.load(Ordering::Relaxed) {
                break 'groups;
            }
            let victim = &g.files[j];
            let (Ok(mut original), Ok(mut copy)) = (
                open_copy(&g.files[keep], g.size, true),
                open_copy(victim, g.size, false),
            ) else {
                report.skipped += 1;
                continue;
            };
            if !equal_files(&mut original, &mut copy, stop, &mut buffer).unwrap_or(false)
                || stop.load(Ordering::Relaxed)
            {
                report.skipped += 1;
                continue;
            }
            if let Err(e) = victim.shell_path().and_then(&mut move_file) {
                report.error = Some(e);
                break 'groups;
            }
            g.files.remove(j);
            report.recycled += 1;
        }
    }
    report.groups.retain(|g| g.files.len() > 1);
    sort_groups(report);
}

#[tauri::command]
pub(crate) async fn duplicate_recycle(
    window: tauri::Window,
    folders: State<'_, Folders>,
    version: u32,
    group: Option<usize>,
    file: Option<usize>,
) -> Result<Report> {
    let (mut report, stop) = {
        let mut selection = folders.0.lock().map_err(|_| STALE)?;
        let search = &mut selection.duplicates;
        let r = search
            .report
            .as_ref()
            .filter(|r| r.version == version)
            .ok_or(STALE)?;
        if let Some(j) = file {
            group
                .and_then(|i| r.groups.get(i))
                .and_then(|g| g.files.get(j))
                .ok_or(STALE)?;
        }
        (search.report.take().ok_or(STALE)?, search.begin())
    };
    let flag = stop.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        recycle(&mut report, group, file, &flag, |path| {
            shell::recycle(window.clone(), path)
        });
        report
    })
    .await
    .map_err(|e| e.to_string())?;
    publish(&folders, &stop, report)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlapping_roots_and_changed_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let sub = root.join("nested");
        fs::create_dir(&sub).unwrap();
        for (name, data) in [
            ("a", "match"),
            ("nested/b", "match"),
            ("c", "other"),
            ("d", ""),
            ("e", ""),
        ] {
            fs::write(root.join(name), data).unwrap();
        }
        let stop = AtomicBool::new(false);
        let mut r = scan(vec![root.clone(), sub], &stop, |_, _| {}).unwrap();
        assert_eq!(r.groups.len(), 1);
        assert_eq!(r.groups[0].files.len(), 2);
        let victim = &r.groups[0].files[1];
        let path = victim.path.clone();
        let time = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, "edits").unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(time)
            .unwrap();
        recycle(&mut r, None, None, &stop, |_| panic!("changed copy"));
        assert_eq!(r.skipped, 1);
        stop.store(true, Ordering::Relaxed);
        assert!(scan(vec![root], &stop, |_, _| {}).is_err());
    }

    #[test]
    fn keep_oldest_and_single_copy_actions() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        for name in ["a", "b", "c"] {
            fs::write(root.join(name), "ok").unwrap();
        }
        let stop = AtomicBool::new(false);
        let mut r = scan(vec![root], &stop, |_, _| {}).unwrap();
        let first = r.groups[0].files[0].path.clone();
        recycle(&mut r, Some(0), Some(0), &stop, |path| {
            assert_eq!(fs::canonicalize(path).unwrap(), first);
            Ok(())
        });
        assert_eq!(r.groups[0].files.len(), 2);
        let keep = r.groups[0].files[0].path.clone();
        recycle(&mut r, None, None, &stop, |path| {
            assert_ne!(fs::canonicalize(path).unwrap(), keep);
            Ok(())
        });
        assert!(r.groups.is_empty());
        assert_eq!(r.recycled, 1);
    }
}
