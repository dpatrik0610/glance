use std::{
    ptr, slice,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::{
    Foundation::{
        ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_ITEMS, ERROR_TIMEOUT, FILETIME, GetLastError,
        SYSTEMTIME,
    },
    System::EventLog::{
        EVT_HANDLE, EVT_VARIANT, EvtClose, EvtCreateRenderContext, EvtFormatMessage,
        EvtFormatMessageEvent, EvtNext, EvtOpenPublisherMetadata, EvtQuery, EvtQueryChannelPath,
        EvtQueryReverseDirection, EvtRender, EvtRenderContextSystem, EvtRenderContextUser,
        EvtRenderEventValues, EvtSystemEventID, EvtSystemEventRecordId, EvtSystemLevel,
        EvtSystemProviderName, EvtSystemTimeCreated, EvtVarTypeByte, EvtVarTypeFileTime,
        EvtVarTypeString, EvtVarTypeUInt16, EvtVarTypeUInt64,
    },
    System::Time::{SystemTimeToFileTime, TzSpecificLocalTimeToSystemTimeEx},
};

use super::FILETIME_AT_UNIX_EPOCH;

const MAX_EVENTS_PER_CHANNEL: usize = 3_000;
const MAX_RENDER_BYTES: usize = 256 * 1024;
const MAX_MESSAGE_CHARS: usize = 4_000;
const WARN_PROVIDERS: &[&str] = &[
    "disk",
    "stornvme",
    "storahci",
    "storport",
    "Ntfs",
    "Microsoft-Windows-Ntfs",
    "Display",
    "Microsoft-Windows-Resource-Exhaustion-Detector",
    "Microsoft-Windows-WHEA-Logger",
    "Microsoft-Windows-Kernel-Processor-Power",
];

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum Channel {
    System,
    Application,
}

impl Channel {
    pub(super) const fn name(self) -> &'static str {
        match self {
            Self::System => "System",
            Self::Application => "Application",
        }
    }

    fn filter(self) -> String {
        match self {
            Self::System => {
                let warnings = WARN_PROVIDERS
                    .iter()
                    .map(|provider| format!("@Name='{provider}'"))
                    .collect::<Vec<_>>()
                    .join(" or ");
                format!("Level=1 or Level=2 or (Level=3 and Provider[{warnings}])")
            }
            Self::Application => {
                "Level=1 or Level=2 or (Provider[@Name='Windows Error Reporting'] and EventID=1001)"
                    .to_owned()
            }
        }
    }
}

pub(super) struct Event {
    pub provider: String,
    pub id: u16,
    pub level: u8,
    pub channel: Channel,
    pub record: u64,
    pub at_ms: u64,
    pub subject: Option<String>,
    pub wer_kind: Option<String>,
    pub wer_id: Option<String>,
}

struct Handle(EVT_HANDLE);

