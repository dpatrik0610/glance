use super::{Kind, Result, StartupItem, paths};
use crate::process_control::{for_stop, image, open, terminate};
use std::{collections::HashSet, io};
use windows_sys::Win32::System::ProcessStatus::K32EnumProcesses;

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
        let handle = for_stop(pid)?;
        if image(&handle, &mut buffer).as_ref() != Some(&target) {
            continue;
        }
        terminate(handle)?;
    }
    Ok(())
}
