use std::{
    fs,
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{
            FOLDERID_LocalAppData, FOLDERID_LocalAppDataLow, FOLDERID_Profile,
            FOLDERID_ProgramData, FOLDERID_RoamingAppData, FOLDERID_Windows, KF_FLAG_DEFAULT,
            SHGetKnownFolderPath,
        },
    },
    core::GUID,
};

use super::sweep::{Filter, Target, safe_directory};

pub(super) struct Category {
    pub id: String,
    pub group: &'static str,
    pub name: String,
    pub note: &'static str,
    pub on: bool,
    pub process: Option<&'static str>,
    pub targets: Vec<Target>,
}

fn known_folder(id: GUID) -> Option<PathBuf> {
    // SAFETY: Copy the shell-owned string before freeing it on this worker.
    unsafe {
        let ptr = SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None).ok()?;
        let path = ptr.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(ptr.0.cast()));
        path
    }
}

fn targets(base: &Option<PathBuf>, paths: &[&str], filter: Filter) -> Vec<Target> {
    let Some(base) = base else { return Vec::new() };
    paths
        .iter()
        .flat_map(|path| {
            if let Some((parent, suffix)) = path.split_once('*') {
                let parent = base.join(parent);
                if !safe_directory(&parent, false) {
                    return Vec::new();
                }
                return fs::read_dir(parent)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .filter_map(|entry| {
                        let profile = entry.path();
                        if !safe_directory(&profile, false) {
                            return None;
                        }
                        Some(profile.join(suffix.trim_start_matches('\\')))
                    })
                    .collect();
            }
            vec![if path.is_empty() {
                base.clone()
            } else {
                base.join(path)
            }]
        })
        .filter(|path| safe_directory(path, filter != Filter::Tree))
        .map(|path| Target { path, filter })
        .collect()
}

fn tree(base: &Option<PathBuf>, paths: &[&str]) -> Vec<Target> {
    targets(base, paths, Filter::Tree)
}

