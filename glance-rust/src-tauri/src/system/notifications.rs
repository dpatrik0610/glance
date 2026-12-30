use super::{devices, memory_status, read_temperatures};
use crate::developer::CloudAlerts;
use crate::{desktop::shortcut::SETTINGS, timers::notify};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{App, AppHandle, Manager, WebviewWindow};
use windows::Foundation::Uri;
use windows::Media::Playback::{MediaPlayer, MediaPlayerAudioCategory};
use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_NODEFAULT};
use windows::core::HSTRING;
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

const KEY: &str = "Notifications";
const COOLDOWN: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
enum Tone {
    #[default]
    Default,
    Chimes,
    Chord,
    Ding,
    Calendar,
    Message,
    Nudge,
    Balloon,
}

impl Tone {
    fn play(self, app: &AppHandle, volume: u8) {
        if volume == 0 {
            return;
        }
        let file = match self {
            Self::Default => None,
            Self::Chimes => Some("chimes.wav"),
            Self::Chord => Some("chord.wav"),
            Self::Ding => Some("ding.wav"),
            Self::Calendar => Some("Windows Notify Calendar.wav"),
            Self::Message => Some("Windows Notify Messaging.wav"),
            Self::Nudge => Some("Windows Message Nudge.wav"),
            Self::Balloon => Some("Windows Balloon.wav"),
        };
        let path = file.and_then(|name| {
            let root = std::env::var_os("SystemRoot")?;
            Some(std::path::PathBuf::from(root).join("Media").join(name))
        });
        if volume < 100 {
            let Some(path) = path.filter(|path| path.is_file()).or_else(default_sound) else {
                return;
            };
            let Ok(url) = url::Url::from_file_path(path) else {
                return;
            };
            if url.host().is_some() {
                return;
            }
            let _ = app.run_on_main_thread(move || {
                if let Err(error) = play_quietly(&url, volume) {
                    eprintln!("Cannot play alert sound: {error}");
                }
            });
            return;
        }
        if let Some(path) = path {
            let path = HSTRING::from(path.as_os_str());
            // SAFETY: PlaySoundW copies the filename before returning in asynchronous mode.
            if unsafe { PlaySoundW(&path, None, SND_FILENAME | SND_ASYNC | SND_NODEFAULT) }
                .as_bool()
            {
                return;
            }
        }
        // SAFETY: MB_OK selects the Windows default sound, also used for missing files.
        unsafe { windows_sys::Win32::System::Diagnostics::Debug::MessageBeep(0) };
    }
}

fn default_sound() -> Option<std::path::PathBuf> {
    let path: String = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"AppEvents\Schemes\Apps\.Default\.Default\.Current")
        .ok()?
        .get_value("")
        .ok()?;
    let path = std::path::PathBuf::from(path);
    path.is_absolute().then_some(path)
}

fn play_quietly(url: &url::Url, volume: u8) -> windows::core::Result<()> {
    let player = MediaPlayer::new()?;
    player.CommandManager()?.SetIsEnabled(false)?;
    player.SetAudioCategory(MediaPlayerAudioCategory::Alerts)?;
    player.SetVolume(f64::from(volume) / 100.)?;
    player.SetUriSource(&Uri::CreateUri(&HSTRING::from(url.as_str()))?)?;
    player.Play()?;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let _ = player.Close();
    });
    Ok(())
}

fn full_volume() -> u8 {
    100
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
pub(crate) struct Preferences {
    enabled: bool,
    sound: bool,
    #[serde(default)]
    tone: Tone,
    #[serde(default = "full_volume")]
    volume: u8,
    cpu: u8,
    gpu: u8,
    memory: u8,
    disk: u8,
    #[serde(default)]
    cloudflare: CloudAlerts,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            enabled: true,
            sound: true,
            tone: Tone::Default,
            volume: full_volume(),
            cpu: 85,
            gpu: 85,
            memory: 90,
            disk: 10,
            cloudflare: CloudAlerts::default(),
        }
    }
}

impl Preferences {
    fn valid(&self) -> bool {
        self.volume <= 100
            && (50..=110).contains(&self.cpu)
            && (50..=110).contains(&self.gpu)
            && (50..=100).contains(&self.memory)
            && (1..=50).contains(&self.disk)
    }
}

pub(crate) fn setup(app: &App) {
    let prefs = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(SETTINGS)
        .and_then(|key| key.get_value::<String, _>(KEY))
        .ok()
        .and_then(|raw| serde_json::from_str::<Preferences>(&raw).ok())
        .filter(Preferences::valid)
        .unwrap_or_default();
    app.manage(Mutex::new(prefs));
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let mut monitor = Monitor::default();
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let prefs = preferences(&handle);
            if !prefs.enabled {
                monitor = Monitor::default();
                continue;
            }
            let app = handle.clone();
            monitor = tauri::async_runtime::spawn_blocking(move || {
                monitor.check(&app, prefs);
                monitor
            })
            .await
            .unwrap_or_default();
        }
    });
}

