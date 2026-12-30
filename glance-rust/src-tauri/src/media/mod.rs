mod mixer;

use serde::{Deserialize, Serialize};
use std::sync::{
    Mutex,
    mpsc::{self, Sender},
};
use tauri::{State, ipc::Channel};
use windows::{
    Foundation::TypedEventHandler,
    Media::{
        Control::{
            GlobalSystemMediaTransportControlsSession as Session,
            GlobalSystemMediaTransportControlsSessionManager as Manager,
            GlobalSystemMediaTransportControlsSessionMediaProperties as Properties,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
        },
        MediaPlaybackAutoRepeatMode as Repeat,
    },
    Security::Cryptography::CryptographicBuffer,
    Storage::Streams::{Buffer, InputStreamOptions},
    Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
    core::Result,
};

#[derive(Default)]
pub struct Watch {
    main: Subscription,
    island: Subscription,
    lyrics: Subscription,
}

type Subscription = Mutex<Option<(String, Sender<Event>)>>;

impl Watch {
    fn subscription(&self, label: &str) -> &Subscription {
        match label {
            "island" => &self.island,
            "lyrics" => &self.lyrics,
            _ => &self.main,
        }
    }

    pub(crate) fn stop_window(&self, label: &str) {
        if let Some((_, tx)) = self.subscription(label).lock().unwrap().take() {
            let _ = tx.send(Event::Stop);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Play,
    Pause,
    Next,
    Previous,
    Shuffle,
    Repeat,
    Seek(f64),
    Volume(f32),
}

enum Event {
    Sync,
    Track(u32),
    Playback(u32),
    Timeline(u32),
    Control(u32, Action),
    Stop,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Update {
    Sessions {
        ids: Vec<u32>,
    },
    Track {
        id: u32,
        source: String,
        title: String,
        artist: String,
        album: String,
        cover: Option<String>,
    },
    Playback {
        id: u32,
        playing: bool,
        rate: f64,
        toggle: bool,
        previous: bool,
        next: bool,
        seek: bool,
        shuffle: Option<bool>,
        repeat: Option<i32>,
        volume: Option<f32>,
    },
    Timeline {
        id: u32,
        position: f64,
        duration: f64,
        updated: f64,
    },
    Error {
        message: String,
    },
}

#[tauri::command]
pub fn media_watch(
    window: tauri::WebviewWindow,
    watch: State<Watch>,
    key: String,
    updates: Channel<Update>,
) -> std::result::Result<(), String> {
    let (tx, rx) = mpsc::channel();
    let sender = tx.clone();
    std::thread::Builder::new()
        .name("media".into())
        .spawn(move || {
            // SAFETY: Initialize once on this dedicated thread and release all COM objects before uninitializing.
            let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
                .ok()
                .and_then(|_| {
                    let result = run(sender, rx, &updates);
                    unsafe { CoUninitialize() };
                    result
                });
            if let Err(error) = result {
                let _ = updates.send(Update::Error {
                    message: format!("Windows media sessions unavailable. {error}"),
                });
            }
        })
        .map_err(|e| e.to_string())?;
    if let Some((_, old)) = watch
        .subscription(window.label())
        .lock()
        .unwrap()
        .replace((key, tx))
    {
        let _ = old.send(Event::Stop);
    }
    Ok(())
}

#[tauri::command]
pub fn media_stop(window: tauri::WebviewWindow, watch: State<Watch>, key: String) {
    let mut current = watch.subscription(window.label()).lock().unwrap();
    if let Some((_, tx)) = current.take_if(|(k, _)| *k == key) {
        let _ = tx.send(Event::Stop);
    }
}

#[tauri::command]
pub fn media_control(
    window: tauri::WebviewWindow,
    watch: State<Watch>,
    key: String,
    id: u32,
    action: Action,
) -> std::result::Result<(), String> {
    watch
        .subscription(window.label())
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(k, _)| *k == key)
        .and_then(|(_, tx)| tx.send(Event::Control(id, action)).ok())
        .ok_or_else(|| "Player disconnected.".into())
}

struct Player {
    session: Session,
    id: u32,
    source: String,
    exe: String,
    track: i64,
    playback: i64,
    timeline: i64,
}

impl Drop for Player {
    fn drop(&mut self) {
        let _ = self.session.RemoveMediaPropertiesChanged(self.track);
        let _ = self.session.RemovePlaybackInfoChanged(self.playback);
        let _ = self.session.RemoveTimelinePropertiesChanged(self.timeline);
    }
}

fn cover(props: &Properties) -> Result<Option<String>> {
    let stream = props.Thumbnail()?.OpenReadAsync()?.join()?;
    let size = stream.Size()?;
    if !(1..=4 * 1024 * 1024).contains(&size) {
        return Ok(None);
    }
    let buf = Buffer::Create(size as u32)?;
    let bytes = stream
        .ReadAsync(&buf, size as u32, InputStreamOptions::None)?
        .join()?;
    Ok(Some(format!(
        "data:image/jpeg;base64,{}",
        CryptographicBuffer::EncodeToBase64String(&bytes)?
    )))
}

const SECOND: f64 = 10_000_000.0;
impl Player {
    fn new(session: Session, id: u32, tx: &Sender<Event>) -> Result<Self> {
        let (source, exe) = mixer::source(&session.SourceAppUserModelId()?.to_string());
        let mut p = Self {
            session,
            id,
            source,
            exe,
            track: 0,
            playback: 0,
            timeline: 0,
        };
        let t = tx.clone();
        p.track = p
            .session
            .MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = t.send(Event::Track(id));
                Ok(())
            }))?;
        let t = tx.clone();
        p.playback = p
            .session
            .PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                let _ = t.send(Event::Playback(id));
                Ok(())
            }))?;
        let t = tx.clone();
        p.timeline = p
            .session
            .TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = t.send(Event::Timeline(id));
                Ok(())
            }))?;
        Ok(p)
    }

    fn track(&self) -> Update {
        let props = self
            .session
            .TryGetMediaPropertiesAsync()
            .and_then(|op| op.join())
            .ok();
        let text = |get: fn(&Properties) -> Result<windows::core::HSTRING>| {
            props
                .as_ref()
                .and_then(|p| get(p).ok())
                .unwrap_or_default()
                .to_string()
        };
        let mut artist = text(Properties::Artist);
        if artist.is_empty() {
            artist = text(Properties::AlbumArtist)
        }
        Update::Track {
            id: self.id,
            source: self.source.clone(),
            title: text(Properties::Title),
            artist,
            album: text(Properties::AlbumTitle),
            cover: props.as_ref().and_then(|p| cover(p).ok().flatten()),
        }
    }

    fn playback(&self) -> Result<Update> {
        let info = self.session.GetPlaybackInfo()?;
        let c = info.Controls()?;
        let playing = info.PlaybackStatus()? == Status::Playing;
        Ok(Update::Playback {
            id: self.id,
            playing,
            rate: info.PlaybackRate().and_then(|r| r.Value()).unwrap_or(1.0),
            toggle: c.IsPlayPauseToggleEnabled()?
                || if playing {
                    c.IsPauseEnabled()?
                } else {
                    c.IsPlayEnabled()?
                },
            previous: c.IsPreviousEnabled()?,
            next: c.IsNextEnabled()?,
            seek: c.IsPlaybackPositionEnabled()?,
            shuffle: c.IsShuffleEnabled()?.then(|| {
                info.IsShuffleActive()
                    .and_then(|r| r.Value())
                    .unwrap_or(false)
            }),
            repeat: c.IsRepeatEnabled()?.then(|| {
                info.AutoRepeatMode()
                    .and_then(|r| r.Value())
                    .unwrap_or(Repeat::None)
                    .0
            }),
            volume: mixer::volume(&self.exe, None).ok().flatten(),
        })
    }

    fn timeline(&self) -> Result<Update> {
        let t = self.session.GetTimelineProperties()?;
        let start = t.StartTime()?.Duration;
        Ok(Update::Timeline {
            id: self.id,
            position: t.Position()?.Duration.saturating_sub(start) as f64 / SECOND,
            duration: t.EndTime()?.Duration.saturating_sub(start).max(0) as f64 / SECOND,
            updated: (t.LastUpdatedTime()?.UniversalTime as f64 / 10000.0) - 11644473600000.0,
        })
    }

    fn control(&self, action: Action) -> Result<bool> {
        let s = &self.session;
        let op = match action {
            Action::Play if s.GetPlaybackInfo()?.Controls()?.IsPlayEnabled()? => s.TryPlayAsync(),
            Action::Pause if s.GetPlaybackInfo()?.Controls()?.IsPauseEnabled()? => {
                s.TryPauseAsync()
            }
            Action::Play | Action::Pause => s.TryTogglePlayPauseAsync(),
            Action::Next => s.TrySkipNextAsync(),
            Action::Previous => s.TrySkipPreviousAsync(),
            Action::Shuffle => s.TryChangeShuffleActiveAsync(
                !s.GetPlaybackInfo()?
                    .IsShuffleActive()
                    .and_then(|v| v.Value())
                    .unwrap_or(false),
            ),
            Action::Repeat => s.TryChangeAutoRepeatModeAsync(
                match s
                    .GetPlaybackInfo()?
                    .AutoRepeatMode()
                    .and_then(|v| v.Value())
                {
                    Ok(Repeat::List) => Repeat::Track,
                    Ok(Repeat::Track) => Repeat::None,
                    _ => Repeat::List,
                },
            ),
            Action::Seek(seconds) => {
                let t = s.GetTimelineProperties()?;
                let start = t.StartTime()?.Duration;
                let end = t.EndTime()?.Duration;
                if !seconds.is_finite() || end <= start {
                    return Ok(false);
                }
                s.TryChangePlaybackPositionAsync(
                    start
                        .saturating_add((seconds * SECOND) as i64)
                        .clamp(start, end),
                )
            }
            Action::Volume(level) => {
                return Ok((0.0..=1.0).contains(&level)
                    && mixer::volume(&self.exe, Some(level))?.is_some());
            }
        };
        op?.join()
    }
}

