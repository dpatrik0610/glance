use std::{
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows_sys::Win32::{
    Foundation::WAIT_OBJECT_0,
    System::Threading::{
        IsProcessCritical, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        PROCESS_TERMINATE, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
    },
};

pub(crate) fn open(pid: u32, rights: u32) -> Option<OwnedHandle> {
    // SAFETY: A successful open transfers ownership of a non-null kernel handle.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | rights, 0, pid) };
    (!handle.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(handle) })
}

pub(crate) fn image(handle: &OwnedHandle, buf: &mut [u16]) -> Option<String> {
    let mut size = buf.len() as u32;
    // SAFETY: The handle stays open and the writable buffer has size UTF-16 units.
    if unsafe { QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buf.as_mut_ptr(), &mut size) }
        == 0
    {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..size as usize]).to_lowercase())
}

pub(crate) fn for_stop(pid: u32) -> Result<OwnedHandle, String> {
    if pid <= 4 || pid == std::process::id() {
        return Err("Cannot end this process.".into());
    }
    open(pid, PROCESS_TERMINATE | PROCESS_SYNCHRONIZE)
        .ok_or_else(|| io::Error::last_os_error().to_string())
}

pub(crate) fn terminate(handle: OwnedHandle) -> Result<(), String> {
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
    Ok(())
}
