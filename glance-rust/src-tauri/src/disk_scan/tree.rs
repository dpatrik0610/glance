use std::{
    cmp::Reverse,
    fs::{self, Metadata},
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf, Prefix},
};

use serde::Serialize;
use windows_sys::Win32::{
    Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, GetDriveTypeW},
    System::WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE},
};

use super::{Progress, Result, Source, windirstat};

const SMALL_FILE: u64 = 1 << 20;
const PAGE_SIZE: usize = 200;
const KINDS: [&str; 9] = [
    "Small files",
    "Video",
    "Images",
    "Audio",
    "Archives and disk images",
    "Apps and libraries",
    "Documents",
    "Databases and logs",
    "Other",
];
const STALE: &str = "The item changed or is no longer available. Scan again.";

fn category(name: &str) -> usize {
    let extension = Path::new(name)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    match extension.as_str() {
        "mp4" | "mkv" | "avi" | "mov" | "wmv" | "webm" | "m4v" | "flv" | "mpg" | "mpeg" | "ts"
        | "m2ts" => 1,
        "jpg" | "jpeg" | "png" | "gif" | "bmp" | "webp" | "heic" | "tif" | "tiff" | "psd"
        | "raw" | "cr2" | "nef" | "dng" | "svg" | "ico" => 2,
        "mp3" | "flac" | "wav" | "ogg" | "m4a" | "aac" | "wma" | "opus" => 3,
        "zip" | "rar" | "7z" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "zst" | "iso" | "img"
        | "vhd" | "vhdx" | "vmdk" | "wim" | "esd" | "cab" => 4,
        "exe" | "dll" | "msi" | "msix" | "appx" | "sys" | "so" | "lib" | "pak" | "bin" | "node"
        | "pdb" | "jar" | "ocx" => 5,
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "epub"
        | "csv" | "json" | "xml" | "odt" | "ods" => 6,
        "db" | "sqlite" | "mdf" | "ldf" | "log" | "etl" | "evtx" | "edb" => 7,
        _ => 8,
    }
}

#[derive(Clone, Copy, Default)]
struct Totals {
    files: u64,
    bytes: u64,
    skipped: u64,
    kinds: [u64; KINDS.len()],
}

impl Totals {
    fn add(&mut self, other: Self) {
        self.files += other.files;
        self.bytes += other.bytes;
        self.skipped += other.skipped;
        for (sum, bytes) in self.kinds.iter_mut().zip(other.kinds) {
            *sum += bytes;
        }
    }

    fn subtract(&mut self, other: Self) {
        self.files -= other.files;
        self.bytes -= other.bytes;
        self.skipped -= other.skipped;
        for (sum, bytes) in self.kinds.iter_mut().zip(other.kinds) {
            *sum -= bytes;
        }
    }
}

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Folder,
    File,
    Small,
}

#[derive(Clone, Serialize)]
struct Entry {
    id: Option<usize>,
    name: String,
    bytes: u64,
    kind: Kind,
    #[serde(skip)]
    stamp: Option<Stamp>,
}

#[derive(Clone, Copy, PartialEq)]
struct Stamp {
    created: u64,
    modified: u64,
    len: u64,
}

impl Stamp {
    fn from_metadata(meta: &Metadata) -> Self {
        Self {
            created: meta.creation_time(),
            modified: meta.last_write_time(),
            len: meta.len(),
        }
    }
}

#[derive(Serialize)]
struct Breakdown {
    kind: &'static str,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Folder {
    id: usize,
    path: String,
    parent_id: Option<usize>,
    bytes: u64,
    files: u64,
    skipped: u64,
    kinds: Vec<Breakdown>,
    total: usize,
    offset: usize,
    entries: Vec<Entry>,
    source: Source,
    previews: Vec<FolderPreview>,
}

#[derive(Serialize)]
struct FolderPreview {
    index: usize,
    sizes: Vec<u64>,
}

#[derive(Default)]
struct Directory {
    path: PathBuf,
    parent: Option<usize>,
    entries: Vec<Entry>,
    totals: Totals,
}

#[derive(Default)]
pub(super) struct Tree {
    base: usize,
    dirs: Vec<Directory>,
    source: Source,
}