fn run(tx: Sender<Event>, rx: mpsc::Receiver<Event>, updates: &Channel<Update>) -> Result<()> {
    let manager = Manager::RequestAsync()?.join()?;
    let t = tx.clone();
    let token = manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
        let _ = t.send(Event::Sync);
        Ok(())
    }))?;
    let mut players = Vec::<Player>::new();
    let mut next = 0;
    let _ = tx.send(Event::Sync);
    let send = |update| {
        if updates.send(update).is_err() {
            let _ = tx.send(Event::Stop);
        }
    };
    for event in rx {
        let id = match event {
            Event::Stop => break,
            Event::Sync => {
                let sessions = match manager.GetSessions() {
                    Ok(s) => s.into_iter().collect::<Vec<_>>(),
                    Err(e) => {
                        send(Update::Error {
                            message: e.to_string(),
                        });
                        break;
                    }
                };
                players.retain(|p| sessions.contains(&p.session));
                for session in sessions {
                    if players.iter().any(|p| p.session == session) {
                        continue;
                    }
                    next += 1;
                    if let Ok(p) = Player::new(session, next, &tx) {
                        send(p.track());
                        if let Ok(update) = p.playback() {
                            send(update)
                        }
                        if let Ok(update) = p.timeline() {
                            send(update)
                        }
                        players.push(p);
                    }
                }
                send(Update::Sessions {
                    ids: players.iter().map(|p| p.id).collect(),
                });
                continue;
            }
            Event::Control(id, _)
            | Event::Track(id)
            | Event::Playback(id)
            | Event::Timeline(id) => id,
        };
        let Some(p) = players.iter().find(|p| p.id == id) else {
            continue;
        };
        match event {
            Event::Track(_) => send(p.track()),
            Event::Timeline(_) => {
                if let Ok(update) = p.timeline() {
                    send(update)
                }
            }
            Event::Playback(_) => {
                if let Ok(update) = p.playback() {
                    send(update)
                }
            }
            Event::Control(_, action) => {
                let volume = matches!(action, Action::Volume(_));
                if !p.control(action).unwrap_or(false) {
                    send(Update::Error {
                        message: format!("{} declined that control.", p.source),
                    });
                }
                if volume {
                    for other in players.iter().filter(|other| other.exe == p.exe) {
                        if let Ok(update) = other.playback() {
                            send(update)
                        }
                    }
                }
            }
            _ => unreachable!(),
        }
    }
    manager.RemoveSessionsChanged(token)
}

#[test]
#[ignore = "requires an interactive Windows desktop"]
fn desktop_sessions() -> Result<()> {
    // SAFETY: Balance initialization on the test thread after dropping sessions.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let result = (|| {
        let manager = Manager::RequestAsync()?.join()?;
        let sessions = manager.GetSessions()?;
        eprintln!("{} Windows media sessions", sessions.Size()?);
        let (tx, _rx) = mpsc::channel();
        for session in sessions {
            let player = Player::new(session, 1, &tx)?;
            player.track();
            player.playback()?;
            player.timeline()?;
        }
        Ok(())
    })();
    unsafe { CoUninitialize() };
    result
}
