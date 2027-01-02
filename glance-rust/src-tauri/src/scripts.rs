mod routine;
pub(crate) use routine::valid_command;
mod runtime;
use routine::Step;
pub(crate) use runtime::{Language, Run};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{App, AppHandle, Emitter, Manager, WebviewWindow};
use tempfile::NamedTempFile;
use time::OffsetDateTime;
use tokio::sync::Notify;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Schedule {
    Manual,
    Startup,
    Daily { minute: u16 },
    Weekdays { minute: u16 },
    Once { at: i64 },
    Repeat { at: i64, minutes: u32, count: u32 },
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Script {
    id: String,
    name: String,
    code: String,
    #[serde(default)]
    language: Language,
    #[serde(default)]
    database: Option<PathBuf>,
    #[serde(default)]
    directories: Vec<PathBuf>,
    #[serde(default)]
    steps: Option<Vec<Step>>,
    schedule: Schedule,
}

impl Script {
    fn prepare(&self) -> io::Result<Run> {
        if self.steps.is_some() {
            return Err(io::Error::other("Routines cannot run as code."));
        }
        Run::prepare(self.language, &self.code, self.database.as_deref())
    }

    fn validate(&self) -> Result<(), String> {
        if self.id.is_empty()
            || self.id.len() > 64
            || self.name.trim().is_empty()
            || self.name.chars().count() > 80
            || (self.steps.is_none() && self.code.trim().is_empty())
            || self.code.len() > 1024 * 1024
            || self.code.contains('\0')
        {
            return Err("Enter a name and a script up to 1 MiB.".into());
        }
        if let Some(steps) = &self.steps {
            if steps.is_empty()
                || steps.len() > 64
                || !self.code.is_empty()
                || !self.directories.is_empty()
            {
                return Err("Choose 1 to 64 routine steps.".into());
            }
            for step in steps {
                step.validate()?;
            }
        }
        if self.directories.len() > 32
            || self
                .directories
                .iter()
                .any(|dir| !dir.is_absolute() || dir.as_os_str().as_encoded_bytes().contains(&0))
        {
            return Err("Choose up to 32 working folders with absolute paths.".into());
        }
        match self.schedule {
            Schedule::Daily { minute } | Schedule::Weekdays { minute } => minute < 1440,
            Schedule::Once { at } => at > 0,
            Schedule::Repeat { at, minutes, count } => {
                at > 0 && (1..=525600).contains(&minutes) && count <= 10000
            }
            _ => true,
        }
        .then_some(())
        .ok_or_else(|| "Invalid script schedule.".into())
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Entry {
    script: Script,
    runs: u32,
    last: Option<i64>,
}

impl Entry {
    fn due(&self, now: OffsetDateTime, startup: bool) -> bool {
        let stamp = now.unix_timestamp();
        match self.script.schedule {
            Schedule::Manual => false,
            Schedule::Startup => startup,
            Schedule::Once { at } => self.runs == 0 && stamp >= at,
            Schedule::Repeat { at, minutes, count } => {
                (count == 0 || self.runs < count)
                    && stamp
                        >= self
                            .last
                            .map_or(at, |last| last.saturating_add(i64::from(minutes) * 60))
            }
            Schedule::Daily { minute } | Schedule::Weekdays { minute } => {
                let current = u16::from(now.hour()) * 60 + u16::from(now.minute());
                (!matches!(self.script.schedule, Schedule::Weekdays { .. })
                    || now.weekday().number_from_monday() <= 5)
                    && current == minute
                    && self
                        .last
                        .and_then(|ts| OffsetDateTime::from_unix_timestamp(ts).ok())
                        .is_none_or(|last| last.to_offset(now.offset()).date() != now.date())
            }
        }
    }

    fn timed(&self) -> bool {
        match self.script.schedule {
            Schedule::Once { .. } => self.runs == 0,
            Schedule::Repeat { count, .. } => count == 0 || self.runs < count,
            Schedule::Daily { .. } | Schedule::Weekdays { .. } => true,
            _ => false,
        }
    }
}

#[derive(Clone, Serialize)]
struct Report {
    started: i64,
    result: Option<String>,
    warning: bool,
}

#[derive(Serialize)]
pub(crate) struct Library {
    entries: Vec<Entry>,
    reports: HashMap<String, Report>,
    #[serde(skip)]
    path: PathBuf,
}

impl Library {
    fn load(app: &App) -> Result<Self, String> {
        let path = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())?
            .join("scripts.json");
        let entries: Vec<Entry> = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.to_string()),
        };
        for entry in &entries {
            entry.script.validate()?;
        }
        Ok(Self {
            path,
            entries,
            reports: HashMap::new(),
        })
    }

    fn persist(&self) -> io::Result<()> {
        let dir = self.path.parent().unwrap();
        fs::create_dir_all(dir)?;
        let mut file = NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut file, &self.entries)?;
        file.as_file().sync_all()?;
        file.persist(&self.path)?;
        Ok(())
    }

    fn running(&self, id: &str) -> bool {
        self.reports.get(id).is_some_and(|r| r.result.is_none())
    }

    fn code_script(&self, id: &str) -> Result<&Script, String> {
        self.entries
            .iter()
            .map(|e| &e.script)
            .find(|s| s.id == id && s.steps.is_none())
            .ok_or_else(|| "Choose a saved script. Routines cannot run other routines.".into())
    }

    fn start_report(&mut self, id: &str) {
        self.reports.insert(
            id.to_owned(),
            Report {
                started: OffsetDateTime::now_utc().unix_timestamp(),
                result: None,
                warning: false,
            },
        );
    }
}

