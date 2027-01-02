use super::{Sampler, processes::retain_history_leaders};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{App, AppHandle, Emitter, Manager, State};
use tokio::sync::watch;

const HOUR: u64 = 3_600_000;
const RETENTION: u64 = 30 * 24 * HOUR;

pub(crate) struct Recorder {
    directory: Mutex<PathBuf>,
    enabled: watch::Sender<bool>,
}

pub(crate) fn setup(app: &App) -> tauri::Result<()> {
    let dir = app.path().app_local_data_dir()?.join("usage");
    let (enabled, receiver) = watch::channel(dir.join("enabled").is_file());
    app.manage(Recorder {
        directory: Mutex::new(dir),
        enabled,
    });
    tauri::async_runtime::spawn(record(app.handle().clone(), receiver));
    Ok(())
}

#[tauri::command]
pub(crate) fn set_usage_recording(state: State<'_, Recorder>, enabled: bool) -> Result<(), String> {
    let dir = state.directory.lock().map_err(|_| "Recorder unavailable")?;
    state.enabled.send_if_modified(|current| {
        let changed = *current != enabled;
        *current = enabled;
        changed
    });
    let marker = dir.join("enabled");
    if enabled {
        fs::create_dir_all(&*dir).and_then(|_| fs::write(marker, b""))
    } else {
        match fs::remove_file(marker) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }
    .map_err(|e| e.to_string())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn sample_usage() -> super::Snapshot {
    let mut sampler = Sampler {
        skip_volumes: true,
        ..Sampler::default()
    };
    sampler.sample(true, false, true);
    std::thread::sleep(Duration::from_secs(1));
    let mut snapshot = sampler.sample(false, false, true);
    if let Some(groups) = &mut snapshot.processes {
        retain_history_leaders(groups);
    }
    snapshot
}

async fn record(app: AppHandle, mut enabled: watch::Receiver<bool>) {
    while enabled.wait_for(|on| *on).await.is_ok() {
        let handle = app.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let snapshot = sample_usage();
            let state = handle.state::<Recorder>();
            let dir = state
                .directory
                .lock()
                .map_err(|_| io::Error::other("Recorder unavailable"))?;
            if !*state.enabled.borrow() {
                return Ok(());
            }
            let at = now_ms() / 60_000 * 60_000;
            append(&dir, at, &serde_json::to_string(&(at, snapshot))?)
        })
        .await;
        let failed = !matches!(result, Ok(Ok(())));
        let _ = app.emit_to("main", "usage-recorded", failed);
        let delay = if failed {
            10_000
        } else {
            60_000 - now_ms() % 60_000
        };
        if let Ok(Err(_)) =
            tokio::time::timeout(Duration::from_millis(delay), enabled.changed()).await
        {
            break;
        }
    }
}

fn hours(dir: &Path, now: u64) -> io::Result<Vec<u64>> {
    let mut hours = Vec::new();
    if !dir.try_exists()? {
        return Ok(hours);
    }
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().is_none_or(|ext| ext != "jsonl") {
            continue;
        }
        let Some(hour) = path
            .file_stem()
            .and_then(|s| s.to_str()?.parse::<u64>().ok())
        else {
            continue;
        };
        if hour < now.saturating_sub(RETENTION) / HOUR {
            fs::remove_file(path)?;
        } else {
            hours.push(hour);
        }
    }
    Ok(hours)
}

fn append(dir: &Path, at: u64, row: &str) -> io::Result<()> {
    let path = dir.join(format!("{}.jsonl", at / HOUR));
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    if path.try_exists()? {
        io::copy(&mut fs::File::open(&path)?, &mut temp)?;
    } else {
        hours(dir, at)?;
    }
    writeln!(temp, "{row}")?;
    temp.persist(path)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn pending_usage(
    state: State<'_, Recorder>,
    saved: Option<(u64, u64)>,
) -> Result<Option<(u64, String)>, String> {
    let dir = state.directory.lock().map_err(|_| "Recorder unavailable")?;
    pending(&dir, saved, now_ms()).map_err(|e| e.to_string())
}

fn pending(dir: &Path, saved: Option<(u64, u64)>, now: u64) -> io::Result<Option<(u64, String)>> {
    // Acknowledge only after IndexedDB commits, and never discard a concurrent append.
    if let Some((hour, size)) = saved {
        let path = dir.join(format!("{hour}.jsonl"));
        if path.try_exists()? && path.metadata()?.len() == size {
            fs::remove_file(path)?;
        }
    }
    let Some(hour) = hours(dir, now)?.into_iter().min() else {
        return Ok(None);
    };
    Ok(Some((
        hour,
        fs::read_to_string(dir.join(format!("{hour}.jsonl")))?,
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_sample_has_rates_and_only_leading_processes() {
        let snapshot = sample_usage();
        assert!(snapshot.volumes.is_none());
        assert!(snapshot.total_bytes.is_some());
        if snapshot
            .logical_processors
            .is_some_and(|count| count.get() <= 64)
        {
            assert!(snapshot.cpu_percent.is_some());
        }
        let groups = snapshot.processes.as_ref().unwrap();
        assert!((1..=20).contains(&groups.len()));
        let dir = tempfile::tempdir().unwrap();
        let row = serde_json::to_string(&(HOUR, snapshot)).unwrap();
        append(dir.path(), HOUR, &row).unwrap();
        let (_, data) = pending(dir.path(), None, HOUR).unwrap().unwrap();
        let (at, stored): (u64, serde_json::Value) = serde_json::from_str(&data).unwrap();
        assert_eq!(at, HOUR);
        assert!(stored["processes"][0]["workingSetBytes"].is_number());
    }

    #[test]
    fn pending_readings_survive_retries_and_concurrent_appends() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        append(path, HOUR, "first").unwrap();
        let batch = pending(path, None, HOUR).unwrap().unwrap();
        append(path, HOUR + 60_000, "second").unwrap();
        let updated = pending(path, Some((batch.0, batch.1.len() as u64)), HOUR)
            .unwrap()
            .unwrap();
        assert_eq!(updated.1, "first\nsecond\n");
        assert_eq!(
            pending(path, Some((updated.0, updated.1.len() as u64)), HOUR).unwrap(),
            None
        );
    }

    #[test]
    fn unopened_tray_history_expires() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), HOUR, "old").unwrap();
        append(dir.path(), RETENTION + 2 * HOUR, "new").unwrap();
        assert_eq!(
            pending(dir.path(), None, RETENTION + 2 * HOUR)
                .unwrap()
                .unwrap()
                .1,
            "new\n"
        );
    }
}
