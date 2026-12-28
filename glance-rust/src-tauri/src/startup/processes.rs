use super::{Kind, Result, StartupItem, paths};
use std::{
    collections::HashSet,
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows_sys::Win32::{
    Foundation::WAIT_OBJECT_0,
    System::{
        ProcessStatus::K32EnumProcesses,
        Threading::{
            IsProcessCritical, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            PROCESS_TERMINATE, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
        },
    },
};

fn ids() -> Result<Vec<u32>> {
    let mut buffer = vec![0_u32; 1024];
    loop {
        let capacity = size_of_val(buffer.as_slice()) as u32;
        let mut bytes = 0;
        // SAFETY: The buffer is writable and capacity is its exact byte length.
        if unsafe { K32EnumProcesses(buffer.as_mut_ptr(), capacity, &mut bytes) } == 0 {
            return Err(io::Error::last_os_error().to_string());
        }
        if bytes < capacity {
            buffer.truncate(bytes as usize / size_of::<u32>());
            return Ok(buffer);
        }
        if buffer.len() >= 1_048_576 {
            return Err("Process list too large.".into());
        }
        buffer.resize(buffer.len() * 2, 0);
    }
}

fn open(pid: u32, rights: u32) -> Option<OwnedHandle> {
    // SAFETY: A successful open transfers ownership of a non-null kernel handle.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | rights, 0, pid) };
    (!handle.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn image(handle: &OwnedHandle, buf: &mut [u16]) -> Option<String> {
    let mut size = buf.len() as u32;
    // SAFETY: The handle stays open and the writable buffer has size UTF-16 units.
    if unsafe { QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buf.as_mut_ptr(), &mut size) }
        == 0
    {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..size as usize]).to_lowercase())
}

pub(super) fn mark_running(items: &mut [StartupItem]) -> Result<()> {
    let mut buffer = vec![0; 32768];
    let running: HashSet<_> = ids()?
        .into_iter()
        .filter_map(|pid| image(&open(pid, 0)?, &mut buffer))
        .collect();
    let this_app = std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().to_lowercase());
    for item in items {
        if item.kind == Kind::Service {
            continue;
        }
        let Some(file) = &item.file else { continue };
        let key = file.to_lowercase();
        item.running = running.contains(&key);
        item.can_stop =
            item.running && !item.missing && !item.windows && this_app.as_ref() != Some(&key);
    }
    Ok(())
}

pub(super) fn stop(path: &str) -> Result<()> {
    if !paths::local(path) || paths::is_windows(path) {
        return Err("Cannot end a Windows program.".into());
    }
    let target = path.to_lowercase();
    let mut buffer = vec![0; 32768];
    for pid in ids()? {
        if pid == std::process::id() {
            continue;
        }
        let Some(process) = open(pid, 0) else {
            continue;
        };
        if image(&process, &mut buffer).as_ref() != Some(&target) {
            continue;
        }
        let handle = open(pid, PROCESS_TERMINATE | PROCESS_SYNCHRONIZE)
            .ok_or_else(|| io::Error::last_os_error().to_string())?;
        if image(&handle, &mut buffer).as_ref() != Some(&target) {
            continue;
        }
        let raw = handle.as_raw_handle();
        let mut critical = 0;
        // SAFETY: The same verified handle pins the process through the critical check, stop and wait.
        unsafe {
            if IsProcessCritical(raw, &mut critical) == 0 || critical != 0 {
                return Err("Cannot safely end this process.".into());
            }
            if TerminateProcess(raw, 1) == 0 {
                return Err(io::Error::last_os_error().to_string());
            }
            if WaitForSingleObject(raw, 5000) != WAIT_OBJECT_0 {
                return Err("A process did not exit within five seconds.".into());
            }
        }
    }
    Ok(())
}