struct Scripts {
    library: Mutex<Result<Library, String>>,
    wake: Notify,
}

fn access<T>(
    window: &WebviewWindow,
    f: impl FnOnce(&mut Library) -> Result<T, String>,
) -> Result<T, String> {
    if window.label() != "main" {
        return Err("Main window required.".into());
    }
    let state = window.state::<Scripts>();
    let mut store = state.library.lock().map_err(|e| e.to_string())?;
    f(store.as_mut().map_err(|e| e.clone())?)
}

#[tauri::command]
pub(crate) async fn scripts_active(window: WebviewWindow) -> Result<bool, String> {
    access(&window, |lib| {
        Ok(lib.entries.iter().any(|entry| {
            entry.timed()
                || entry.script.schedule == Schedule::Startup
                || lib.running(&entry.script.id)
        }))
    })
}

#[tauri::command]
pub(crate) async fn scripts_list(window: WebviewWindow) -> Result<serde_json::Value, String> {
    let mut data = access(&window, |lib| {
        serde_json::to_value(lib).map_err(|e| e.to_string())
    })?;
    data["spotifyAvailable"] = routine::spotify_available().into();
    Ok(data)
}

fn change(window: &WebviewWindow, id: &str, script: Option<Script>) -> Result<(), String> {
    access(window, |lib| {
        if lib.running(id) {
            return Err("Wait for the current run to finish.".into());
        }
        let previous = lib.entries.clone();
        let pos = lib.entries.iter().position(|e| e.script.id == id);
        if let Some(script) = script {
            script.validate()?;
            if pos.is_some_and(|i| lib.entries[i].script.steps.is_some() != script.steps.is_some())
            {
                return Err("Cannot switch between script and routine.".into());
            }
            if let Some(steps) = &script.steps {
                for step in steps {
                    if let Some(target) = step.script_id() {
                        lib.code_script(target)?;
                    }
                }
            }
            let unchanged = pos.is_some_and(|i| lib.entries[i].script.schedule == script.schedule);
            if !unchanged
                && matches!(script.schedule, Schedule::Once{at} | Schedule::Repeat{at,..} if at <= OffsetDateTime::now_utc().unix_timestamp())
            {
                return Err("Choose a start time in the future.".into());
            }
            let entry = Entry {
                script,
                runs: 0,
                last: None,
            };
            match pos {
                Some(i) if unchanged => lib.entries[i].script = entry.script,
                Some(i) => lib.entries[i] = entry,
                None => lib.entries.push(entry),
            }
        } else if let Some(i) = pos {
            if let Some(owner) = lib.entries.iter().find(|e| {
                e.script
                    .steps
                    .iter()
                    .flatten()
                    .any(|step| step.script_id() == Some(id))
            }) {
                return Err(format!(
                    "Remove this script from “{}” before deleting it.",
                    owner.script.name
                ));
            }
            lib.entries.remove(i);
        }
        if let Err(e) = lib.persist() {
            lib.entries = previous;
            return Err(e.to_string());
        }
        lib.reports.remove(id);
        Ok(())
    })?;
    window.state::<Scripts>().wake.notify_one();
    Ok(())
}