pub(super) fn categories() -> Vec<Category> {
    let local = known_folder(FOLDERID_LocalAppData);
    let low = known_folder(FOLDERID_LocalAppDataLow);
    let roaming = known_folder(FOLDERID_RoamingAppData);
    let home = known_folder(FOLDERID_Profile);
    let windows = known_folder(FOLDERID_Windows);
    let data = known_folder(FOLDERID_ProgramData);
    let mut result = Vec::new();
    let mut add = |id: &str, group, name: &str, note, on, process, mut targets: Vec<Target>| {
        targets.retain(|t| {
            t.filter != Filter::Tree
                || ![&local, &low, &roaming, &home, &windows, &data]
                    .into_iter()
                    .flatten()
                    .any(|base| t.path == *base || t.path == base.join("AppData"))
        });
        if !targets.is_empty() || id == "bin" {
            result.push(Category {
                id: id.into(),
                group,
                name: name.into(),
                note,
                on,
                process,
                targets,
            });
        }
    };
    add(
        "temp",
        "Windows",
        "Temporary files",
        "Local temporary files older than 24 hours.",
        true,
        None,
        tree(&local, &["Temp"]),
    );
    add(
        "bin",
        "Windows",
        "Recycle Bin",
        "Permanently empty the Recycle Bin on every drive.",
        false,
        None,
        vec![],
    );
    add(
        "thumbs",
        "Windows",
        "Thumbnail and icon cache",
        "Explorer rebuilds these previews as you browse.",
        true,
        None,
        targets(&local, &[r"Microsoft\Windows\Explorer"], Filter::Thumbnails),
    );
    add(
        "dumps",
        "Windows",
        "Crash dumps and error reports",
        "Diagnostic files left by applications after a crash.",
        true,
        None,
        tree(
            &local,
            &[
                "CrashDumps",
                r"Microsoft\Windows\WER\ReportArchive",
                r"Microsoft\Windows\WER\ReportQueue",
            ],
        ),
    );
    let mut shaders = tree(
        &local,
        &[
            "D3DSCache",
            r"NVIDIA\DXCache",
            r"NVIDIA\GLCache",
            r"AMD\DxCache",
            r"AMD\DxcCache",
        ],
    );
    shaders.extend(tree(&low, &[r"NVIDIA\PerDriverVersion\DXCache"]));
    add(
        "shaders",
        "Windows",
        "Shader caches",
        "DirectX, NVIDIA and AMD shaders. Games compile them again on launch.",
        true,
        None,
        shaders,
    );

    for (id, name, exe, folder) in [
        ("chrome", "Chrome", "chrome.exe", r"Google\Chrome\User Data"),
        ("edge", "Edge", "msedge.exe", r"Microsoft\Edge\User Data"),
        (
            "brave",
            "Brave",
            "brave.exe",
            r"BraveSoftware\Brave-Browser\User Data",
        ),
        ("vivaldi", "Vivaldi", "vivaldi.exe", r"Vivaldi\User Data"),
        (
            "opera",
            "Opera",
            "opera.exe",
            r"Opera Software\Opera Stable",
        ),
    ] {
        let base = local.as_ref().map(|p| p.join(folder));
        let cache = tree(
            &base,
            &[
                r"*\Cache",
                r"*\Code Cache",
                r"*\GPUCache",
                "Cache",
                "ShaderCache",
                "GrShaderCache",
                "GraphiteDawnCache",
            ],
        );
        add(
            &format!("{id}-cache"),
            "Browsers",
            &format!("{name} cache"),
            "Cached pages and scripts download again when needed.",
            true,
            Some(exe),
            cache,
        );
        let history = if id == "opera" {
            roaming.as_ref().map(|p| p.join(folder))
        } else {
            base
        };
        let profiles = targets(&history, &["*", ""], Filter::History)
            .into_iter()
            .filter(|t| {
                fs::read_dir(&t.path).is_ok_and(|mut files| {
                    files.any(|f| {
                        f.is_ok_and(|entry| Filter::History.matches(Path::new(&entry.file_name())))
                    })
                })
            })
            .collect();
        add(
            &format!("{id}-history"),
            "Browsers",
            &format!("{name} history"),
            "Permanently delete visited pages. Bookmarks and saved passwords stay.",
            false,
            Some(exe),
            profiles,
        );
    }
    add(
        "firefox-cache",
        "Browsers",
        "Firefox cache",
        "Cached pages and scripts download again when needed.",
        true,
        Some("firefox.exe"),
        tree(
            &local,
            &[
                r"Mozilla\Firefox\Profiles\*\cache2",
                r"Mozilla\Firefox\Profiles\*\startupCache",
            ],
        ),
    );

    let packages = "Downloaded packages. Installs will need to download them again.";
    add(
        "npm",
        "Developer",
        "npm cache",
        packages,
        false,
        None,
        tree(&local, &[r"npm-cache\_cacache"]),
    );
    add(
        "bun",
        "Developer",
        "Bun cache",
        packages,
        false,
        None,
        tree(&home, &[r".bun\install\cache"]),
    );
    let mut nuget = tree(&home, &[r".nuget\packages"]);
    nuget.extend(tree(&local, &[r"NuGet\v3-cache", r"NuGet\plugins-cache"]));
    add(
        "nuget",
        "Developer",
        "NuGet packages",
        "The next build restores the packages it needs.",
        false,
        None,
        nuget,
    );
    add(
        "pip",
        "Developer",
        "pip cache",
        "Downloaded Python packages and wheels.",
        false,
        None,
        tree(&local, &[r"pip\Cache"]),
    );

    add(
        "wintemp",
        "System",
        "Windows Temp",
        "System temporary files older than 24 hours.",
        true,
        None,
        tree(&windows, &["Temp"]),
    );
    add(
        "wu",
        "System",
        "Windows Update downloads",
        "Windows downloads these installers again if needed.",
        true,
        None,
        tree(&windows, &[r"SoftwareDistribution\Download"]),
    );
    add(
        "do",
        "System",
        "Delivery Optimization cache",
        "Windows Update files cached for other PCs.",
        true,
        None,
        tree(
            &windows,
            &[
                r"ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache",
            ],
        ),
    );
    let mut dumps = tree(
        &data,
        &[
            r"Microsoft\Windows\WER\ReportArchive",
            r"Microsoft\Windows\WER\ReportQueue",
        ],
    );
    dumps.extend(tree(&windows, &["Minidump"]));
    dumps.extend(targets(&windows, &[""], Filter::MemoryDump));
    add(
        "sysdumps",
        "System",
        "System error reports and memory dumps",
        "Diagnostic files left by Windows crashes.",
        true,
        None,
        dumps,
    );
    result
}
