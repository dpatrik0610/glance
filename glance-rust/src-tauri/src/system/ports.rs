use super::{process_network, processes};
use crate::process_control::{for_stop, terminate};
use std::collections::{BTreeMap, HashMap};
use windows::{
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    core::{HSTRING, PCWSTR},
};

#[derive(serde::Serialize)]
pub(crate) struct Listener {
    pub(super) port: u16,
    pub(super) pid: usize,
    process: String,
    pub(super) addresses: Vec<String>,
    pub(super) created: Option<String>,
}

pub(super) fn snapshot() -> Result<Vec<Listener>, String> {
    let mut groups = BTreeMap::<(u16, usize), Vec<String>>::new();
    process_network::listeners(|pid, address, port| {
        let addresses = groups.entry((port, pid)).or_default();
        if !addresses.contains(&address) {
            addresses.push(address);
        }
    })
    .ok_or("Could not read TCP listeners.")?;
    let mut owners = HashMap::new();
    processes::visit_processes(&mut Vec::new(), |row, pid, name| {
        // SAFETY: CreateTime holds FILETIME ticks. Keep their precision across JSON.
        let created = unsafe { *row.CreateTime.QuadPart() };
        owners.insert(pid, (name.to_owned(), created.to_string()));
    })
    .ok_or("Could not read process names.")?;
    Ok(groups
        .into_iter()
        .map(|((port, pid), addresses)| {
            let owner = owners.get(&pid);
            Listener {
                port,
                pid,
                addresses,
                process: owner.map_or_else(|| "?".into(), |o| o.0.clone()),
                created: owner
                    .filter(|_| pid > 4 && pid != std::process::id() as usize)
                    .map(|o| o.1.clone()),
            }
        })
        .collect())
}

#[tauri::command]
pub(crate) async fn listening_ports() -> Result<Vec<Listener>, String> {
    tauri::async_runtime::spawn_blocking(snapshot)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn stop_listener(
    window: tauri::WebviewWindow,
    pid: u32,
    port: u16,
    created: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can stop a listener.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let handle = for_stop(pid)?;
        if !snapshot()?.iter().any(|row| {
            row.pid == pid as usize && row.port == port && row.created.as_ref() == Some(&created)
        }) {
            return Err("The listener changed. Review the refreshed list.".into());
        }
        terminate(handle)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn open_port(port: u16) -> Result<(), String> {
    let url = HSTRING::from(format!("http://localhost:{port}"));
    // SAFETY: The URL is valid for this call and only the numeric port varies.
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            &url,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err("Windows could not open the browser.".into());
    }
    Ok(())
}
