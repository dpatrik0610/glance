use std::cell::RefCell;
use tauri::{Manager, Url, WebviewWindow};
use wry::{NewWindowResponse, Rect, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

thread_local! {
    static MAP: RefCell<Option<WebView>> = const { RefCell::new(None) };
}

pub(crate) fn close() {
    MAP.take();
}

fn maps_navigation(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && match url.host_str() {
            Some("www.google.com") => url.path() == "/maps" || url.path().starts_with("/maps/"),
            Some("consent.google.com") => true,
            _ => false,
        }
}

#[derive(serde::Deserialize)]
pub(crate) struct Bounds {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

fn layout(window: &WebviewWindow, bounds: Option<Bounds>, hidden: bool) -> Result<(), String> {
    let Some(bounds) = bounds else {
        close();
        return Ok(());
    };
    let rect = Rect {
        position: wry::dpi::PhysicalPosition::new(bounds.x as i32, bounds.y as i32).into(),
        size: wry::dpi::PhysicalSize::new(bounds.width, bounds.height).into(),
    };
    if let Some(result) = MAP.with_borrow(|slot| {
        slot.as_ref().map(|map| {
            if hidden {
                map.set_visible(false)
            } else {
                map.set_bounds(rect).and_then(|_| map.set_visible(true))
            }
        })
    }) {
        return result.map_err(|e| e.to_string());
    }
    if hidden {
        return Ok(());
    }

    let directory = window
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("Maps");
    let mut context = WebContext::new(Some(directory));
    let map = WebViewBuilder::new_with_web_context(&mut context)
        .with_url("https://www.google.com/maps")
        .with_bounds(rect)
        .with_focused(false)
        .with_devtools(false)
        .with_default_context_menus(false)
        .with_navigation_handler(|str| Url::parse(&str).is_ok_and(|url| maps_navigation(&url)))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .build_as_child(window)
        .map_err(|e| e.to_string())?;
    MAP.replace(Some(map));
    Ok(())
}

#[tauri::command]
pub(crate) async fn map_layout(
    window: WebviewWindow,
    bounds: Option<Bounds>,
    hidden: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Maps is only available in Glance.".into());
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    let main = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = send.send(layout(&main, bounds, hidden));
        })
        .map_err(|e| e.to_string())?;
    receive.await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_map_navigation() {
        for (url, allowed) in [
            ("https://www.google.com/maps", true),
            (
                "https://www.google.com/maps/dir/?api=1&destination=Paris",
                true,
            ),
            ("https://consent.google.com/m", true),
            ("https://www.google.com/mapsfake", false),
            ("https://www.google.com.example.org/maps", false),
            ("http://www.google.com/maps", false),
            ("https://tauri.localhost/", false),
        ] {
            assert_eq!(maps_navigation(&Url::parse(url).unwrap()), allowed, "{url}");
        }
    }
}
