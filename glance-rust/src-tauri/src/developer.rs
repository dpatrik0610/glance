mod cloudflare;
mod git;
pub(crate) use cloudflare::*;
pub(crate) use git::*;

use std::{os::windows::process::CommandExt, path::Path, process::Command};
use windows::{
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    core::{HSTRING, PCWSTR},
};

fn main_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Open this tool in Glance.".into())
    }
}

fn run(program: &str, args: &[&str]) -> Result<String, String> {
    let output = Command::new(program)
        .args(args)
        .creation_flags(0x08000000)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| format!("Could not launch {program}. {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[tauri::command]
pub(crate) fn developer_open(window: tauri::Window, target: String) -> Result<(), String> {
    main_only(&window)?;
    let path = Path::new(&target);
    if !(path.is_absolute() && path.join(".git").exists() && path.is_dir()
        || tauri::Url::parse(&target).is_ok_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
        }))
    {
        return Err("Invalid repository or web address.".into());
    }
    open_target(&target)
}

pub(crate) fn open_target(target: &str) -> Result<(), String> {
    if target.contains('\0') {
        return Err("Invalid address.".into());
    }
    let value = HSTRING::from(target);
    // SAFETY: The validated target remains alive throughout the shell call.
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            &value,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("Windows could not open this location.".into());
    }
    Ok(())
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct Container {
    #[serde(rename = "ID")]
    id: String,
    names: String,
    state: String,
    status: String,
    image: String,
    ports: String,
}

#[tauri::command]
pub(crate) async fn docker(
    window: tauri::Window,
    action: String,
    id: Option<String>,
) -> Result<Vec<Container>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        match action.as_str() {
            "desktop" => {
                let root = std::env::var_os("ProgramFiles").ok_or("Program Files unavailable")?;
                Command::new(Path::new(&root).join(r"Docker\Docker\Docker Desktop.exe"))
                    .spawn()
                    .map_err(|e| format!("Could not open Docker Desktop. {e}"))?;
                return Ok(vec![]);
            }
            "start" | "stop" | "restart" => {
                let id = id
                    .filter(|id| id.len() == 64 && id.bytes().all(|c| c.is_ascii_hexdigit()))
                    .ok_or("Invalid container ID")?;
                run("docker.exe", &[&action, &id])?;
                return Ok(vec![]);
            }
            "list" => (),
            _ => return Err("Unknown Docker action".into()),
        }
        let rows = run(
            "docker.exe",
            &["ps", "-a", "--no-trunc", "--format", "{{json .}}"],
        )?;
        rows.lines()
            .map(|line| serde_json::from_str(line).map_err(|e| e.to_string()))
            .collect()
    })
    .await
    .map_err(|e| e.to_string())?
}
