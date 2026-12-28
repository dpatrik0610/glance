use std::{
    fs::{self, File, Metadata, OpenOptions},
    hash::{BuildHasher, RandomState},
    io,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    time::SystemTime,
};
use windows_sys::Win32::Storage::FileSystem::{
    DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FileDispositionInfo,
    SetFileInformationByHandle,
};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Filter {
    Tree,
    Thumbnails,
    History,
    MemoryDump,
}

impl Filter {
    pub fn matches(self, path: &Path) -> bool {
        if self == Self::Tree {
            return true;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        let name = name.to_ascii_lowercase();
        match self {
            Self::Thumbnails => {
                (name.starts_with("thumbcache_") || name.starts_with("iconcache_"))
                    && name.ends_with(".db")
            }
            Self::History => matches!(
                name.as_str(),
                "history" | "history-journal" | "history-shm" | "history-wal" | "visited links"
            ),
            Self::MemoryDump => name == "memory.dmp",
            Self::Tree => true,
        }
    }
}

pub(super) struct Target {
    pub path: PathBuf,
    pub filter: Filter,
}

#[derive(Default)]
pub(super) struct Stats {
    pub bytes: u64,
    pub skipped: u64,
    pub unreadable: bool,
}

fn regular(meta: &Metadata) -> bool {
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
}

pub(super) fn safe_directory(path: &Path, filtered: bool) -> bool {
    let mut parts = path.components();
    if !matches!(parts.next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
        || parts.next() != Some(Component::RootDir)
    {
        return false;
    }
    let mut checked: PathBuf = path.components().take(2).collect();
    let mut depth = 0;
    for part in parts {
        let Component::Normal(name) = part else {
            return false;
        };
        if name.to_string_lossy().contains(['*', '?', ':']) {
            return false;
        }
        checked.push(name);
        if !fs::symlink_metadata(&checked).is_ok_and(|m| m.is_dir() && regular(&m)) {
            return false;
        }
        depth += 1;
    }
    depth >= if filtered { 1 } else { 2 }
}

// Hold directory handles without write/delete sharing to prevent ancestor swaps during deletion.
fn pin(path: &Path, remove_empty: bool) -> io::Result<File> {
    let dir = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES | if remove_empty { DELETE } else { 0 })
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = dir.metadata()?;
    if !meta.is_dir() || !regular(&meta) {
        return Err(io::Error::other("Unsafe cleanup folder"));
    }
    Ok(dir)
}

pub(super) fn pin_root(root: &Target) -> io::Result<Vec<File>> {
    if !safe_directory(&root.path, root.filter != Filter::Tree) {
        return Err(io::Error::other("Cleanup folder unavailable or redirected"));
    }
    let mut parents: Vec<_> = root
        .path
        .ancestors()
        .filter(|p| p.parent().is_some())
        .collect();
    parents.reverse();
    parents.into_iter().map(|p| pin(p, false)).collect()
}

fn mark_deleted(file: &File) -> io::Result<()> {
    let info = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: File owns the checked handle until after Windows reads the disposition.
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&raw const info).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

enum Action<'a> {
    Preview(&'a mut Vec<u64>),
    Delete(&'a [u64]),
}

struct Sweep<'a> {
    hash: &'a RandomState,
    cutoff: SystemTime,
    action: Action<'a>,
    stats: Stats,
}

impl Sweep<'_> {
    fn run(mut self, targets: &[Target]) -> Stats {
        for target in targets {
            let _pins = if matches!(self.action, Action::Delete(_)) {
                match pin_root(target) {
                    Ok(handles) => handles,
                    Err(_) => {
                        self.stats.skipped += 1;
                        continue;
                    }
                }
            } else {
                Vec::new()
            };
            self.visit(&target.path, target.filter, 0);
        }
        self.stats
    }

    fn visit(&mut self, dir: &Path, filter: Filter, depth: u32) {
        if depth > 64 {
            self.stats.skipped += 1;
            return;
        }
        let deleting = matches!(self.action, Action::Delete(_));
        let guard = if deleting && depth > 0 {
            let Ok(handle) = pin(dir, true).or_else(|_| pin(dir, false)) else {
                self.stats.skipped += 1;
                return;
            };
            Some(handle)
        } else {
            None
        };
        let Ok(entries) = fs::read_dir(dir) else {
            self.stats.unreadable = true;
            self.stats.skipped += 1;
            return;
        };
        let before = self.stats.bytes;
        for entry in entries {
            let Ok((path, meta)) = entry.and_then(|e| Ok((e.path(), e.metadata()?))) else {
                self.stats.skipped += 1;
                continue;
            };
            if !regular(&meta) {
                continue;
            }
            if meta.is_dir() {
                if filter == Filter::Tree {
                    self.visit(&path, filter, depth + 1);
                }
                continue;
            }
            if !meta.is_file()
                || !filter.matches(&path)
                || !meta
                    .modified()
                    .is_ok_and(|modified| modified <= self.cutoff)
            {
                continue;
            }
            let key = marker(self.hash, &path, &meta);
            match self.action {
                Action::Preview(ref mut keys) => keys.push(key),
                Action::Delete(keys) => {
                    if keys.binary_search(&key).is_err()
                        || delete_file(self.hash, &path, key).is_err()
                    {
                        self.stats.skipped += 1;
                        continue;
                    }
                }
            }
            self.stats.bytes = self.stats.bytes.saturating_add(meta.len());
        }
        if let Some(dir) = guard
            && self.stats.bytes > before
        {
            // Windows refuses the disposition when any skipped or new children remain.
            let _ = mark_deleted(&dir);
        }
    }
}

fn marker(hash: &RandomState, path: &Path, meta: &Metadata) -> u64 {
    hash.hash_one((
        path,
        meta.len(),
        meta.creation_time(),
        meta.last_write_time(),
    ))
}

fn delete_file(hash: &RandomState, path: &Path, expected: u64) -> io::Result<()> {
    let file = OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || !regular(&meta) || marker(hash, path, &meta) != expected {
        return Err(io::Error::other("File changed after preview"));
    }
    mark_deleted(&file)
}

pub(super) fn measure(
    targets: &[Target],
    hash: &RandomState,
    cutoff: SystemTime,
) -> (Stats, Vec<u64>) {
    let mut keys = Vec::new();
    let stats = Sweep {
        hash,
        cutoff,
        action: Action::Preview(&mut keys),
        stats: Stats::default(),
    }
    .run(targets);
    keys.sort_unstable();
    keys.shrink_to_fit();
    (stats, keys)
}

pub(super) fn clean(
    targets: &[Target],
    hash: &RandomState,
    cutoff: SystemTime,
    keys: &[u64],
) -> Stats {
    Sweep {
        hash,
        cutoff,
        action: Action::Delete(keys),
        stats: Stats::default(),
    }
    .run(targets)
}
