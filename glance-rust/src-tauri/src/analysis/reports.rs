use std::{
    collections::{HashMap, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;

use super::events::{Channel, Event, read_events};

const RECENT_LIMIT: usize = 12;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
enum Severity {
    Minor,
    Problem,
    Serious,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    key: String,
    title: String,
    summary: &'static str,
    severity: Severity,
    category: &'static str,
    meaning: &'static str,
    advice: &'static str,
    provider: String,
    event_id: u16,
    channel: Channel,
    record_id: String,
    count: usize,
    first_at_ms: u64,
    last_at_ms: u64,
    recent_at_ms: Vec<u64>,
    timeline_at_ms: Vec<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReportSet {
    reports: Vec<Report>,
    truncated: bool,
    unavailable_channels: Vec<Channel>,
}

pub(super) fn read(span_ms: u64) -> Result<ReportSet, String> {
    let mut events = Vec::new();
    let mut truncated = false;
    let mut unavailable_channels = Vec::new();
    for channel in [Channel::System, Channel::Application] {
        match read_events(channel, span_ms) {
            Ok((mut read, hit_limit)) => {
                truncated |= hit_limit;
                events.append(&mut read);
            }
            Err(_) => unavailable_channels.push(channel),
        }
    }
    if unavailable_channels.len() == 2 {
        return Err("Both Windows event logs are unavailable.".to_owned());
    }
    let cutoff = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map_or(0, |now| (now.as_millis() as u64).saturating_sub(span_ms));
    Ok(ReportSet {
        reports: group(events, cutoff),
        truncated,
        unavailable_channels,
    })
}

fn group(mut events: Vec<Event>, cutoff: u64) -> Vec<Report> {
    // Error Reporting often logs several attempts to send the same report. Keep its first
    // recorded occurrence, even if a later send attempt is the event opened for details.
    let mut original_times: HashMap<String, u64> = HashMap::new();
    for event in &events {
        if let Some(id) = &event.wer_id {
            original_times
                .entry(id.clone())
                .and_modify(|at| *at = (*at).min(event.at_ms))
                .or_insert(event.at_ms);
        }
    }
    for event in &mut events {
        if let Some(at) = event.wer_id.as_ref().and_then(|id| original_times.get(id)) {
            event.at_ms = *at;
        }
    }
    events.retain(|event| event.at_ms >= cutoff);
    events.sort_unstable_by_key(|event| {
        (
            std::cmp::Reverse(event.at_ms),
            std::cmp::Reverse(event.record),
        )
    });
    let mut seen = HashSet::new();
    let mut groups = HashMap::<String, Report>::new();
    for event in events {
        if let Some(id) = &event.wer_id
            && !seen.insert(id.clone())
        {
            continue;
        }
        let Some((title, summary, category, known_severity)) = classify(&event) else {
            continue;
        };
        let severity = known_severity.unwrap_or(if event.level == 1 {
            Severity::Serious
        } else {
            category.severity
        });
        let fallback = format!("{} · event {}", event.provider, event.id);
        let (key, title) = if let Some(title) = title {
            (format!("{}:{}", category.name, title.to_lowercase()), title)
        } else {
            (
                format!(
                    "{}:{}:{}",
                    event.channel.name(),
                    event.provider.to_lowercase(),
                    event.id
                ),
                fallback,
            )
        };
        if let Some(report) = groups.get_mut(&key) {
            report.severity = report.severity.max(severity);
            if report.first_at_ms.saturating_sub(event.at_ms) >= 10_000 {
                report.first_at_ms = event.at_ms;
                report.count += 1;
                report.timeline_at_ms.push(event.at_ms);
                if report.recent_at_ms.len() < RECENT_LIMIT {
                    report.recent_at_ms.push(event.at_ms);
                }
            }
        } else {
            groups.insert(
                key.clone(),
                Report {
                    key,
                    title,
                    summary: summary.unwrap_or(category.summary),
                    severity,
                    category: category.name,
                    meaning: category.meaning,
                    advice: category.advice,
                    provider: event.provider,
                    event_id: event.id,
                    channel: event.channel,
                    record_id: event.record.to_string(),
                    count: 1,
                    first_at_ms: event.at_ms,
                    last_at_ms: event.at_ms,
                    recent_at_ms: vec![event.at_ms],
                    timeline_at_ms: vec![event.at_ms],
                },
            );
        }
    }
    let mut reports: Vec<_> = groups.into_values().collect();
    reports.sort_unstable_by(|a, b| {
        b.severity
            .cmp(&a.severity)
            .then_with(|| b.last_at_ms.cmp(&a.last_at_ms))
            .then_with(|| a.title.cmp(&b.title))
            .then_with(|| a.key.cmp(&b.key))
    });
    reports
}

#[derive(Clone, Copy)]
struct Category {
    name: &'static str,
    summary: &'static str,
    severity: Severity,
    meaning: &'static str,
    advice: &'static str,
}

const STORAGE: Category = Category {
    name: "Storage",
    summary: "A drive or file system problem",
    severity: Severity::Problem,
    meaning: "A drive or its file system had trouble reading or writing. Repeated errors can cause freezes or indicate a failing drive.",
    advice: "Back up important data and check the drive’s health and connection.",
};
const GRAPHICS: Category = Category {
    name: "Graphics",
    summary: "A graphics driver problem",
    severity: Severity::Problem,
    meaning: "Windows recorded trouble in the graphics driver. This can cause stutters, black screens or application crashes.",
    advice: "Check for a graphics driver update. If it repeats under load, check the GPU temperature and return the GPU to its default clock settings.",
};
const HARDWARE: Category = Category {
    name: "Hardware",
    summary: "A device or firmware problem",
    severity: Severity::Problem,
    meaning: "A device, its driver or its firmware reported trouble.",
    advice: "Check for device driver and firmware updates. If errors recur, test the affected hardware at its default settings.",
};
const POWER: Category = Category {
    name: "Startup & power",
    summary: "A startup, shutdown or power problem",
    severity: Severity::Problem,
    meaning: "Windows recorded a problem starting, shutting down or providing power to a component.",
    advice: "Compare reports near the same time. If shutdowns recur, check temperatures and power stability.",
};
const APPS: Category = Category {
    name: "Apps",
    summary: "An application problem",
    severity: Severity::Problem,
    meaning: "An application crashed, hung or failed to start.",
    advice: "Update the affected application. If the problem recurs, send its developer the Windows event details.",
};
const SERVICES: Category = Category {
    name: "Services",
    summary: "A background service problem",
    severity: Severity::Problem,
    meaning: "A Windows service or an application’s background service failed or stopped.",
    advice: "Check the service named in the event details and update the application or driver it belongs to.",
};
const UPDATES: Category = Category {
    name: "Updates & apps",
    summary: "An update or app install problem",
    severity: Severity::Problem,
    meaning: "Windows could not install or configure an update or application.",
    advice: "Check Windows Update or the affected installer. The event details may include an error code.",
};
const NETWORK: Category = Category {
    name: "Network",
    summary: "A network or adapter problem",
    severity: Severity::Problem,
    meaning: "Windows recorded trouble with a network connection or driver.",
    advice: "Check the network adapter and connection. If it recurs, check for a driver update.",
};
const SECURITY: Category = Category {
    name: "Security",
    summary: "A security component logged a problem",
    severity: Severity::Minor,
    meaning: "A Windows component responsible for sign-in, encryption or protection reported an error.",
    advice: "If something stopped working at this time, check the details and the Windows Security status.",
};
const BACKGROUND: Category = Category {
    name: "Background",
    summary: "A background component logged a problem",
    severity: Severity::Minor,
    meaning: "A background Windows component reported an issue. Some events are routine and never affect a running application.",
    advice: "Check for related events if a service or feature failed at the same time.",
};
const WINDOWS: Category = Category {
    name: "Windows",
    summary: "A Windows component problem",
    severity: Severity::Problem,
    meaning: "A Windows system component reported an error.",
    advice: "See the Windows details and look for related reports from the same time.",
};
const REPORTS: Category = Category {
    name: "Problem reports",
    summary: "Windows filed a problem report",
    severity: Severity::Minor,
    meaning: "Windows Error Reporting recorded diagnostic information about an application or device.",
    advice: "Review related events if an application or Windows feature failed at this time.",
};

type Classification = (
    Option<String>,
    Option<&'static str>,
    Category,
    Option<Severity>,
);

fn classify(event: &Event) -> Option<Classification> {
    use Severity::{Minor, Problem, Serious};
    let title = |text: &'static str, summary, category, severity| {
        (
            Some(text.to_owned()),
            Some(summary),
            category,
            Some(severity),
        )
    };
    let named = |text: String, summary, category, severity| {
        (Some(text), Some(summary), category, Some(severity))
    };
    let subject = event
        .subject
        .as_deref()
        .map(str::trim)
        .filter(|subject| !subject.is_empty());
    let initials = |suffix, fallback| {
        subject.and_then(|name| name.lines().next()).map_or_else(
            || format!("{fallback}{suffix}"),
            |name| format!("{name}{suffix}"),
        )
    };

    Some(match (event.provider.as_str(), event.id) {
        ("EventLog", 6008) => return None,
        ("Application Error", 1000) => named(
            initials(" crashed", "An app"),
            "The app closed unexpectedly",
            APPS,
            Problem,
        ),
        (".NET Runtime", 1026) => {
            let app = subject
                .and_then(|text| {
                    text.lines()
                        .find_map(|line| line.strip_prefix("Application: "))
                })
                .unwrap_or("A .NET app");
            named(
                format!("{app} crashed"),
                "A .NET app closed unexpectedly",
                APPS,
                Problem,
            )
        }
        ("Application Error", 1005) => title(
            "An app could not read its files",
            "A drive read failed",
            STORAGE,
            Problem,
        ),
        ("Application Hang", 1002) => named(
            initials(" froze", "An app"),
            "The app stopped responding",
            APPS,
            Problem,
        ),
        ("Microsoft-Windows-Kernel-Power", 41) => title(
            "Unexpected shutdown",
            "Windows restarted without shutting down",
            POWER,
            Serious,
        ),
        ("Microsoft-Windows-WER-SystemErrorReporting", 1001) => title(
            "Blue screen",
            "Windows crashed and restarted",
            POWER,
            Serious,
        ),
        ("Microsoft-Windows-Resource-Exhaustion-Detector", _) => title(
            "Ran low on memory",
            "Windows reported low virtual memory",
            Category {
                name: "Memory",
                meaning: "Windows was running out of memory and could slow down or close applications.",
                advice: "Check memory-heavy apps and confirm Windows can manage the page file.",
                ..HARDWARE
            },
            Serious,
        ),
        ("Display", 4101) | ("nvlddmkm", 153) => title(
            "Graphics driver reset",
            "The display driver stopped responding and recovered",
            GRAPHICS,
            Problem,
        ),
        ("disk", 7 | 11 | 15 | 51 | 52 | 153 | 154) => {
            let disk = subject
                .and_then(disk_name)
                .unwrap_or_else(|| "A drive".to_owned());
            let (action, summary, severity) = match event.id {
                7 => ("has bad sectors", "The drive has damaged areas", Serious),
                11 => (
                    "reported a controller error",
                    "The drive’s connection failed",
                    Serious,
                ),
                15 => ("was unavailable", "The drive was not ready", Problem),
                51 => (
                    "reported a paging error",
                    "A read or write failed during paging",
                    Serious,
                ),
                52 => (
                    "is predicted to fail",
                    "Drive diagnostics warned of failure",
                    Serious,
                ),
                153 => (
                    "retried a read or write",
                    "A storage request needed another attempt",
                    Serious,
                ),
                _ => (
                    "reported a hardware error",
                    "The drive reported a failure",
                    Serious,
                ),
            };
            named(format!("{disk} {action}"), summary, STORAGE, severity)
        }
        ("stornvme" | "storahci" | "storport", 129) => title(
            "Storage controller reset",
            "A drive stopped answering",
            STORAGE,
            Serious,
        ),
        ("stornvme", 11) | ("iaStorA" | "iaStorAC" | "iaStorAVC" | "iaStorV" | "iaStorVD", 9) => {
            title(
                "Storage controller timeout",
                "A drive stopped answering",
                STORAGE,
                Serious,
            )
        }
        ("Ntfs" | "Microsoft-Windows-Ntfs", 55 | 98) => title(
            "File system corruption",
            "A drive’s file system is damaged",
            STORAGE,
            Serious,
        ),
        ("Ntfs" | "Microsoft-Windows-Ntfs", 50 | 57 | 140) => title(
            "Windows could not write to a drive",
            "A storage write failed",
            STORAGE,
            Serious,
        ),
        ("Ntfs" | "Microsoft-Windows-Ntfs", 137) => title(
            "File system log error",
            "Windows could not update a drive’s change log",
            STORAGE,
            Problem,
        ),
        ("Volsnap", 36) => title(
            "Restore points were dropped",
            "Shadow copy storage ran out",
            STORAGE,
            Problem,
        ),
        ("nvlddmkm", 13 | 14) => title(
            "NVIDIA driver error",
            "The graphics driver reported an error",
            GRAPHICS,
            Problem,
        ),
        ("Microsoft-Windows-WHEA-Logger", 1 | 18 | 20) => title(
            "Fatal hardware error",
            "Hardware reported an uncorrectable error",
            HARDWARE,
            Serious,
        ),
        ("Microsoft-Windows-WHEA-Logger", 17) => title(
            "PCIe connection error",
            "A PCI Express device’s connection reported errors",
            HARDWARE,
            Problem,
        ),
        ("Microsoft-Windows-WHEA-Logger", 19) => title(
            "CPU corrected an error",
            "The processor corrected an internal error",
            HARDWARE,
            Problem,
        ),
        ("Microsoft-Windows-WHEA-Logger", 46 | 47) => title(
            "Memory hardware error",
            "Windows recorded a memory error",
            HARDWARE,
            Problem,
        ),
        ("Microsoft-Windows-MemoryDiagnostics-Results", 1102 | 1202) => title(
            "Memory test found errors",
            "Windows Memory Diagnostic found bad memory",
            HARDWARE,
            Serious,
        ),
        ("Microsoft-Windows-Kernel-Processor-Power", 37) => title(
            "CPU slowed by firmware",
            "Firmware limited the CPU’s speed",
            POWER,
            Problem,
        ),
        ("Service Control Manager", 7043) => named(
            initials(" slowed shutdown", "A service"),
            "A service took too long to stop",
            SERVICES,
            Problem,
        ),
        ("Service Control Manager", 7000 | 7009 | 7011) => named(
            initials(" did not start", "A service"),
            "A background service failed or timed out",
            SERVICES,
            Problem,
        ),
        ("Service Control Manager", 7023 | 7024 | 7031 | 7034) => named(
            initials(" stopped unexpectedly", "A service"),
            "A background service failed",
            SERVICES,
            Problem,
        ),
        ("Service Control Manager", 7026) => title(
            "A boot driver did not load",
            "A driver failed during startup",
            SERVICES,
            Problem,
        ),
        ("Microsoft-Windows-Kernel-PnP", 219) => title(
            "A device driver did not load",
            "A device may stop working",
            HARDWARE,
            Problem,
        ),
        ("Tcpip", 4199) => title(
            "IP address conflict",
            "Another device has the same IP address",
            NETWORK,
            Problem,
        ),
        (provider, 5002 | 6062) if provider.starts_with("Netwtw") => title(
            "Wi-Fi adapter reset",
            "The Intel Wi-Fi driver restarted",
            NETWORK,
            Problem,
        ),
        ("Microsoft-Windows-WindowsUpdateClient", 20) => title(
            "Windows update failed",
            "An update could not be installed",
            UPDATES,
            Problem,
        ),
        ("MsiInstaller", 11708) => title(
            "An app install failed",
            "Windows Installer rolled back the installation",
            UPDATES,
            Minor,
        ),
        ("SideBySide", 33) => title(
            "An app could not start",
            "An application component was missing or incompatible",
            APPS,
            Problem,
        ),
        ("Windows Error Reporting", 1001) => return classify_wer(event),
        _ => (None, None, category(event), None),
    })
}

fn classify_wer(event: &Event) -> Option<Classification> {
    let kind = event.wer_kind.as_deref().unwrap_or("");
    if matches!(
        kind,
        "APPCRASH" | "CLR20r3" | "BlueScreen" | "BEX" | "BEX64" | "MoBEX"
    ) || kind.starts_with("AppHang")
        || kind.starts_with("MoApp")
    {
        return None;
    }
    let code = event.subject.as_deref().unwrap_or("");
    let (title, summary, category, severity) = match kind {
        "LiveKernelEvent" => match code.to_ascii_lowercase().as_str() {
            "141" | "117" | "193" => (
                "Graphics card stopped responding".to_owned(),
                "Windows reset the graphics driver and recovered",
                GRAPHICS,
                Severity::Problem,
            ),
            "124" => (
                "Hardware error captured".to_owned(),
                "Hardware reported an error while Windows continued running",
                HARDWARE,
                Severity::Serious,
            ),
            "144" => (
                "USB controller stopped responding".to_owned(),
                "Windows recovered a USB device or controller",
                HARDWARE,
                Severity::Problem,
            ),
            "1a1" => (
                "Windows interface froze".to_owned(),
                "Windows captured a desktop freeze",
                GRAPHICS,
                Severity::Problem,
            ),
            "ab" => (
                "Memory remained in use at sign-out".to_owned(),
                "A driver or app did not release its memory",
                HARDWARE,
                Severity::Minor,
            ),
            "" => (
                "A device stopped responding".to_owned(),
                "Windows captured a driver problem",
                HARDWARE,
                Severity::Problem,
            ),
            _ => (
                format!("A device stopped responding (code {code})"),
                "Windows captured a driver problem",
                HARDWARE,
                Severity::Problem,
            ),
        },
        "InPageError" => (
            "Windows could not read data from a drive".to_owned(),
            "Windows failed to load data it needed",
            STORAGE,
            Severity::Serious,
        ),
        _ if kind.starts_with("RADAR_PRE_LEAK") && !code.is_empty() => (
            format!("{code} kept using more memory"),
            "Windows detected a possible memory leak",
            REPORTS,
            Severity::Minor,
        ),
        "" => return Some((None, None, REPORTS, None)),
        _ => (
            format!("Problem report: {kind}"),
            "Filed by Windows Error Reporting",
            REPORTS,
            Severity::Minor,
        ),
    };
    Some((Some(title), Some(summary), category, Some(severity)))
}

fn category(event: &Event) -> Category {
    let provider = event.provider.to_ascii_lowercase();
    let has = |parts: &[&str]| parts.iter().any(|part| provider.contains(part));
    if has(&[
        "disk", "stor", "nvme", "ntfs", "volmgr", "volsnap", "partmgr", "chkdsk", "fastfat",
        "exfat",
    ]) {
        STORAGE
    } else if has(&[
        "display", "nvlddmkm", "amdkmdag", "amdwddmg", "igfx", "dxg", "graphics",
    ]) {
        GRAPHICS
    } else if has(&[
        "whea",
        "acpi",
        "processor",
        "kernel-pnp",
        "usb",
        "bluetooth",
    ]) {
        HARDWARE
    } else if has(&[
        "kernel-power",
        "kernel-boot",
        "kernel-general",
        "winre",
        "wininit",
        "winlogon",
        "bugcheck",
    ]) {
        POWER
    } else if has(&["service control manager"]) {
        SERVICES
    } else if has(&["windowsupdate", "servicing", "store", "appx", "appmodel"]) {
        UPDATES
    } else if has(&[
        "tcpip", "dns", "dhcp", "netbt", "ndis", "wlan", "netwtw", "network",
    ]) {
        NETWORK
    } else if has(&[
        "schannel",
        "firewall",
        "defender",
        "security",
        "kerberos",
        "audit",
        "certificateservices",
    ]) {
        SECURITY
    } else if has(&[
        "application error",
        "application hang",
        ".net runtime",
        "sidebyside",
        "msiinstaller",
    ]) {
        APPS
    } else if has(&[
        "distributedcom",
        "perflib",
        "user profiles",
        "winmgmt",
        "wmi",
        "eventsystem",
        "time-service",
    ]) {
        BACKGROUND
    } else if event.channel == Channel::Application {
        Category {
            summary: "An application logged an error",
            severity: Severity::Minor,
            meaning: "An application reported trouble. Check for related events if it stopped working.",
            ..APPS
        }
    } else {
        WINDOWS
    }
}

fn disk_name(path: &str) -> Option<String> {
    let (_, part) = path.split_once("Harddisk")?;
    let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
    (!digits.is_empty()).then(|| format!("Disk {digits}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(at_ms: u64) -> Event {
        Event {
            provider: "Application Error".to_owned(),
            id: 1000,
            level: 2,
            channel: Channel::Application,
            record: at_ms,
            at_ms,
            subject: Some("example.exe".to_owned()),
            wer_id: None,
            wer_kind: None,
        }
    }

    #[test]
    fn groups_incidents_and_keeps_latest_record_for_details() {
        let events = vec![event(4_000), event(30_000), event(27_000), event(16_000)];
        let grouped = group(events, 0);
        assert_eq!(grouped.len(), 1);
        assert_eq!(grouped[0].title, "example.exe crashed");
        assert_eq!(grouped[0].record_id, "30000");
        assert_eq!(grouped[0].count, 3);
        assert_eq!(grouped[0].recent_at_ms, [30_000, 16_000, 4_000]);
    }

    #[test]
    fn queued_wer_attempts_count_once_at_first_recorded_time() {
        let make = |at_ms| Event {
            provider: "Windows Error Reporting".to_owned(),
            id: 1001,
            subject: Some("141".to_owned()),
            wer_id: Some("report-id".to_owned()),
            wer_kind: Some("LiveKernelEvent".to_owned()),
            ..event(at_ms)
        };
        let grouped = group(vec![make(45_000), make(70_000), make(25_000)], 0);
        assert_eq!(grouped[0].count, 1);
        assert_eq!(grouped[0].last_at_ms, 25_000);
        assert_eq!(grouped[0].record_id, "70000");
        assert!(group(vec![make(45_000), make(70_000), make(25_000)], 26_000).is_empty());
    }
}