fn preferences(app: &AppHandle) -> Preferences {
    *app.state::<Mutex<Preferences>>()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn cloud_alerts(app: &AppHandle) -> CloudAlerts {
    preferences(app).cloudflare
}

pub(crate) fn play_sound(app: &AppHandle) {
    let prefs = preferences(app);
    if prefs.sound {
        prefs.tone.play(app, prefs.volume);
    }
}

#[tauri::command]
pub(crate) fn notifications(
    window: WebviewWindow,
    save: Option<Preferences>,
    test: Option<bool>,
) -> Result<Preferences, String> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    let app = window.app_handle();
    if let Some(next) = save {
        if !next.valid() {
            return Err("Invalid notification thresholds".into());
        }
        let state = app.state::<Mutex<Preferences>>();
        let mut current = state
            .lock()
            .map_err(|_| "Notification settings unavailable")?;
        let raw = serde_json::to_string(&next).map_err(|e| e.to_string())?;
        RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(SETTINGS)
            .and_then(|(key, _)| key.set_value(KEY, &raw))
            .map_err(|e| e.to_string())?;
        let preview = next.sound && current.tone != next.tone;
        *current = next;
        drop(current);
        if preview {
            next.tone.play(app, next.volume);
        }
    }
    if test == Some(true) {
        notify(
            app,
            "Glance".into(),
            "Test notification".into(),
            "Settings".into(),
            "settings",
        );
    }
    Ok(preferences(app))
}

#[derive(Default)]
struct Rule {
    streak: u8,
    active: bool,
    last: Option<Instant>,
}

impl Rule {
    // Positive distance means the reading has crossed the threshold.
    fn fires(&mut self, distance: Option<f64>, needed: u8, now: Instant) -> bool {
        let Some(delta) = distance else {
            self.streak = 0;
            return false;
        };
        if delta < 0. {
            self.streak = 0;
            if delta < -5. {
                self.active = false;
            }
            return false;
        }
        self.streak = self.streak.saturating_add(1);
        if self.active
            || self.streak < needed
            || self.last.is_some_and(|t| now.duration_since(t) < COOLDOWN)
        {
            return false;
        }
        self.active = true;
        self.last = Some(now);
        true
    }
}

#[derive(Default)]
struct Monitor {
    limits: Option<Preferences>,
    sensors: [Rule; 3],
    disks: HashMap<String, Rule>,
    next_disk: Option<Instant>,
}

impl Monitor {
    fn check(&mut self, app: &AppHandle, prefs: Preferences) {
        if let Some(old) = self.limits {
            for (index, changed) in [
                old.cpu != prefs.cpu,
                old.gpu != prefs.gpu,
                old.memory != prefs.memory,
            ]
            .into_iter()
            .enumerate()
            {
                if changed {
                    self.sensors[index] = Rule::default();
                }
            }
            if old.disk != prefs.disk {
                self.disks.clear();
                self.next_disk = None;
            }
        }
        self.limits = Some(prefs);
        let now = Instant::now();
        let temps = read_temperatures();
        let memory = memory_status().map(|m| f64::from(m.dwMemoryLoad));
        for (rule, (label, value, limit, unit)) in self.sensors.iter_mut().zip([
            ("CPU temperature", temps.cpu_celsius, prefs.cpu, "°C"),
            ("GPU temperature", temps.gpu_celsius, prefs.gpu, "°C"),
            ("Memory usage", memory, prefs.memory, "%"),
        ]) {
            if rule.fires(value.map(|v| v - f64::from(limit)), 3, now)
                && let Some(v) = value
                && preferences(app) == prefs
            {
                notify(
                    app,
                    label.into(),
                    format!("{v:.0}{unit}"),
                    format!("Limit ≥ {limit}{unit}"),
                    "system",
                );
            }
        }
        if self.next_disk.is_some_and(|next| now < next) {
            return;
        }
        self.next_disk = Some(now + COOLDOWN);
        for volume in devices::volumes()
            .unwrap_or_default()
            .into_iter()
            .filter(|v| !v.removable)
        {
            let free = 100. * volume.free_bytes as f64 / volume.total_bytes as f64;
            if self.disks.entry(volume.drive.clone()).or_default().fires(
                Some(f64::from(prefs.disk) - free),
                1,
                now,
            ) && preferences(app) == prefs
            {
                notify(
                    app,
                    format!("Drive {} · Free space", volume.drive),
                    format!("{free:.1}%"),
                    format!("Limit ≤ {}%", prefs.disk),
                    "disk",
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_settings_keep_mute_and_default_tone() {
        let mut prefs: Preferences = serde_json::from_str(
            r#"{"enabled":true,"sound":false,"cpu":85,"gpu":85,"memory":90,"disk":10}"#,
        )
        .unwrap();
        assert!(!prefs.sound && prefs.tone == Tone::Default);
        assert_eq!(prefs.volume, 100);
        prefs.volume = 101;
        assert!(!prefs.valid());
        prefs.volume = 40;
        prefs.tone = Tone::Chimes;
        let saved = serde_json::to_string(&prefs).unwrap();
        assert!(serde_json::from_str::<Preferences>(&saved).unwrap() == prefs);
    }

    #[test]
    fn requires_consecutive_readings_recovery_and_cooldown() {
        let mut rule = Rule::default();
        let now = Instant::now();
        for v in [Some(1.), None, Some(0.), Some(2.)] {
            assert!(!rule.fires(v, 3, now));
        }
        assert!(rule.fires(Some(1.), 3, now));
        assert!(!rule.fires(Some(-4.), 3, now));
        for _ in 0..3 {
            assert!(!rule.fires(Some(1.), 3, now + COOLDOWN));
        }
        let mut disk = Rule::default();
        assert!(disk.fires(Some(0.), 1, now));
        assert!(!disk.fires(Some(-6.), 1, now));
        assert!(!disk.fires(Some(1.), 1, now));
        assert!(disk.fires(Some(1.), 1, now + COOLDOWN));
    }
}