impl Handle {
    fn new(raw: EVT_HANDLE) -> Option<Self> {
        (raw != 0).then_some(Self(raw))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: Each handle is owned by this guard and closed once.
        unsafe { EvtClose(self.0) };
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn query(channel: Channel, condition: &str) -> Result<Handle, String> {
    let path = wide(channel.name());
    let filter = wide(&format!(
        "*[System[({}) and {condition}]]",
        channel.filter()
    ));
    // SAFETY: Both strings are terminated and the query uses a local fixed channel.
    Handle::new(unsafe {
        EvtQuery(
            0,
            path.as_ptr(),
            filter.as_ptr(),
            EvtQueryChannelPath | EvtQueryReverseDirection,
        )
    })
    .ok_or_else(|| {
        format!(
            "Could not read the Windows {} log: {}",
            channel.name(),
            std::io::Error::last_os_error()
        )
    })
}

fn render_context(flags: u32) -> Option<Handle> {
    // SAFETY: System and User contexts do not take explicit value paths.
    Handle::new(unsafe { EvtCreateRenderContext(0, ptr::null(), flags) })
}

#[derive(Default)]
struct Values {
    buffer: Vec<u64>,
    used: usize,
    count: usize,
}

impl Values {
    fn read(&mut self, context: &Handle, event: &Handle) -> bool {
        for _ in 0..2 {
            let capacity = size_of_val(self.buffer.as_slice());
            let mut used = 0;
            let mut count = 0;
            let buffer = if capacity == 0 {
                ptr::null_mut()
            } else {
                self.buffer.as_mut_ptr().cast()
            };
            // SAFETY: Context and event are open. Buffer is null or aligned and writable for capacity bytes.
            let ok = unsafe {
                EvtRender(
                    context.0,
                    event.0,
                    EvtRenderEventValues,
                    capacity as u32,
                    buffer,
                    &mut used,
                    &mut count,
                )
            };
            let used = used as usize;
            let count = count as usize;
            if ok != 0 && used <= capacity && count <= used / size_of::<EVT_VARIANT>() {
                self.used = used;
                self.count = count;
                return true;
            }
            // SAFETY: No early operation in this thread has replaced the Win32 error.
            if unsafe { GetLastError() } != ERROR_INSUFFICIENT_BUFFER
                || used <= capacity
                || used > MAX_RENDER_BYTES
            {
                break;
            }
            self.buffer.resize(used.div_ceil(size_of::<u64>()), 0);
        }
        self.used = 0;
        self.count = 0;
        false
    }

    fn get(&self, index: usize, kind: i32) -> Option<EVT_VARIANT> {
        if index >= self.count {
            return None;
        }
        // SAFETY: EvtRender returned count aligned and initialized EVT_VARIANT elements.
        let value = unsafe { *self.buffer.as_ptr().cast::<EVT_VARIANT>().add(index) };
        (value.Type == kind as u32).then_some(value)
    }

    fn string(&self, index: usize, limit: usize) -> Option<String> {
        let value = self.get(index, EvtVarTypeString)?;
        // SAFETY: The variant's discriminant identifies the wide string member.
        let address = unsafe { value.Anonymous.StringVal } as usize;
        let base = self.buffer.as_ptr() as usize;
        let offset = address.checked_sub(base)?;
        if offset % 2 != 0 || offset >= self.used {
            return None;
        }
        // SAFETY: The aligned UTF-16 view stays within the bytes supplied by EvtRender.
        let text = unsafe {
            slice::from_raw_parts(
                self.buffer.as_ptr().cast::<u8>().add(offset).cast::<u16>(),
                (self.used - offset) / 2,
            )
        };
        let end = text
            .iter()
            .take(limit)
            .position(|unit| *unit == 0)
            .unwrap_or(text.len().min(limit));
        Some(String::from_utf16_lossy(&text[..end]))
    }

    fn event(&self, channel: Channel) -> Option<Event> {
        let id = self.get(EvtSystemEventID as usize, EvtVarTypeUInt16)?;
        let level = self.get(EvtSystemLevel as usize, EvtVarTypeByte)?;
        let record = self.get(EvtSystemEventRecordId as usize, EvtVarTypeUInt64)?;
        let at = self.get(EvtSystemTimeCreated as usize, EvtVarTypeFileTime)?;
        // SAFETY: Each discriminant was checked before reading its corresponding union member.
        let (id, level, record, at) = unsafe {
            (
                id.Anonymous.UInt16Val,
                level.Anonymous.ByteVal,
                record.Anonymous.UInt64Val,
                at.Anonymous.FileTimeVal,
            )
        };
        Some(Event {
            provider: self.string(EvtSystemProviderName as usize, 256)?,
            id,
            level,
            channel,
            record,
            at_ms: at.checked_sub(FILETIME_AT_UNIX_EPOCH)? / 10_000,
            subject: None,
            wer_kind: None,
            wer_id: None,
        })
    }
}

fn add_subject(event: &mut Event, fields: &Values) {
    if event.provider == "Windows Error Reporting" {
        event.wer_kind = fields.string(2, 128);
        event.subject = fields.string(5, 256);
        event.wer_id = fields.string(19, 38).filter(|id| id.len() == 36);
        if let Some(at) = fields.string(15, 4096).as_deref().and_then(dump_time)
            && at <= event.at_ms
        {
            event.at_ms = at;
        }
    } else {
        event.subject = fields.string(0, 256);
    }
}

fn dump_time(files: &str) -> Option<u64> {
    let stamp = files.as_bytes().windows(18).find(|bytes| {
        bytes[0] == b'-'
            && bytes[9] == b'-'
            && bytes[14..].eq_ignore_ascii_case(b".dmp")
            && bytes[1..9]
                .iter()
                .chain(&bytes[10..14])
                .all(u8::is_ascii_digit)
    })?;
    let digits = |part: &[u8]| {
        part.iter()
            .fold(0_u16, |n, digit| n * 10 + u16::from(digit - b'0'))
    };
    let local = SYSTEMTIME {
        wYear: digits(&stamp[1..5]),
        wMonth: digits(&stamp[5..7]),
        wDay: digits(&stamp[7..9]),
        wHour: digits(&stamp[10..12]),
        wMinute: digits(&stamp[12..14]),
        ..Default::default()
    };
    let mut utc = SYSTEMTIME::default();
    let mut filetime = FILETIME::default();
    // SAFETY: Null selects the machine's time zone. Each time structure is initialized.
    unsafe {
        if TzSpecificLocalTimeToSystemTimeEx(ptr::null(), &local, &mut utc) == 0
            || SystemTimeToFileTime(&utc, &mut filetime) == 0
        {
            return None;
        }
    }
    let ticks = (u64::from(filetime.dwHighDateTime) << 32) | u64::from(filetime.dwLowDateTime);
    Some(ticks.checked_sub(FILETIME_AT_UNIX_EPOCH)? / 10_000)
}

pub(super) fn read_events(channel: Channel, span_ms: u64) -> Result<(Vec<Event>, bool), String> {
    let query = query(
        channel,
        &format!("TimeCreated[timediff(@SystemTime) <= {span_ms}]"),
    )?;
    let context = render_context(EvtRenderContextSystem)
        .ok_or_else(|| "Windows event metadata is unavailable.".to_owned())?;
    let user_context = render_context(EvtRenderContextUser);
    let mut fields = Values::default();
    let mut user_fields = Values::default();
    let mut result = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut seen = 0;
    while seen < MAX_EVENTS_PER_CHANNEL && Instant::now() < deadline {
        let mut handles = [0; 32];
        let capacity = handles.len().min(MAX_EVENTS_PER_CHANNEL - seen) as u32;
        let mut returned = 0;
        // SAFETY: The result query is open and handles is writable for capacity entries.
        let ok = unsafe {
            EvtNext(
                query.0,
                capacity,
                handles.as_mut_ptr(),
                500,
                0,
                &mut returned,
            )
        };
        // SAFETY: Get the status from this thread immediately after EvtNext.
        let error = if ok == 0 {
            unsafe { GetLastError() }
        } else {
            0
        };
        seen += returned as usize;
        for handle in handles.into_iter().filter_map(Handle::new) {
            if !fields.read(&context, &handle) {
                continue;
            }
            let Some(mut event) = fields.event(channel) else {
                continue;
            };
            if matches!(
                event.provider.as_str(),
                "Application Error"
                    | "Application Hang"
                    | ".NET Runtime"
                    | "disk"
                    | "Service Control Manager"
                    | "Windows Error Reporting"
            ) && let Some(context) = &user_context
                && user_fields.read(context, &handle)
            {
                add_subject(&mut event, &user_fields);
            }
            result.push(event);
        }
        if ok == 0 {
            return match error {
                ERROR_NO_MORE_ITEMS => Ok((result, false)),
                ERROR_TIMEOUT => Ok((result, true)),
                _ => Err(format!(
                    "Windows {} log read failed: {}",
                    channel.name(),
                    std::io::Error::from_raw_os_error(error as i32)
                )),
            };
        }
    }
    Ok((result, true))
}

pub(super) fn read_detail(channel: Channel, record: u64) -> Result<Option<String>, String> {
    let query = query(channel, &format!("EventRecordID={record}"))?;
    let mut raw = 0;
    let mut returned = 0;
    // SAFETY: Both output pointers are writable and the query is open.
    let ok = unsafe { EvtNext(query.0, 1, &mut raw, 1_000, 0, &mut returned) };
    let event = Handle::new(raw);
    let event = match event {
        Some(event) if ok != 0 && returned == 1 => event,
        _ => return Err("That Windows event is no longer available.".to_owned()),
    };
    let mut fields = Values::default();
    if let Some(context) = render_context(EvtRenderContextSystem)
        && fields.read(&context, &event)
        && let Some(provider) = fields.string(EvtSystemProviderName as usize, 256)
        && let Some(message) = format_message(&event, &provider)
    {
        return Ok(Some(message));
    }
    Ok(None)
}

fn format_message(event: &Handle, provider: &str) -> Option<String> {
    let publisher = wide(provider);
    // SAFETY: The publisher name is terminated. No server, file or other external source is passed.
    let metadata =
        Handle::new(unsafe { EvtOpenPublisherMetadata(0, publisher.as_ptr(), ptr::null(), 0, 0) })?;
    let mut used = 0;
    let render = |size, buffer, used| {
        // SAFETY: Both handles are live and buffer is writable for size UTF-16 code units, or null for a size query.
        unsafe {
            EvtFormatMessage(
                metadata.0,
                event.0,
                0,
                0,
                ptr::null(),
                EvtFormatMessageEvent,
                size,
                buffer,
                used,
            )
        }
    };
    render(0, ptr::null_mut(), &mut used);
    if used == 0 || used > MAX_RENDER_BYTES as u32 / 2 {
        return None;
    }
    let mut buffer = vec![0_u16; used as usize];
    if render(buffer.len() as u32, buffer.as_mut_ptr(), &mut used) == 0 {
        return None;
    }
    let end = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    let message = String::from_utf16_lossy(&buffer[..end]);
    let message = message.trim();
    if message.is_empty() {
        return None;
    }
    Some(match message.char_indices().nth(MAX_MESSAGE_CHARS) {
        Some((index, _)) => format!("{}…", &message[..index]),
        None => message.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_dated_dump_filenames_from_report_text() {
        assert!(dump_time(r"\Windows\LiveKernelReports\WATCHDOG-20261227-1713.dmp").is_some());
        assert!(dump_time("WATCHDOG-20260231-1713.dmp").is_none());
        assert!(dump_time("report-20261227-1713.txt").is_none());
    }
}
