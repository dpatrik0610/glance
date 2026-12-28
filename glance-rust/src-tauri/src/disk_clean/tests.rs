use super::*;
use std::{
    fs,
    path::{Path, PathBuf},
};
use sweep::{Filter, Target};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let nonce = RandomState::new().hash_one(SystemTime::now());
        let path = std::env::temp_dir().join(format!("glance-clean-test-{nonce:016x}"));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn target(&self, filter: Filter) -> [Target; 1] {
        [Target {
            path: self.0.clone(),
            filter,
        }]
    }

    fn file(&self, name: &str, data: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, data).unwrap();
        path
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn rejects_broad_or_ambiguous_targets() {
    for name in [
        r"C:\",
        r"Temp",
        r"C:\Windows\..\Windows\Temp",
        r"\\server\share\Temp",
        r"C:\Windows\*",
    ] {
        assert!(!sweep::safe_directory(Path::new(name), false));
    }
    assert!(!sweep::safe_directory(Path::new(r"C:\Windows"), false));
    assert!(!sweep::safe_directory(Path::new(r"C:\"), true));
}

#[test]
#[ignore = "read-only check on Windows installations with the legacy profile junction"]
fn rejects_windows_profile_junction() {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
    let path = PathBuf::from(format!(
        r"{}\Documents and Settings",
        std::env::var("SystemDrive").unwrap()
    ));
    assert_ne!(
        fs::symlink_metadata(&path).unwrap().file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT,
        0
    );
    assert!(!sweep::safe_directory(&path, true));
    assert!(!sweep::safe_directory(&path.join("Public"), false));
}

#[test]
fn cleanup_uses_the_preview_and_keeps_recent_changed_and_new_files() {
    let dir = Fixture::new();
    let root = dir.target(Filter::Tree);
    let hash = RandomState::new();
    let cutoff = SystemTime::now() - Duration::from_secs(86400);
    let old = cutoff - Duration::from_secs(120);
    fs::create_dir(dir.0.join("cache")).unwrap();
    let remove = dir.file(r"cache\old", b"remove");
    let changed = dir.file("changed", b"old");
    let recent = dir.file("recent", b"new");
    for path in [&remove, &changed] {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(old)
            .unwrap();
    }
    let (stats, keys) = sweep::measure(&root, &hash, cutoff);
    assert_eq!(stats.bytes, 9);
    assert!(remove.exists());
    fs::write(&changed, b"changed").unwrap();
    let added = dir.file("added", b"new");
    for path in [&changed, &added] {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(old)
            .unwrap();
    }
    let result = sweep::clean(&root, &hash, cutoff, &keys);
    assert_eq!(result.bytes, 6);
    assert!(!remove.exists());
    assert!(dir.0.is_dir() && added.exists() && recent.exists() && changed.exists());
}

#[test]
fn filename_rules_do_not_recurse_or_delete_unrelated_files() {
    let dir = Fixture::new();
    let root = dir.target(Filter::Thumbnails);
    let hash = RandomState::new();
    let remove = dir.file("thumbcache_256.db", b"remove");
    let keep = dir.file("thumbcache_backup.txt", b"keep");
    fs::create_dir(dir.0.join("sub")).unwrap();
    let nested = dir.file(r"sub\iconcache_256.db", b"keep");
    let cutoff = SystemTime::now() + Duration::from_secs(1);
    let (stats, keys) = sweep::measure(&root, &hash, cutoff);
    assert_eq!(stats.bytes, 6);
    let result = sweep::clean(&root, &hash, cutoff, &keys);
    assert_eq!(result.bytes, 6);
    assert!(!remove.exists() && keep.exists() && nested.exists());
    assert!(!Filter::History.matches(Path::new("Login Data")));
    assert!(!Filter::History.matches(Path::new("Bookmarks")));
    assert!(Filter::History.matches(Path::new("History-wal")));
    assert!(Filter::MemoryDump.matches(Path::new("MEMORY.DMP")));
}

#[test]
fn refuses_missing_confirmation_stale_or_invalid_categories() {
    let mut session = Session {
        token: "preview".into(),
        hash: RandomState::new(),
        created: Instant::now(),
        plans: vec![Plan {
            category: Category {
                id: "fixture".into(),
                group: "Windows",
                name: "fixture".into(),
                note: "test",
                on: false,
                process: None,
                targets: vec![],
            },
            cutoff: SystemTime::now(),
            keys: vec![],
            bytes: 1,
            count: 0,
            running: false,
        }],
    };
    let ids = ["fixture".to_owned()];
    assert!(session.selected("preview", &ids, true).is_ok());
    assert!(session.selected("preview", &ids, false).is_err());
    assert!(
        session
            .selected("preview", &[r"C:\Windows".into()], true)
            .is_err()
    );
    assert!(session.selected("wrong", &ids, true).is_err());
    assert!(session.selected("preview", &[], true).is_err());
    session.plans[0].running = true;
    assert!(session.selected("preview", &ids, true).is_err());
    session.plans[0].running = false;
    session.created -= TTL;
    assert!(session.selected("preview", &ids, true).is_err());
}

#[test]
#[ignore = "read-only Windows cleanup preview"]
fn preview_is_unique_and_destructive_categories_require_opt_in() {
    assert!(!running_programs().unwrap().is_empty());
    let view = tauri::async_runtime::block_on(clean_preview()).unwrap();
    let mut ids = HashSet::new();
    for row in view.items {
        assert!(ids.insert(row.id.clone()));
        assert!(!row.locations.is_empty());
        assert_eq!(row.admin, row.group == "System");
        if row.id == "bin" || row.id.ends_with("-history") || row.group == "Developer" {
            assert!(!row.on);
        }
    }
    assert!(ids.contains("bin"));
}
