use super::{main_only, run};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
};

#[derive(Default, Serialize)]
pub(crate) struct Repo {
    name: String,
    path: String,
    branch: String,
    upstream: String,
    ahead: u32,
    behind: u32,
    changes: usize,
    date: u64,
    subject: String,
    error: Option<String>,
}

fn find(root: &Path, dir: &Path, depth: u8, repos: &mut Vec<Repo>, seen: &mut HashSet<PathBuf>) {
    if dir.join(".git").exists() {
        let path = dir.to_string_lossy().into_owned();
        if seen.insert(PathBuf::from(path.to_lowercase())) {
            let name = if dir == root {
                dir.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            } else {
                dir.strip_prefix(root)
                    .unwrap_or(dir)
                    .to_string_lossy()
                    .replace('\\', "/")
            };
            repos.push(Repo {
                name,
                path,
                ..Repo::default()
            });
        }
    } else if depth > 0
        && let Ok(entries) = fs::read_dir(dir)
    {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') || name == "node_modules" {
                continue;
            }
            if entry
                .metadata()
                .is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x400 == 0)
            {
                find(root, &entry.path(), depth - 1, repos, seen);
            }
        }
    }
}

fn git(path: &str, args: &[&str]) -> Result<String, String> {
    run(
        "git.exe",
        &[
            &[
                "-C",
                path,
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.quotePath=false",
            ][..],
            args,
        ]
        .concat(),
    )
}

fn parse_status(repo: &mut Repo, status: &str) {
    for line in status.lines() {
        if let Some(head) = line.strip_prefix("# branch.head ") {
            repo.branch = head.into();
        } else if let Some(upstream) = line.strip_prefix("# branch.upstream ") {
            repo.upstream = upstream.into();
        } else if let Some((a, b)) = line
            .strip_prefix("# branch.ab ")
            .and_then(|s| s.split_once(" -"))
        {
            repo.ahead = a.parse().unwrap_or_default();
            repo.behind = b.parse().unwrap_or_default();
        } else if !line.starts_with('#') {
            repo.changes += 1;
        }
    }
}

fn read(repo: &mut Repo) {
    match git(&repo.path, &["status", "--porcelain=v2", "--branch"]) {
        Err(e) => {
            repo.error = Some(e);
            return;
        }
        Ok(s) => parse_status(repo, &s),
    }
    if let Ok(log) = git(&repo.path, &["log", "-1", "--format=%ct%x00%s"])
        && let Some((date, subject)) = log.trim_end().split_once('\0')
    {
        repo.date = date.parse().unwrap_or_default();
        repo.subject = subject.into();
    }
}

#[tauri::command]
pub(crate) async fn git_repos(
    window: tauri::Window,
    mut roots: Vec<PathBuf>,
) -> Result<Vec<Repo>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(home) = std::env::var_os("USERPROFILE") {
            roots.push(home.into());
        }
        let mut repos = Vec::new();
        let mut seen = HashSet::new();
        for root in roots.into_iter().filter(|r| r.is_absolute()) {
            find(&root, &root, 2, &mut repos, &mut seen);
        }
        let size = repos.len().div_ceil(3).max(1);
        std::thread::scope(|scope| {
            for chunk in repos.chunks_mut(size) {
                scope.spawn(|| chunk.iter_mut().for_each(read));
            }
        });
        repos.sort_by_key(|r| std::cmp::Reverse(r.date));
        repos
    })
    .await
    .map_err(|e| e.to_string())
}

fn web(remote: &str) -> Option<String> {
    let mut url =
        if let Some((host, path)) = remote.strip_prefix("git@").and_then(|s| s.split_once(':')) {
            tauri::Url::parse(&format!("https://{host}/{path}")).ok()?
        } else {
            tauri::Url::parse(remote).ok()?
        };
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    url.set_username("").ok()?;
    url.set_password(None).ok()?;
    url.set_query(None);
    url.set_fragment(None);
    Some(url.as_str().trim_end_matches(".git").into())
}

#[derive(Serialize)]
pub(crate) struct Details {
    web: Option<String>,
    files: Vec<String>,
    commits: Vec<Vec<String>>,
}

#[tauri::command]
pub(crate) async fn git_details(window: tauri::Window, path: String) -> Result<Details, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&path);
        if !dir.is_absolute() || !dir.join(".git").exists() {
            return Err("Repository unavailable.".into());
        }
        let status = git(&path, &["status", "--porcelain=v1", "--branch"])?;
        let files = status
            .lines()
            .skip(1)
            .take(200)
            .map(str::to_owned)
            .collect();
        let web = git(&path, &["remote", "get-url", "origin"])
            .ok()
            .and_then(|s| web(s.trim()));
        let log =
            git(&path, &["log", "-20", "--format=%h%x00%cr%x00%an%x00%s"]).unwrap_or_default();
        let commits = log
            .lines()
            .map(|s| s.splitn(4, '\0').map(str::to_owned).collect())
            .collect();
        Ok(Details {
            web,
            files,
            commits,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires Git for Windows"]
    fn reads_nested_repository_without_duplicate_roots() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("group/project");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.to_str().unwrap();
        git(path, &["init", "-b", "main"]).unwrap();
        git(
            path,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.org",
                "commit",
                "--allow-empty",
                "--no-gpg-sign",
                "-m",
                "First",
            ],
        )
        .unwrap();
        fs::write(dir.join("new.txt"), "test").unwrap();
        let mut repos = Vec::new();
        let mut seen = HashSet::new();
        find(temp.path(), temp.path(), 2, &mut repos, &mut seen);
        find(&dir, &dir, 2, &mut repos, &mut seen);
        assert_eq!(repos.len(), 1);
        let repo = &mut repos[0];
        read(repo);
        assert_eq!(repo.name, "group/project");
        assert_eq!(repo.branch, "main");
        assert_eq!(repo.subject, "First");
        assert_eq!(repo.changes, 1);
    }

    #[test]
    fn counts_changes_and_sync() {
        let mut r = Repo::default();
        parse_status(
            &mut r,
            "# branch.head main\n# branch.upstream origin/main\n# branch.ab +4 -2\n? a\n1 M. b\n",
        );
        assert_eq!(
            (r.branch.as_str(), r.ahead, r.behind, r.changes),
            ("main", 4, 2, 2)
        );
    }
    #[test]
    fn hides_remote_credentials() {
        for raw in [
            "https://user:token@host/org/r.git?key=secret",
            "git@host:org/r.git",
        ] {
            assert_eq!(web(raw).as_deref(), Some("https://host/org/r"));
        }
        assert!(web("file:///C:/repo").is_none());
    }
}
