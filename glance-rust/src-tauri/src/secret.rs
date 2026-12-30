use std::{ptr, time::Duration};
use windows_core::w;
use windows_sys::Win32::{
    Foundation::{GlobalFree, HWND},
    System::{
        DataExchange::{
            CloseClipboard, EmptyClipboard, GetClipboardSequenceNumber, OpenClipboard,
            RegisterClipboardFormatW, SetClipboardData,
        },
        Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
    },
};

pub(crate) struct Clipboard;

impl Clipboard {
    pub(crate) fn open(owner: HWND) -> Result<Self, ()> {
        // SAFETY: the guard closes the clipboard on this thread before any await.
        unsafe { (OpenClipboard(owner) != 0).then_some(()).ok_or(())? };
        Ok(Self)
    }

    fn set(&self, format: u32, data: &[u16]) -> Result<(), ()> {
        // SAFETY: Windows takes ownership only after SetClipboardData succeeds.
        unsafe {
            let handle = GlobalAlloc(GMEM_MOVEABLE, size_of_val(data));
            if handle.is_null() {
                return Err(());
            }
            let buffer = GlobalLock(handle).cast::<u16>();
            if !buffer.is_null() {
                ptr::copy_nonoverlapping(data.as_ptr(), buffer, data.len());
                GlobalUnlock(handle);
                if !SetClipboardData(format, handle).is_null() {
                    return Ok(());
                }
            }
            GlobalFree(handle);
            Err(())
        }
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        unsafe { CloseClipboard() };
    }
}

#[tauri::command]
pub(crate) fn copy_secret(window: tauri::WebviewWindow, text: String) -> Result<(), ()> {
    if text.is_empty() || text.len() > 128 || text.contains('\0') {
        return Err(());
    }
    let clipboard = Clipboard::open(window.hwnd().map_err(|_| ())?.0)?;
    // SAFETY: all formats are registered before replacing the current clipboard.
    let sequence = unsafe {
        let flags = [
            w!("ExcludeClipboardContentFromMonitorProcessing"),
            w!("CanIncludeInClipboardHistory"),
            w!("CanUploadToCloudClipboard"),
        ]
        .map(|name| RegisterClipboardFormatW(name.as_ptr()));
        if flags.contains(&0) || EmptyClipboard() == 0 {
            return Err(());
        }
        for flag in flags {
            clipboard.set(flag, &[0, 0])?;
        }
        const CF_UNICODETEXT: u32 = 13;
        clipboard.set(
            CF_UNICODETEXT,
            &text.encode_utf16().chain([0]).collect::<Vec<_>>(),
        )?;
        GetClipboardSequenceNumber()
    };
    drop(clipboard);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        for _ in 0..10 {
            if let Ok(_clipboard) = Clipboard::open(ptr::null_mut()) {
                // SAFETY: holding the clipboard prevents changes between check and clear.
                unsafe {
                    if sequence != 0 && GetClipboardSequenceNumber() == sequence {
                        EmptyClipboard();
                    }
                }
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    });
    Ok(())
}
