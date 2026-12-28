mod events;
mod reports;
mod stability;

use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf, process::Command};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

use events::Channel;
use reports::ReportSet;
use stability::StabilityPoint;

const FILETIME_AT_UNIX_EPOCH: u64 = 116_444_736_000_000_000;

fn range_ms(hours: u16) -> Result<u64, &'static str> {
    if matches!(hours, 1 | 6 | 24 | 168 | 720) {
        Ok(u64::from(hours) * 3_600_000)
    } else {
        Err("Unsupported analysis time range.")
    }
}

#[tauri::command]
pub(crate) async fn analysis_reports(hours: u16) -> Result<ReportSet, String> {
    let span = range_ms(hours)?;
    tauri::async_runtime::spawn_blocking(move || reports::read(span))
        .await
        .map_err(|_| "Windows event log reader stopped.".to_owned())?
}

#[tauri::command]
pub(crate) async fn analysis_stability(hours: u16) -> Result<Vec<StabilityPoint>, String> {
    let span = range_ms(hours)?;
    tauri::async_runtime::spawn_blocking(move || stability::read(span))
        .await
        .map_err(|_| "Windows reliability reader stopped.".to_owned())?
}

#[derive(Serialize)]
pub(crate) struct ReportDetail {
    message: Option<String>,
}

#[tauri::command]
pub(crate) async fn analysis_report_detail(
    channel: Channel,
    record_id: String,
) -> Result<ReportDetail, String> {
    let id = record_id
        .parse::<u64>()
        .ok()
        .filter(|id| record_id.len() <= 20 && *id > 0)
        .ok_or("Invalid Windows event record ID.")?;
    tauri::async_runtime::spawn_blocking(move || {
        events::read_detail(channel, id).map(|message| ReportDetail { message })
    })
    .await
    .map_err(|_| "Windows event detail reader stopped.".to_owned())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AnalysisTool {
    EventViewer,
    Reliability,
}

#[tauri::command]
pub(crate) fn analysis_open_tool(tool: AnalysisTool) -> Result<(), String> {
    let mut buffer = vec![0_u16; 32_768];
    // SAFETY: buffer is writable for the requested number of UTF-16 code units.
    let size = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if size == 0 || size >= buffer.len() {
        return Err("The Windows system directory is unavailable.".to_owned());
    }
    let directory = PathBuf::from(OsString::from_wide(&buffer[..size]));
    let mut command = match tool {
        AnalysisTool::EventViewer => {
            let mut command = Command::new(directory.join("mmc.exe"));
            command.arg(directory.join("eventvwr.msc"));
            command
        }
        AnalysisTool::Reliability => {
            let mut command = Command::new(directory.join("perfmon.exe"));
            command.arg("/rel");
            command
        }
    };
    command
        .current_dir(directory)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open the Windows tool: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires active Windows event logs"]
    fn reads_local_windows_events_and_reliability() {
        let span = range_ms(720).unwrap();
        for channel in [Channel::System, Channel::Application] {
            let (events, _) = events::read_events(channel, span).unwrap();
            let event = events
                .first()
                .expect("expected an event in the last 30 days");
            let detail = events::read_detail(channel, event.record).unwrap();
            assert!(event.at_ms > 0 && !event.provider.is_empty());
            println!(
                "{}: {} events, newest event {} has a message: {}",
                channel.name(),
                events.len(),
                event.id,
                detail.is_some()
            );
        }
        let scores = stability::read(span).unwrap();
        println!("{} reliability points", scores.len());
    }
}
