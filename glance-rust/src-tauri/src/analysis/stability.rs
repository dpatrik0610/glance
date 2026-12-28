use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use windows::{
    Win32::System::{
        Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoSetProxyBlanket, CoUninitialize, EOAC_NONE, RPC_C_AUTHN_LEVEL_CALL,
            RPC_C_IMP_LEVEL_IMPERSONATE,
        },
        Rpc::{RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE},
        Variant::{VARIANT, VT_R4, VT_R8},
        Wmi::{
            IWbemContext, IWbemLocator, WBEM_FLAG_CONNECT_USE_MAX_WAIT, WBEM_FLAG_FORWARD_ONLY,
            WBEM_FLAG_RETURN_IMMEDIATELY, WBEM_GENERIC_FLAG_TYPE, WbemLocator,
        },
    },
    core::{BSTR, PCWSTR, w},
};
use windows_sys::Win32::{
    Foundation::{FILETIME, SYSTEMTIME},
    System::Time::{FileTimeToSystemTime, SystemTimeToFileTime},
};

use super::FILETIME_AT_UNIX_EPOCH;

const DAY_MS: u64 = 86_400_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StabilityPoint {
    at_ms: u64,
    score: f64,
}

struct Apartment;

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: The guard is dropped on the thread that initialized COM.
        unsafe { CoUninitialize() };
    }
}

pub(super) fn read(span_ms: u64) -> Result<Vec<StabilityPoint>, String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "The Windows system clock is unavailable.")?
        .as_millis() as u64;
    let since_ms = now.saturating_sub(span_ms + DAY_MS);
    let since = wmi_cutoff(since_ms).ok_or("The reliability date range is unavailable.")?;
    let query = format!(
        "SELECT SystemStabilityIndex, TimeGenerated FROM Win32_ReliabilityStabilityMetrics WHERE TimeGenerated >= '{since}'"
    );
    let mut scores = query_scores(&query).unwrap_or_default();
    scores.retain(|point| point.at_ms >= since_ms && point.at_ms <= now);
    scores.sort_unstable_by_key(|point| point.at_ms);
    scores.dedup_by_key(|point| point.at_ms);
    Ok(scores)
}

fn query_scores(query: &str) -> Option<Vec<StabilityPoint>> {
    // SAFETY: COM is initialized and balanced on this worker thread. All interfaces
    // are released before the apartment. The query addresses only local WMI.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
        let _apartment = Apartment;
        let locator: IWbemLocator =
            CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER).ok()?;
        let empty = BSTR::new();
        let services = locator
            .ConnectServer(
                &BSTR::from("root\\cimv2"),
                &empty,
                &empty,
                &empty,
                WBEM_FLAG_CONNECT_USE_MAX_WAIT.0,
                &empty,
                None::<&IWbemContext>,
            )
            .ok()?;
        CoSetProxyBlanket(
            &services,
            RPC_C_AUTHN_WINNT,
            RPC_C_AUTHZ_NONE,
            PCWSTR::null(),
            RPC_C_AUTHN_LEVEL_CALL,
            RPC_C_IMP_LEVEL_IMPERSONATE,
            None,
            EOAC_NONE,
        )
        .ok()?;
        let results = services
            .ExecQuery(
                &BSTR::from("WQL"),
                &BSTR::from(query),
                WBEM_GENERIC_FLAG_TYPE(WBEM_FLAG_FORWARD_ONLY.0 | WBEM_FLAG_RETURN_IMMEDIATELY.0),
                None::<&IWbemContext>,
            )
            .ok()?;
        let mut points = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(3);
        for _ in 0..800 {
            if Instant::now() >= deadline {
                break;
            }
            let mut rows = [None];
            let mut count = 0;
            if results.Next(250, &mut rows, &mut count).is_err() || count == 0 {
                break;
            }
            let [Some(row)] = rows else { break };
            let mut time = VARIANT::default();
            let mut score = VARIANT::default();
            if row
                .Get(w!("TimeGenerated"), 0, &mut time, None, None)
                .is_ok()
                && row
                    .Get(w!("SystemStabilityIndex"), 0, &mut score, None, None)
                    .is_ok()
                && matches!(score.vt(), VT_R4 | VT_R8)
                && let (Ok(time), Ok(score)) = (BSTR::try_from(&time), f64::try_from(&score))
                && let Some(at_ms) = parse_wmi_time(&time.to_string())
                && (1.0..=10.0).contains(&score)
            {
                points.push(StabilityPoint { at_ms, score });
            }
        }
        Some(points)
    }
}

fn wmi_cutoff(at_ms: u64) -> Option<String> {
    let ticks = at_ms
        .checked_mul(10_000)?
        .checked_add(FILETIME_AT_UNIX_EPOCH)?;
    let time = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let mut clock = SYSTEMTIME::default();
    // SAFETY: The input and output are valid Windows time structures.
    if unsafe { FileTimeToSystemTime(&time, &mut clock) } == 0 {
        return None;
    }
    Some(format!(
        "{:04}{:02}{:02}{:02}{:02}{:02}.000000+000",
        clock.wYear, clock.wMonth, clock.wDay, clock.wHour, clock.wMinute, clock.wSecond,
    ))
}

fn parse_wmi_time(text: &str) -> Option<u64> {
    if text.len() != 25 || !text.is_ascii() || text.as_bytes()[14] != b'.' {
        return None;
    }
    let digits = |start, end| {
        let part: &str = &text[start..end];
        part.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| part.parse::<u16>().ok())
            .flatten()
    };
    digits(18, 21)?;
    let clock = SYSTEMTIME {
        wYear: digits(0, 4)?,
        wMonth: digits(4, 6)?,
        wDay: digits(6, 8)?,
        wHour: digits(8, 10)?,
        wMinute: digits(10, 12)?,
        wSecond: digits(12, 14)?,
        wMilliseconds: digits(15, 18)?,
        wDayOfWeek: 0,
    };
    let mut time = FILETIME::default();
    // SAFETY: Time structures are valid, and Windows validates the calendar fields.
    if unsafe { SystemTimeToFileTime(&clock, &mut time) } == 0 {
        return None;
    }
    let ticks = (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    let timestamp = ticks.checked_sub(FILETIME_AT_UNIX_EPOCH)? / 10_000;
    let offset = u64::from(digits(22, 25)?) * 60_000;
    match text.as_bytes()[21] {
        b'+' => timestamp.checked_sub(offset),
        b'-' => timestamp.checked_add(offset),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reliability_timestamps_honor_utc_offsets() {
        let utc = "20260903100000.125000+000";
        assert_eq!(
            parse_wmi_time(utc),
            parse_wmi_time("20260903123000.125000+150")
        );
        assert_eq!(
            parse_wmi_time(utc),
            parse_wmi_time("20260903083000.125000-090")
        );
        assert!(parse_wmi_time("20260231100000.125000+000").is_none());
        assert_eq!(
            wmi_cutoff(parse_wmi_time(utc).unwrap()).as_deref(),
            Some("20260903100000.000000+000")
        );
    }
}