#[tauri::command]
pub(crate) async fn scripts_save(window: WebviewWindow, script: Script) -> Result<(), String> {
    let id = script.id.clone();
    change(&window, &id, Some(script))
}

#[tauri::command]
pub(crate) async fn scripts_delete(window: WebviewWindow, id: String) -> Result<(), String> {
    change(&window, &id, None)
}

#[tauri::command]
pub(crate) async fn scripts_pick(
    window: tauri::Window,
    folder: bool,
    multiple: bool,
) -> Result<Vec<String>, String> {
    if window.label() != "main" {
        return Err("Main window required.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        crate::disk_scan::shell::pick_paths(window, folder, multiple)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn background(mut run: Run, directory: &std::path::Path) -> io::Result<(String, bool)> {
    let (mut output, writer) = io::pipe()?;
    let mut child = run
        .background_command()?
        .creation_flags(CREATE_NO_WINDOW)
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(writer.try_clone()?)
        .stderr(writer)
        .spawn()?;
    let mut bytes = Vec::new();
    output.by_ref().take(32768).read_to_end(&mut bytes)?;
    let extra = io::copy(&mut output, &mut io::sink())?;
    let status = child.wait()?;
    Ok((
        format!(
            "{}\n{}{}",
            status,
            String::from_utf8_lossy(&bytes),
            if extra > 0 { "\n… truncated" } else { "" }
        ),
        !status.success(),
    ))
}

fn launch(app: &AppHandle, lib: &mut Library, script: Script) {
    lib.start_report(&script.id);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        finish_report(&app, &script.id, script.execute(&app));
    });
}

fn finish_report(app: &AppHandle, id: &str, (result, warning): (String, bool)) {
    let state = app.state::<Scripts>();
    if let Ok(mut store) = state.library.lock()
        && let Ok(lib) = store.as_mut()
        && let Some(report) = lib.reports.get_mut(id)
    {
        report.warning = warning;
        report.result = Some(result);
    }
    let _ = app.emit_to("main", "scripts-changed", ());
}

