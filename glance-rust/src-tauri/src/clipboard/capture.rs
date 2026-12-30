use super::{Clip, History};
use crate::secret::Clipboard;
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{
    DynamicImage, ImageDecoder, ImageFormat,
    codecs::{bmp::BmpDecoder, png::PngDecoder},
};
use std::{io::Cursor, ptr, sync::mpsc, thread, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
use windows_core::w;
use windows_sys::Win32::{
    System::{
        DataExchange::*,
        Memory::{GlobalLock, GlobalSize, GlobalUnlock},
        Threading::GetCurrentThreadId,
    },
    UI::WindowsAndMessaging::*,
};

pub(super) fn start(app: AppHandle) -> Result<u32, String> {
    listen(move |id| capture(&app, id))
}

fn listen(on_change: impl Fn(u32) + Send + 'static) -> Result<u32, String> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("clipboard".into())
        .spawn(move || {
            // SAFETY: this thread owns the message-only window for the entire message loop.
            unsafe {
                let hwnd = CreateWindowExW(
                    0,
                    w!("STATIC").as_ptr(),
                    ptr::null(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null(),
                );
                if hwnd.is_null() {
                    return;
                }
                let id = GetCurrentThreadId();
                if AddClipboardFormatListener(hwnd) != 0 && tx.send(id).is_ok() {
                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
                        if msg.message == WM_CLIPBOARDUPDATE {
                            on_change(id);
                        } else {
                            DispatchMessageW(&msg);
                        }
                    }
                    RemoveClipboardFormatListener(hwnd);
                }
                DestroyWindow(hwnd);
            }
        })
        .map_err(|e| e.to_string())?;
    rx.recv()
        .map_err(|_| "Windows clipboard monitoring unavailable".into())
}

pub(super) fn stop(worker: Option<u32>) {
    if let Some(id) = worker {
        unsafe {
            PostThreadMessageW(id, WM_QUIT, 0, 0);
        }
    }
}

fn capture(app: &AppHandle, id: u32) {
    let history = app.state::<History>();
    let (mode, generation) = {
        let Ok(store) = history.lock() else { return };
        if store.worker != Some(id) {
            return;
        }
        (store.mode, store.generation)
    };
    let Some(clip) = read(mode == 2) else { return };
    let Ok(mut store) = history.lock() else {
        return;
    };
    if store.generation == generation && store.worker == Some(id) {
        store.insert(clip);
        drop(store);
        let _ = app.emit_to("main", "clipboard-changed", ());
    }
}

fn bytes(_guard: &Clipboard, format: u32, max: usize) -> Option<Vec<u8>> {
    // SAFETY: only HGLOBAL formats are requested. Copy within GlobalSize before unlocking.
    unsafe {
        let handle = GetClipboardData(format);
        if handle.is_null() {
            return None;
        }
        let size = GlobalSize(handle);
        if size == 0 || size > max {
            return None;
        }
        let data = GlobalLock(handle).cast::<u8>();
        if data.is_null() {
            return None;
        }
        let result = std::slice::from_raw_parts(data, size).to_vec();
        GlobalUnlock(handle);
        Some(result)
    }
}

fn read(images: bool) -> Option<Clip> {
    let guard = (0..5).find_map(|attempt| {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(12));
        }
        Clipboard::open(ptr::null_mut()).ok()
    })?;
    let [exclude, ignore, history, png] = [
        w!("ExcludeClipboardContentFromMonitorProcessing"),
        w!("Clipboard Viewer Ignore"),
        w!("CanIncludeInClipboardHistory"),
        w!("PNG"),
    ]
    .map(|name| unsafe { RegisterClipboardFormatW(name.as_ptr()) });
    let has = |format| unsafe { IsClipboardFormatAvailable(format) != 0 };
    if [exclude, ignore, history].contains(&0) || has(exclude) || has(ignore) {
        return None;
    }
    if has(history) && bytes(&guard, history, 256)?.get(..4)? != 1u32.to_le_bytes() {
        return None;
    }
    const TEXT: u32 = 13;
    const DIB: u32 = 8;
    if has(TEXT) {
        let data = bytes(&guard, TEXT, 2_000_256)?;
        drop(guard);
        return decode_text(&data);
    }
    if !images {
        return None;
    }
    let is_png = png != 0 && has(png);
    let data = bytes(&guard, if is_png { png } else { DIB }, 32 * 1024 * 1024)?;
    drop(guard);
    let cursor = Cursor::new(data);
    if is_png {
        picture(PngDecoder::new(cursor).ok()?)
    } else {
        picture(BmpDecoder::new_without_file_header(cursor).ok()?)
    }
}

fn decode_text(data: &[u8]) -> Option<Clip> {
    let units: Vec<_> = data
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(u16::from_le_bytes)
        .take_while(|v| *v != 0)
        .collect();
    if units.len() > 1_000_000 {
        return None;
    }
    let text = String::from_utf16(&units).ok()?;
    if text.trim().is_empty() {
        return None;
    }
    Some(Clip {
        text,
        png: vec![],
        thumbnail: None,
    })
}

fn encode(image: &DynamicImage) -> Option<Vec<u8>> {
    let mut buffer = Cursor::new(Vec::new());
    image.write_to(&mut buffer, ImageFormat::Png).ok()?;
    Some(buffer.into_inner())
}

fn picture(decoder: impl ImageDecoder) -> Option<Clip> {
    let (width, height) = decoder.dimensions();
    if !(1..=16384).contains(&width)
        || !(1..=16384).contains(&height)
        || decoder.total_bytes() > 96 * 1024 * 1024
    {
        return None;
    }
    let image = DynamicImage::from_decoder(decoder).ok()?;
    let png = encode(&image)?;
    if png.len() > 32 * 1024 * 1024 {
        return None;
    }
    let thumbnail = STANDARD.encode(encode(&image.thumbnail(160, 96))?);
    Some(Clip {
        text: format!("Image {width} × {height}"),
        png,
        thumbnail: Some(format!("data:image/png;base64,{thumbnail}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn listener_handles_notifications_without_reading_user_data() {
        let (tx, rx) = mpsc::channel();
        let id = listen(move |worker| {
            let _ = tx.send(worker);
        })
        .unwrap();
        assert_ne!(
            unsafe { PostThreadMessageW(id, WM_CLIPBOARDUPDATE, 0, 0) },
            0
        );
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), id);
        stop(Some(id));
        while let Ok(worker) = rx.recv_timeout(Duration::from_secs(2)) {
            assert_eq!(worker, id);
        }
        assert_eq!(rx.try_recv(), Err(mpsc::TryRecvError::Disconnected));
    }

    #[test]
    fn text_stops_before_padding_and_skips_blank() {
        assert_eq!(decode_text(&[65, 0, 0, 0, 66, 0]).unwrap().text, "A");
        assert!(decode_text(&[32, 0, 0, 0]).is_none());
        assert!(decode_text(&[0, 216]).is_none());
    }
    #[test]
    fn bitmap_and_png() {
        let mut bmp = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(5, 3)
            .write_to(&mut bmp, ImageFormat::Bmp)
            .unwrap();
        let dib = BmpDecoder::new_without_file_header(Cursor::new(&bmp.get_ref()[14..])).unwrap();
        let clip = picture(dib).unwrap();
        assert_eq!(clip.text, "Image 5 × 3");
        assert!(
            picture(PngDecoder::new(Cursor::new(clip.png)).unwrap())
                .unwrap()
                .thumbnail
                .is_some()
        );
    }
}