fn reparse(meta: &Metadata) -> bool {
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

fn validate(path: &Path, recycle: bool) -> Result<Metadata> {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return Err("Choose a local drive or an absolute folder path.".into());
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return Err("Only local drives are supported.".into());
    };
    if !path.is_absolute()
        || path.components().any(|part| match part {
            Component::ParentDir => true,
            Component::Normal(name) => name
                .to_str()
                .is_none_or(|s| s.ends_with(['.', ' ']) || s.contains([':', '\0'])),
            _ => false,
        })
    {
        return Err("Invalid local path.".into());
    }
    if recycle
        && path
            .iter()
            .any(|name| name.eq_ignore_ascii_case("$Recycle.Bin"))
    {
        return Err("Items in the Recycle Bin cannot be recycled again.".into());
    }
    let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
    // SAFETY: root is a NUL-terminated drive root.
    match unsafe { GetDriveTypeW(root.as_ptr()) } {
        DRIVE_FIXED => (),
        DRIVE_REMOVABLE if !recycle => (),
        _ => return Err("This drive does not support this operation.".into()),
    }
    let mut ancestors: Vec<_> = path.ancestors().collect();
    ancestors.reverse();
    let mut metadata = None;
    for part in ancestors {
        let meta = fs::symlink_metadata(part).map_err(|error| error.to_string())?;
        if reparse(&meta) {
            return Err("Links and reparse points are excluded from scans.".into());
        }
        metadata = Some(meta);
    }
    metadata.ok_or_else(|| "Invalid path.".into())
}

impl Tree {
    pub(super) fn clear(&mut self) {
        self.base += self.dirs.len();
        self.dirs = Vec::new();
    }

    pub(super) fn scan(
        &mut self,
        path: &str,
        check: impl FnMut(Progress) -> Result<()>,
    ) -> Result<Folder> {
        self.begin(path, Source::Glance)?;
        let mut check = check;
        let outcome = self
            .walk(&mut check)
            .and_then(|progress| self.finish(progress, &mut check));
        self.complete(outcome)
    }

    pub(super) fn scan_with_windirstat(
        &mut self,
        path: &str,
        exe: &Path,
        fast: bool,
        mut check: impl FnMut(Progress) -> Result<()>,
    ) -> Result<Folder> {
        self.begin(path, Source::WinDirStat)?;
        let outcome = (|| {
            let report = windirstat::scan(exe, &self.dirs[0].path, fast, &mut check)?;
            let progress = self.import_report(
                std::io::BufReader::new(&report.file),
                report.partial,
                &mut check,
            )?;
            self.finish(progress, &mut check)
        })();
        self.complete(outcome)
    }

    fn begin(&mut self, path: &str, source: Source) -> Result<()> {
        let path = PathBuf::from(path.replace('/', "\\"));
        if !validate(&path, false)?.is_dir() {
            return Err("Choose a folder to scan.".into());
        }
        self.clear();
        self.source = source;
        self.dirs.push(Directory {
            path,
            ..Directory::default()
        });
        Ok(())
    }

    fn complete(&mut self, outcome: Result<()>) -> Result<Folder> {
        if let Err(error) = outcome {
            self.clear();
            return Err(error);
        }
        self.page(self.base, 0)
    }

