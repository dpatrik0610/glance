use crate::money::MoneyData;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, io, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{App, AppHandle, Manager, WebviewWindow};
use time::{Date, Month};
use tokio::sync::Notify;
use windows_sys::Win32::{Foundation::SYSTEMTIME, System::SystemInformation::GetLocalTime};

#[derive(Default, Deserialize, Serialize)]
struct Reminders {
    disabled: bool,
    sent: HashMap<String, String>,
    #[serde(skip)]
    pending: Vec<Reminder>,
}

struct Reminder {
    id: String,
    due: String,
    name: String,
    amount: String,
}

struct Schedule {
    path: PathBuf,
    state: Mutex<Reminders>,
    wake: Notify,
}

impl Schedule {
    fn save(&self, state: &Reminders) -> io::Result<()> {
        let dir = self
            .path
            .parent()
            .ok_or_else(|| io::Error::other("Missing data directory"))?;
        fs::create_dir_all(dir)?;
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut file, state)?;
        file.persist(&self.path)?;
        Ok(())
    }
}

pub(crate) fn setup(app: &App) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let path = dir.join("bill-reminders.json");
    let state = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| Reminders {
            disabled: true,
            ..Default::default()
        }),
        Err(error) => Reminders {
            disabled: error.kind() != io::ErrorKind::NotFound,
            ..Default::default()
        },
    };
    let enabled = !state.disabled;
    app.manage(Schedule {
        path,
        state: Mutex::new(state),
        wake: Notify::new(),
    });
    if enabled {
        let handle = app.handle().clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = crate::money::schedule_reminders(&handle) {
                eprintln!("{error}");
            }
        });
    }
    tauri::async_runtime::spawn(run(app.handle().clone()));
}

pub(crate) fn update(app: &AppHandle, data: &MoneyData) {
    let Some(schedule) = app.try_state::<Schedule>() else {
        return;
    };
    let mut state = schedule.state.lock().unwrap_or_else(|e| e.into_inner());
    state.pending.clear();
    if state.disabled {
        return;
    }
    let ids: std::collections::HashSet<_> = data.bills.iter().map(|b| &b.id).collect();
    state.sent.retain(|id, _| ids.contains(id));
    for bill in &data.bills {
        if bill.remind
            && bill.reminded.as_ref() != Some(&bill.due)
            && state.sent.get(&bill.id) != Some(&bill.due)
        {
            state.pending.push(Reminder {
                id: bill.id.clone(),
                due: bill.due.clone(),
                name: bill.name.clone(),
                amount: format!("{} {}", bill.amount, bill.currency),
            });
        }
    }
    schedule.wake.notify_one();
}

#[tauri::command]
pub(crate) async fn bill_reminders(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can change reminders.".into());
    }
    let app = window.app_handle();
    let schedule = app.try_state::<Schedule>().ok_or("Reminders unavailable")?;
    {
        let mut state = schedule.state.lock().map_err(|e| e.to_string())?;
        if enabled != state.disabled {
            return Ok(());
        }
        state.disabled = !enabled;
        if let Err(error) = schedule.save(&state) {
            state.disabled = enabled;
            return Err(error.to_string());
        }
    }
    if enabled {
        crate::money::schedule_reminders(app)?;
    } else {
        schedule.wake.notify_one();
    }
    Ok(())
}

fn cutoff(today: Date, hour: u16) -> String {
    if hour >= 9 {
        today.next_day().unwrap_or(today)
    } else {
        today
    }
    .to_string()
}

fn check(app: &AppHandle, schedule: &Schedule) -> bool {
    let mut state = schedule.state.lock().unwrap_or_else(|e| e.into_inner());
    if state.disabled || state.pending.is_empty() {
        return false;
    }
    let mut now = SYSTEMTIME::default();
    // SAFETY: GetLocalTime writes a single SYSTEMTIME into valid stack storage.
    unsafe { GetLocalTime(&mut now) };
    let Ok(month) = Month::try_from(now.wMonth as u8) else {
        return true;
    };
    let Ok(today) = Date::from_calendar_date(now.wYear.into(), month, now.wDay as u8) else {
        return true;
    };
    let through = cutoff(today, now.wHour);
    let mut changed = false;
    let Reminders { pending, sent, .. } = &mut *state;
    pending.retain(|bill| {
        if bill.due > through {
            return true;
        }
        crate::timers::notify(
            app,
            format!("Bill · Due {}", bill.due),
            bill.name.clone(),
            bill.amount.clone(),
            "bills",
        );
        sent.insert(bill.id.clone(), bill.due.clone());
        changed = true;
        false
    });
    if changed && let Err(error) = schedule.save(&state) {
        eprintln!("Could not record bill reminders: {error}");
    }
    !state.pending.is_empty()
}

async fn run(app: AppHandle) {
    let schedule = app.state::<Schedule>();
    loop {
        if check(&app, &schedule) {
            let _ = tokio::time::timeout(Duration::from_secs(60), schedule.wake.notified()).await;
        } else {
            schedule.wake.notified().await;
        }
    }
}

#[test]
fn day_before_at_nine_local_time() {
    let today = Date::from_calendar_date(2027, Month::February, 28).unwrap();
    assert_eq!(cutoff(today, 8), "2027-02-28");
    assert_eq!(cutoff(today, 9), "2027-03-01");
}