pub(crate) fn terminal_run(window: &WebviewWindow, id: &str) -> Result<Run, String> {
    access(window, |lib| {
        lib.code_script(id)?.prepare().map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub(crate) async fn scripts_run(window: WebviewWindow, id: String) -> Result<(), String> {
    access(&window, |lib| {
        let entry = lib
            .entries
            .iter()
            .find(|e| e.script.id == id)
            .ok_or("Save the script first.")?;
        if lib.running(&id) {
            return Err("Script already running.".into());
        }
        launch(window.app_handle(), lib, entry.script.clone());
        Ok(())
    })
}

pub(crate) fn setup(app: &App, mut startup: bool) {
    app.manage(Scripts {
        library: Mutex::new(Library::load(app)),
        wake: Notify::new(),
    });
    let app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Scripts>();
        loop {
            let timed = {
                let Ok(mut store) = state.library.lock() else {
                    return;
                };
                let Ok(lib) = store.as_mut() else { return };
                let now = OffsetDateTime::now_local().unwrap_or_else(|_| OffsetDateTime::now_utc());
                for i in 0..lib.entries.len() {
                    let entry = &lib.entries[i];
                    if !entry.due(now, startup) || lib.running(&entry.script.id) {
                        continue;
                    }
                    // Commit the trigger before launching so a restart can't replay a one-shot.
                    let old = entry.clone();
                    lib.entries[i].runs = old.runs.saturating_add(1);
                    lib.entries[i].last = Some(now.unix_timestamp());
                    if let Err(error) = lib.persist() {
                        lib.entries[i] = old;
                        eprintln!("Could not record script trigger: {error}");
                        break;
                    }
                    launch(&app, lib, old.script);
                    let _ = app.emit_to("main", "scripts-changed", ());
                }
                lib.entries.iter().any(Entry::timed)
            };
            startup = false;
            if timed {
                let _ = tokio::time::timeout(Duration::from_secs(10), state.wake.notified()).await;
            } else {
                state.wake.notified().await;
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_defaults_to_powershell() {
        let old: Script = serde_json::from_str(
            r#"{"id":"a","name":"legacy","code":"Get-Date","schedule":{"kind":"manual"}}"#,
        )
        .unwrap();
        assert!(old.language == Language::Ps1 && old.database.is_none());
        assert!(
            Run::prepare(
                Language::Sql,
                "SELECT 1",
                Some(std::path::Path::new("missing.db"))
            )
            .is_err()
        );
    }

    #[test]
    #[ignore = "requires installed Python, Bun, AutoHotkey v2 and sqlite3"]
    fn installed_runtimes() {
        use Language::*;
        for (language, code) in [
            (Bat, "@echo off\necho glance-ok"),
            (Cmd, "@echo off\necho glance-ok"),
            (Py, "print('glance-ok')"),
            (Js, "console.log('glance-ok')"),
            (Ts, "const x: string = 'glance-ok'; console.log(x)"),
            (Ahk, r#"FileAppend("glance-ok", "*")"#),
            (Sql, "SELECT 'glance-ok';"),
        ] {
            let run = Run::prepare(language, code, None).unwrap();
            let cli = std::process::Command::new(
                crate::terminal::executable(crate::terminal::Shell::PowerShell)
                    .unwrap()
                    .0,
            )
            .raw_arg(run.terminal_args().unwrap())
            .stdin(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .unwrap();
            assert!(
                String::from_utf8_lossy(&cli.stdout).contains("glance-ok"),
                "{code}: {cli:?}"
            );
            let result = background(run, &std::env::temp_dir()).unwrap().0;
            assert!(
                result.contains("exit code: 0") && result.contains("glance-ok"),
                "{code}: {result}"
            );
        }
    }

    #[test]
    fn triggers_do_not_replay() {
        let now = OffsetDateTime::from_unix_timestamp(86400 + 120).unwrap();
        let mut entry = Entry {
            script: Script {
                id: "a".into(),
                name: "test".into(),
                code: "Get-Date".into(),
                language: Language::Ps1,
                database: None,
                directories: vec![],
                steps: None,
                schedule: Schedule::Once {
                    at: now.unix_timestamp(),
                },
            },
            runs: 0,
            last: None,
        };
        assert!(!entry.due(now - time::Duration::SECOND, false));
        assert!(entry.due(now, false));
        entry.last = Some(now.unix_timestamp());
        entry.runs = 1;
        assert!(!entry.timed() && !entry.due(now, true));
        entry.script.schedule = Schedule::Repeat {
            at: 1,
            minutes: 2,
            count: 2,
        };
        assert!(!entry.due(now, true));
        assert!(entry.due(now + time::Duration::minutes(2), false));
        entry.runs = 2;
        assert!(!entry.timed() && !entry.due(now + time::Duration::DAY, false));
        entry.script.schedule = Schedule::Daily { minute: 2 };
        assert!(!entry.due(now, true));
        assert!(entry.due(now + time::Duration::DAY, false));
        entry.script.schedule = Schedule::Weekdays { minute: 2 };
        assert_eq!(now.weekday(), time::Weekday::Friday);
        assert!(!entry.due(now + time::Duration::DAY, false));
        assert!(entry.due(now + time::Duration::days(3), false));
        entry.script.schedule = Schedule::Startup;
        assert!(!entry.due(now, false) && entry.due(now, true));
    }

    #[test]
    fn runs_hidden_powershell_and_caps_output() {
        let (result, failed) = background(
            Run::prepare(
                Language::Ps1,
                "Write-Output 'glance-run'; 'x' * 40000; exit 7",
                None,
            )
            .unwrap(),
            &std::env::temp_dir(),
        )
        .unwrap();
        assert!(failed);
        assert!(
            result.contains("glance-run")
                && result.contains("exit code: 7")
                && result.ends_with("truncated"),
            "{}",
            &result[..result.len().min(250)]
        );
    }
}
