mod catalog;
mod sweep;
#[cfg(test)]
mod tests;

use catalog::Category;
use serde::Serialize;
use std::{
    collections::HashSet,
    hash::{BuildHasher, RandomState},
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};
use sweep::Stats;
use windows::{
    Win32::{
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
        UI::{
            Shell::{
                SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND, SHEmptyRecycleBinW,
                SHQUERYRBINFO, SHQueryRecycleBinW, ShellExecuteW,
            },
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    },
    core::{HSTRING, PCWSTR},
};
use windows_sys::Win32::{
    Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
    System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    },
};

type Result<T> = std::result::Result<T, String>;
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
const TTL: Duration = Duration::from_secs(600);

#[derive(Serialize)]
pub(crate) struct CleanPreview {
    token: String,
    items: Vec<Row>,
}

#[derive(Serialize)]
struct Row {
    id: String,
    group: &'static str,
    name: String,
    note: &'static str,
    on: bool,
    admin: bool,
    bytes: u64,
    skipped: u64,
    unreadable: bool,
    running: bool,
    locations: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct CleanResult {
    freed: u64,
    skipped: u64,
    items: Vec<Outcome>,
}

#[derive(Clone, Serialize)]
pub(crate) struct Outcome {
    id: String,
    freed: u64,
    skipped: u64,
}

struct Plan {
    category: Category,
    cutoff: SystemTime,
    keys: Vec<u64>,
    bytes: u64,
    count: u64,
    running: bool,
}

struct Session {
    token: String,
    hash: RandomState,
    created: Instant,
    plans: Vec<Plan>,
}

impl Session {
    fn verify(&self, token: &str) -> Result<()> {
        if self.token != token || self.created.elapsed() > TTL {
            return Err("The cleanup preview expired. Measure again.".into());
        }
        Ok(())
    }

    fn selected(&self, token: &str, ids: &[String], confirmed: bool) -> Result<()> {
        self.verify(token)?;
        if !confirmed || ids.is_empty() || ids.len() > self.plans.len() {
            return Err("Select and confirm the categories to clean.".into());
        }
        let mut unique = HashSet::new();
        for id in ids {
            if !unique.insert(id)
                || !self
                    .plans
                    .iter()
                    .any(|plan| plan.category.id == *id && !plan.running && plan.bytes > 0)
            {
                return Err("Selection unavailable. Measure again before cleaning.".into());
            }
        }
        Ok(())
    }
}

fn running_programs() -> io::Result<HashSet<String>> {
    // SAFETY: The snapshot is owned until enumeration finishes. Size is initialized for Process32FirstW.
    unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let handle = OwnedHandle::from_raw_handle(handle);
        let mut row = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut programs = HashSet::new();
        let mut ok = Process32FirstW(handle.as_raw_handle(), &mut row);
        while ok != 0 {
            let end = row
                .szExeFile
                .iter()
                .position(|v| *v == 0)
                .unwrap_or(row.szExeFile.len());
            programs.insert(String::from_utf16_lossy(&row.szExeFile[..end]).to_ascii_lowercase());
            ok = Process32NextW(handle.as_raw_handle(), &mut row);
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
            return Err(error);
        }
        Ok(programs)
    }
}