    fn walk(&mut self, mut check: impl FnMut(Progress) -> Result<()>) -> Result<Progress> {
        let mut progress = Progress::default();
        let mut i = 0;
        // A flat queue avoids recursive stack growth and keeps only one directory handle open.
        while i < self.dirs.len() {
            check(progress)?;
            let dir = &self.dirs[i];
            let listing = fs::symlink_metadata(&dir.path).and_then(|meta| {
                if reparse(&meta) {
                    return Err(std::io::ErrorKind::InvalidInput.into());
                }
                fs::read_dir(&dir.path)
            });
            let listing = match listing {
                Ok(listing) => listing,
                Err(error) if i == 0 => return Err(error.to_string()),
                Err(_) => {
                    self.dirs[i].totals.skipped += 1;
                    i += 1;
                    continue;
                }
            };
            let mut entries = Vec::new();
            let mut totals = Totals::default();
            for (index, item) in listing.enumerate() {
                if index % 256 == 0 {
                    check(progress)?;
                }
                let Ok((entry, meta)) = item.and_then(|e| e.metadata().map(|m| (e, m))) else {
                    totals.skipped += 1;
                    continue;
                };
                if reparse(&meta) {
                    totals.skipped += 1;
                    continue;
                }
                if !meta.is_dir() {
                    totals.files += 1;
                    totals.bytes += meta.len();
                    progress.files += 1;
                    progress.bytes += meta.len();
                    if meta.len() < SMALL_FILE {
                        totals.kinds[0] += meta.len();
                        continue;
                    }
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                let (kind, id, bytes) = if meta.is_dir() {
                    let id = self.base + self.dirs.len();
                    self.dirs.push(Directory {
                        path: entry.path(),
                        parent: Some(i),
                        ..Directory::default()
                    });
                    (Kind::Folder, Some(id), 0)
                } else {
                    totals.kinds[category(&name)] += meta.len();
                    (Kind::File, None, meta.len())
                };
                entries.push(Entry {
                    id,
                    name,
                    bytes,
                    kind,
                    stamp: Some(Stamp::from_metadata(&meta)),
                });
            }
            self.dirs[i].entries = entries;
            self.dirs[i].totals = totals;
            i += 1;
        }
        Ok(progress)
    }

    fn finish(
        &mut self,
        progress: Progress,
        mut check: impl FnMut(Progress) -> Result<()>,
    ) -> Result<()> {
        // Children always follow their parent, so every directory is summed once.
        for i in (0..self.dirs.len()).rev() {
            if i % 256 == 0 {
                check(progress)?;
            }
            let (before, children) = self.dirs.split_at_mut(i + 1);
            let dir = &mut before[i];
            if dir.totals.kinds[0] > 0 {
                dir.entries.push(Entry {
                    id: None,
                    name: "Files under 1 MB".into(),
                    bytes: dir.totals.kinds[0],
                    kind: Kind::Small,
                    stamp: None,
                });
            }
            for entry in &mut dir.entries {
                if let Some(id) = entry.id {
                    let child = children[id - self.base - i - 1].totals;
                    entry.bytes = child.bytes;
                    dir.totals.add(child);
                }
            }
            dir.entries.sort_unstable_by_key(|e| Reverse(e.bytes));
        }
        Ok(())
    }

    fn directory(&self, id: usize) -> Result<&Directory> {
        let dir = id
            .checked_sub(self.base)
            .and_then(|i| self.dirs.get(i))
            .ok_or(STALE)?;
        let mut current = dir;
        loop {
            if current.path.as_os_str().is_empty() {
                return Err(STALE.into());
            }
            let Some(parent) = current.parent else {
                return Ok(dir);
            };
            current = &self.dirs[parent];
        }
    }

    pub(super) fn page(&self, id: usize, offset: usize) -> Result<Folder> {
        let dir = self.directory(id)?;
        let total = dir.entries.len();
        if offset > total {
            return Err(STALE.into());
        }
        let mut kinds: Vec<_> = KINDS
            .into_iter()
            .zip(dir.totals.kinds)
            .filter(|(_, bytes)| *bytes > 0)
            .map(|(kind, bytes)| Breakdown { kind, bytes })
            .collect();
        kinds.sort_unstable_by_key(|k| Reverse(k.bytes));
        let entries = &dir.entries[offset..total.min(offset + PAGE_SIZE)];
        let previews = entries
            .iter()
            .take(32)
            .enumerate()
            .filter_map(|(index, entry)| {
                let child = self.dirs.get(entry.id?.checked_sub(self.base)?)?;
                let mut sizes: Vec<_> = child
                    .entries
                    .iter()
                    .take(12)
                    .map(|entry| entry.bytes)
                    .filter(|bytes| *bytes > 0)
                    .collect();
                let rest = entry.bytes.saturating_sub(sizes.iter().sum());
                if rest > 0 {
                    sizes.push(rest);
                }
                (sizes.len() > 1).then_some(FolderPreview { index, sizes })
            })
            .collect();
        Ok(Folder {
            id,
            path: dir.path.to_string_lossy().into_owned(),
            parent_id: dir.parent.map(|p| p + self.base),
            bytes: dir.totals.bytes,
            files: dir.totals.files,
            skipped: dir.totals.skipped,
            kinds,
            total,
            offset,
            entries: entries.to_vec(),
            source: self.source,
            previews,
        })
    }

    pub(super) fn target(&self, id: usize, index: usize, confirm: Option<&str>) -> Result<String> {
        let dir = self.directory(id)?;
        let entry = dir.entries.get(index).ok_or(STALE)?;
        let small = entry.kind == Kind::Small;
        if small && confirm.is_some() {
            return Err("Small files cannot be recycled as a group.".into());
        }
        if confirm.is_some()
            && let Some(child) = entry.id
            && self.directory(child)?.totals.skipped > 0
        {
            return Err("Cannot recycle a folder with skipped items.".into());
        }
        let path = if small {
            dir.path.clone()
        } else {
            dir.path.join(&entry.name)
        };
        let name = path.to_str().ok_or(STALE)?;
        if confirm.is_some_and(|p| p != name) || name.contains('\u{fffd}') {
            return Err(STALE.into());
        }
        let meta = validate(&path, confirm.is_some())?;
        if !small
            && (meta.is_dir() != (entry.kind == Kind::Folder)
                || entry.stamp != Some(Stamp::from_metadata(&meta)))
        {
            return Err(STALE.into());
        }
        Ok(name.to_owned())
    }

    pub(super) fn remove(&mut self, id: usize, index: usize) {
        let mut i = id - self.base;
        let removed = self.dirs[i].entries.remove(index);
        let delta = if let Some(child) = removed.id {
            std::mem::take(&mut self.dirs[child - self.base]).totals
        } else {
            let mut delta = Totals {
                files: 1,
                bytes: removed.bytes,
                ..Totals::default()
            };
            delta.kinds[category(&removed.name)] = removed.bytes;
            delta
        };
        loop {
            self.dirs[i].totals.subtract(delta);
            let Some(parent) = self.dirs[i].parent else {
                break;
            };
            let entries = &mut self.dirs[parent].entries;
            if let Some(entry) = entries.iter_mut().find(|e| e.id == Some(self.base + i)) {
                entry.bytes -= delta.bytes;
            }
            entries.sort_unstable_by_key(|e| Reverse(e.bytes));
            i = parent;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, fs::File, process, time::SystemTime};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let time = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = env::temp_dir().join(format!("glance-scan-{}-{time}", process::id()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn file(&self, name: &str, bytes: u64) {
            let path = self.0.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            File::create_new(path).unwrap().set_len(bytes).unwrap();
        }

        fn scan(&self, tree: &mut Tree) -> Folder {
            tree.scan(self.0.to_str().unwrap(), |_| Ok(())).unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            assert_eq!(self.0.parent(), Some(env::temp_dir().as_path()));
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn folders_aggregate_small_files_and_recompute_after_removal() {
        let fixture = Fixture::new();
        fixture.file("a/nested/item.BIN", SMALL_FILE);
        fixture.file("a/text", 8);
        fixture.file("b.zip", SMALL_FILE);
        fixture.file("text", 7);
        fixture.file("empty", 0);
        let mut tree = Tree::default();
        let root = fixture.scan(&mut tree);
        assert_eq!(
            (root.bytes, root.files, root.total),
            (2 * SMALL_FILE + 15, 5, 3)
        );
        assert_eq!(root.kinds.iter().map(|k| k.bytes).sum::<u64>(), root.bytes);
        assert!(
            root.kinds
                .iter()
                .any(|k| k.kind == "Apps and libraries" && k.bytes == SMALL_FILE)
        );
        assert!(root.entries[2].kind == Kind::Small);
        assert!(tree.target(root.id, 2, Some("text")).is_err());
        let a = tree.page(root.entries[0].id.unwrap(), 0).unwrap();
        assert_eq!(a.parent_id, Some(root.id));
        let nested = a.entries[0].id.unwrap();
        tree.remove(nested, 0);
        let reduced = tree.page(root.id, 0).unwrap();
        assert_eq!((reduced.bytes, reduced.files), (SMALL_FILE + 15, 4));
        assert_eq!(reduced.entries[0].name, "b.zip");
        tree.remove(root.id, 1);
        assert!(tree.page(nested, 0).is_err());
        assert_eq!(tree.page(root.id, 0).unwrap().bytes, SMALL_FILE + 7);
    }

    #[test]
    fn pages_are_bounded_and_old_ids_expire() {
        let fixture = Fixture::new();
        for n in 0..PAGE_SIZE + 1 {
            fs::create_dir(fixture.0.join(n.to_string())).unwrap();
        }
        let mut tree = Tree::default();
        let first = fixture.scan(&mut tree);
        assert_eq!(first.entries.len(), PAGE_SIZE);
        assert_eq!(tree.page(first.id, PAGE_SIZE).unwrap().entries.len(), 1);
        assert!(tree.page(first.id, usize::MAX).is_err());
        tree.clear();
        fixture.scan(&mut tree);
        assert!(tree.page(first.id, 0).is_err());
    }

    #[test]
    fn cancel_drops_incomplete_data() {
        let fixture = Fixture::new();
        fixture.file("a/small", 13);
        let mut tree = Tree::default();
        let result = tree.scan(fixture.0.to_str().unwrap(), |progress| {
            if progress.files > 0 {
                Err("Scan cancelled.".into())
            } else {
                Ok(())
            }
        });
        assert!(result.is_err() && tree.dirs.is_empty());
    }

    #[test]
    fn actions_require_matching_live_metadata_and_confirmed_path() {
        let fixture = Fixture::new();
        fixture.file("entry", SMALL_FILE);
        let mut tree = Tree::default();
        let root = fixture.scan(&mut tree);
        let path = fixture.0.join("entry");
        assert_eq!(
            tree.target(root.id, 0, path.to_str()).unwrap(),
            path.to_str().unwrap()
        );
        assert!(tree.target(root.id, 0, Some("other")).is_err());
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(0)
            .unwrap();
        assert!(tree.target(root.id, 0, path.to_str()).is_err());
    }

    #[test]
    fn rejects_nonlocal_and_ambiguous_paths() {
        for name in [
            r"relative",
            r"C:relative",
            r"\\server\share",
            r"\\?\C:\path",
            r"C:\..\temp",
            r"C:\path:stream",
            r"C:\path.",
        ] {
            assert!(validate(Path::new(name), false).is_err(), "{name}");
        }
    }

    #[test]
    fn junctions_are_skipped_even_as_scan_roots() {
        let fixture = Fixture::new();
        fixture.file("source/test", 17);
        let link = fixture.0.join("link");
        let status = std::process::Command::new("cmd.exe")
            .current_dir(&fixture.0)
            .args(["/d", "/c", "mklink", "/J", "link", "source"])
            .output()
            .unwrap();
        assert!(status.status.success());
        let root = fixture.scan(&mut Tree::default());
        assert_eq!((root.files, root.bytes, root.skipped), (1, 17, 1));
        assert!(validate(&link, false).is_err());
        assert!(validate(&link.join("test"), false).is_err());
    }

    #[test]
    fn imports_win_dir_stat_sizes_and_ignores_reparse_subtrees() {
        let fixture = Fixture::new();
        fixture.file("sub/large, file.zip", SMALL_FILE + 50);
        let path = fixture.0.display();
        let csv = format!(
            concat!(
                "\"Name\",\"Files\",\"Folders\",\"Logical Size\",\"Physical Size\",\"Attributes\",\"Last Change\",\"WinDirStat Attributes\",\"Index\"\r\n",
                "\"{0}\",3,2,9000000,8000000,\"\",,0x30000004,0\r\n",
                "\"{0}\\sub\",1,0,1100000,1048576,\"\",,0x20000004,0\r\n",
                "\"{0}\\sub\\large, file.zip\",0,0,1048626,1048576,\"A\",,0x20000008,0\r\n",
                "\"{0}\\small.txt\",0,0,6,8,\"A\",,0x20000008,0\r\n",
                "\"{0}\\junction\",1,0,8000000,8000000,\"\",,0x20400004,0\r\n",
                "\"{0}\\junction\\outside.txt\",0,0,8000000,8000000,\"\",,0x20000008,0"
            ),
            path
        );
        let mut tree = Tree::default();
        tree.begin(fixture.0.to_str().unwrap(), Source::WinDirStat)
            .unwrap();
        let progress = tree
            .import_report(csv.as_bytes(), false, |_| Ok(()))
            .unwrap();
        tree.finish(progress, |_| Ok(())).unwrap();
        let root = tree.page(tree.base, 0).unwrap();
        assert_eq!(
            (root.bytes, root.files, root.skipped),
            (SMALL_FILE + 8, 2, 1)
        );
        let nested = tree.page(root.entries[0].id.unwrap(), 0).unwrap();
        let file = fixture.0.join("sub/large, file.zip");
        let confirmed = file.to_str().unwrap().replace('/', "\\");
        assert!(tree.target(nested.id, 0, Some(&confirmed)).is_ok());
        File::options()
            .write(true)
            .open(file)
            .unwrap()
            .set_len(1)
            .unwrap();
        assert!(tree.target(nested.id, 0, Some(&confirmed)).is_err());
    }

    #[test]
    #[ignore = "requires an installed WinDirStat with /SaveTo"]
    fn scans_a_fixture_with_installed_win_dir_stat() {
        let exe = windirstat::installed().expect("WinDirStat is installed");
        let fixture = Fixture::new();
        fixture.file("nested/é, report.txt", 800);
        let mut tree = Tree::default();
        let folder = tree
            .scan_with_windirstat(fixture.0.to_str().unwrap(), &exe, false, |_| Ok(()))
            .unwrap();
        assert!(matches!(folder.source, Source::WinDirStat));
        assert_eq!((folder.files, folder.skipped), (1, 0));
        let nested = tree.page(folder.entries[0].id.unwrap(), 0).unwrap();
        assert_eq!(nested.files, 1);
    }
}
mod report;
