use std::{
    env,
    fs::File,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::{CommandExt, ExitStatusExt},
    },
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    thread,
    time::Duration,
};

use tempfile::TempDir;
use windows::{
    Win32::{
        Foundation::ERROR_CANCELLED,
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize},
        UI::{
            Shell::{
                FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, KF_FLAG_DEFAULT,
                SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
                SHGetKnownFolderPath, ShellExecuteExW,
            },
            WindowsAndMessaging::SW_HIDE,
        },
    },
    core::{HSTRING, PCWSTR, w},
};
use windows_sys::Win32::{
    Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{
        CREATE_NO_WINDOW, GetExitCodeProcess, INFINITE, TerminateProcess, WaitForSingleObject,
    },
};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY},
};

use super::{Progress, Result, Source};

pub(super) fn installed() -> Option<PathBuf> {
    const APP_PATH: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WinDirStat.exe";
    let registry = [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER]
        .into_iter()
        .flat_map(|hive| [KEY_WOW64_64KEY, KEY_WOW64_32KEY].map(move |view| (hive, view)))
        .filter_map(|(hive, view)| {
            let key = RegKey::predef(hive)
                .open_subkey_with_flags(APP_PATH, KEY_READ | view)
                .ok()?;
            let path: String = key.get_value("").ok()?;
            Some(PathBuf::from(path.trim().trim_matches('"')))
        });
    let program_files = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(env::var_os)
        .map(|dir| PathBuf::from(dir).join(r"WinDirStat\WinDirStat.exe"));
    let path = env::var_os("PATH").unwrap_or_default();
    registry
        .chain(program_files)
        .chain(env::split_paths(&path).map(|dir| dir.join("WinDirStat.exe")))
        .find(|path| {
            path.is_absolute()
                && path
                    .file_name()
                    .is_some_and(|name| name.eq_ignore_ascii_case("WinDirStat.exe"))
                && path.is_file()
        })
}

pub(super) struct Report {
    pub file: File,
    pub partial: bool,
    _directory: TempDir,
}

pub(super) fn system_installation() -> Option<PathBuf> {
    [FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86]
        .into_iter()
        .find_map(|id| {
            // SAFETY: Copy the shell allocation, then release it with CoTaskMemFree.
            let root = unsafe {
                let path = SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None).ok()?;
                let root = path.to_string().ok().map(PathBuf::from);
                CoTaskMemFree(Some(path.0.cast()));
                root?
            };
            let relative = r"WinDirStat\WinDirStat.exe";
            let install = root.join(relative);
            let expected = root.canonicalize().ok()?.join(relative);
            let actual = install.canonicalize().ok()?;
            (actual
                .as_os_str()
                .as_encoded_bytes()
                .eq_ignore_ascii_case(expected.as_os_str().as_encoded_bytes())
                && install.is_file())
            .then_some(install)
        })
}

fn quote_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    let trailing = path.len() - path.trim_end_matches('\\').len();
    format!("\"{path}{}\"", "\\".repeat(trailing))
}

fn elevated(exe: &Path, csv: &Path, root: &Path) -> Result<OwnedHandle> {
    let exe_arg = HSTRING::from(exe.as_os_str());
    let params = HSTRING::from(format!("/SaveTo {} {}", quote_path(csv), quote_path(root)));
    let working = HSTRING::from(
        exe.parent()
            .ok_or("Invalid WinDirStat installation.")?
            .as_os_str(),
    );
    let mut launch = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(exe_arg.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        lpDirectory: PCWSTR(working.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: The strings and launch structure live until ShellExecuteExW returns.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|error| error.to_string())?;
        let result = ShellExecuteExW(&mut launch);
        CoUninitialize();
        result.map_err(|error| {
            if error.code() == ERROR_CANCELLED.to_hresult() {
                "The administrator prompt was declined.".to_owned()
            } else {
                format!("Could not start WinDirStat as administrator. {error}")
            }
        })?;
        if launch.hProcess.is_invalid() {
            return Err("Windows did not return a WinDirStat process handle.".into());
        }
        Ok(OwnedHandle::from_raw_handle(launch.hProcess.0))
    }
}

enum ScanProcess {
    Regular(Child),
    Elevated(OwnedHandle),
}

impl ScanProcess {
    fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
        match self {
            Self::Regular(child) => child.try_wait(),
            // SAFETY: The process handle remains valid for the wait and exit-code query.
            Self::Elevated(handle) => unsafe {
                match WaitForSingleObject(handle.as_raw_handle(), 0) {
                    WAIT_TIMEOUT => Ok(None),
                    WAIT_OBJECT_0 => {
                        let mut code = 0;
                        if GetExitCodeProcess(handle.as_raw_handle(), &mut code) == 0 {
                            return Err(std::io::Error::last_os_error());
                        }
                        Ok(Some(ExitStatus::from_raw(code)))
                    }
                    _ => Err(std::io::Error::last_os_error()),
                }
            },
        }
    }

    fn cancel(self, directory: TempDir) {
        match self {
            Self::Regular(mut child) => {
                let _ = child.kill();
                let _ = child.wait();
            }
            Self::Elevated(handle) => {
                // SAFETY: The handle is owned. Windows may refuse to terminate an elevated child.
                unsafe { TerminateProcess(handle.as_raw_handle(), 1) };
                thread::spawn(move || {
                    // SAFETY: Keep the output directory and handle alive until WinDirStat exits.
                    unsafe { WaitForSingleObject(handle.as_raw_handle(), INFINITE) };
                    drop(directory);
                });
            }
        }
    }
}

pub(super) fn scan(
    exe: &Path,
    root: &Path,
    fast: bool,
    mut check: impl FnMut(Progress) -> Result<()>,
) -> Result<Report> {
    let progress = Progress {
        source: Source::WinDirStat,
        ..Progress::default()
    };
    check(progress)?;
    let directory = tempfile::Builder::new()
        .prefix("glance-windirstat-")
        .tempdir()
        .map_err(|error| format!("Could not create the WinDirStat report folder. {error}"))?;
    let csv = directory.path().join("scan.csv");
    let mut child = if fast {
        ScanProcess::Elevated(elevated(exe, &csv, root)?)
    } else {
        ScanProcess::Regular(
            Command::new(exe)
                .arg("/SaveTo")
                .arg(&csv)
                .arg(root)
                .current_dir(directory.path())
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|error| format!("Could not start WinDirStat. {error}"))?,
        )
    };

    let status = loop {
        let next = check(progress).and_then(|()| {
            child
                .try_wait()
                .map_err(|error| format!("Could not wait for WinDirStat. {error}"))
        });
        match next {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(Duration::from_millis(100)),
            Err(error) => {
                child.cancel(directory);
                return Err(error);
            }
        }
    };

    let file = File::open(csv).map_err(|_| format!(
        "WinDirStat did not produce a scan report ({status}). Check that the installed version supports /SaveTo."
    ))?;
    Ok(Report {
        file,
        partial: !status.success(),
        _directory: directory,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_space_and_trailing_backslashes_for_the_elevation_command() {
        assert_eq!(
            quote_path(Path::new(r"C:\Space Folder\")),
            "\"C:\\Space Folder\\\\\""
        );
        assert_eq!(quote_path(Path::new(r"C:\")), "\"C:\\\\\"");
    }
}