fn recycle_bin() -> Option<(u64, u64)> {
    let mut info = SHQUERYRBINFO {
        cbSize: size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: A null root queries all drives and info is an initialized output buffer.
    unsafe { SHQueryRecycleBinW(PCWSTR::null(), &mut info) }.ok()?;
    Some((
        info.i64Size.try_into().ok()?,
        info.i64NumItems.try_into().ok()?,
    ))
}

fn empty_bin(bytes: u64, count: u64) -> Stats {
    let skipped = Stats {
        skipped: count.max(1),
        ..Default::default()
    };
    if count == 0 || recycle_bin() != Some((bytes, count)) {
        return skipped;
    }
    // SAFETY: The Recycle Bin is opt-in. The selected scope is the same all-drives scope shown in preview.
    if unsafe {
        SHEmptyRecycleBinW(
            None,
            PCWSTR::null(),
            SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND,
        )
    }
    .is_err()
    {
        return skipped;
    }
    let Some((remaining, left)) = recycle_bin() else {
        return skipped;
    };
    Stats {
        bytes: bytes.saturating_sub(remaining),
        skipped: left,
        unreadable: false,
    }
}

fn preview() -> (Session, CleanPreview) {
    let hash = RandomState::new();
    let now = SystemTime::now();
    let token = format!("{:016x}", hash.hash_one(now));
    let programs = running_programs().ok();
    let mut plans = Vec::new();
    let mut items = Vec::new();
    for category in catalog::categories() {
        let running = category
            .process
            .is_some_and(|p| programs.as_ref().is_none_or(|set| set.contains(p)));
        let cutoff = if matches!(category.id.as_str(), "temp" | "wintemp") {
            now - Duration::from_secs(86400)
        } else {
            now
        };
        let mut count = 0;
        let mut locations: Vec<_> = category
            .targets
            .iter()
            .map(|t| t.path.display().to_string())
            .collect();
        let (stats, keys) = if category.id == "bin" {
            locations.push("Recycle Bin".into());
            let mut stats = Stats::default();
            if let Some((bytes, total)) = recycle_bin() {
                stats.bytes = bytes;
                count = total;
            } else {
                stats.unreadable = true;
            }
            (stats, Vec::new())
        } else {
            sweep::measure(&category.targets, &hash, cutoff)
        };
        items.push(Row {
            id: category.id.clone(),
            name: category.name.clone(),
            group: category.group,
            note: category.note,
            on: category.on,
            admin: category.group == "System",
            bytes: stats.bytes,
            skipped: stats.skipped,
            unreadable: stats.unreadable,
            running,
            locations,
        });
        plans.push(Plan {
            category,
            cutoff,
            keys: if running { vec![] } else { keys },
            bytes: stats.bytes,
            running,
            count,
        });
    }
    (
        Session {
            token: token.clone(),
            created: Instant::now(),
            hash,
            plans,
        },
        CleanPreview { token, items },
    )
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: Each worker initializes COM before constructing this guard.
        unsafe { CoUninitialize() };
    }
}

async fn worker<T: Send + 'static>(
    work: impl FnOnce(&mut Option<Session>) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = SESSION.lock().map_err(|_| "Cleanup worker unavailable.")?;
        // SAFETY: All shell calls and apartment teardown stay on this blocking worker.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }
            .map_err(|e| e.to_string())?;
        let _apartment = Apartment;
        work(&mut session)
    })
    .await
    .map_err(|_| "Cleanup worker stopped.".to_owned())?
}

#[tauri::command]
pub(crate) async fn clean_preview() -> Result<CleanPreview> {
    worker(|session| {
        *session = None;
        let (next, response) = preview();
        *session = Some(next);
        Ok(response)
    })
    .await
}

#[tauri::command]
pub(crate) async fn clean_selected(
    token: String,
    ids: Vec<String>,
    confirmed: bool,
    on_progress: tauri::ipc::Channel<Outcome>,
) -> Result<CleanResult> {
    worker(move |session| {
        session
            .as_ref()
            .ok_or("Measure before cleaning.")?
            .selected(&token, &ids, confirmed)?;
        let current = session.take().ok_or("Measure before cleaning.")?;
        let mut items = Vec::new();
        for plan in current.plans {
            let category = plan.category;
            if !ids.contains(&category.id) {
                continue;
            }
            let stats = if category.id == "bin" {
                empty_bin(plan.bytes, plan.count)
            } else if category
                .process
                .is_some_and(|exe| running_programs().map_or(true, |set| set.contains(exe)))
            {
                Stats {
                    skipped: plan.keys.len() as u64,
                    ..Default::default()
                }
            } else {
                sweep::clean(&category.targets, &current.hash, plan.cutoff, &plan.keys)
            };
            let outcome = Outcome {
                id: category.id,
                freed: stats.bytes,
                skipped: stats.skipped,
            };
            let _ = on_progress.send(outcome.clone());
            items.push(outcome);
        }
        Ok(CleanResult {
            freed: items.iter().map(|row| row.freed).sum(),
            skipped: items.iter().map(|row| row.skipped).sum(),
            items,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn clean_reveal(token: String, id: String, index: usize) -> Result<()> {
    worker(move |session| {
        let preview = session
            .as_ref()
            .ok_or("Measure before opening a location.")?;
        preview.verify(&token)?;
        let plan = preview
            .plans
            .iter()
            .find(|p| p.category.id == id)
            .ok_or("Invalid location.")?;
        let _pins;
        let path = if id == "bin" && index == 0 {
            HSTRING::from("shell:RecycleBinFolder")
        } else {
            let target = plan
                .category
                .targets
                .get(index)
                .ok_or("Invalid location.")?;
            _pins = sweep::pin_root(target).map_err(|e| e.to_string())?;
            HSTRING::from(target.path.as_path())
        };
        // SAFETY: The path comes from a verified directory in this preview or the Recycle Bin constant.
        let result = unsafe {
            ShellExecuteW(
                None,
                windows::core::w!("open"),
                &path,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize <= 32 {
            return Err("Windows could not open this location.".into());
        }
        Ok(())
    })
    .await
}
