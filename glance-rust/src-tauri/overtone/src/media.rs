//! What Spotify is playing, read from the Windows media session it publishes.
use crate::lyrics::{self, Line};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use windows::Foundation::TypedEventHandler;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Storage::Streams::IRandomAccessStreamReference;
use windows::Win32::Graphics::Imaging::*;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IStream};
use windows::Win32::System::WinRT::CreateStreamOverRandomAccessStream;
use windows::core::{Interface, Result};

pub const COVER: u32 = 192;
pub type Rgb = [f32; 3];

#[derive(Default, PartialEq)]
pub struct Track {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration: f64,
}

#[derive(PartialEq)]
pub struct Cover {
    pub bgra: Vec<u8>,
    pub colors: [Rgb; 3],
}

#[derive(Clone, Default)]
pub struct State {
    pub playing: bool,
    pub track: Arc<Track>,
    pub cover: Option<Arc<Cover>>,
    pub lyrics: Arc<Vec<Line>>,
    /// Position in seconds, and the moment it was true.
    pub position: Option<(f64, Instant)>,
}

impl State {
    pub fn now(&self) -> f64 {
        self.position.map_or(0.0, |(p, at)| {
            if self.playing {
                p + at.elapsed().as_secs_f64()
            } else {
                p
            }
        })
    }
}

pub fn watch(stop: Arc<AtomicBool>, state: Arc<Mutex<State>>, wake: impl Fn() + Send + Sync + 'static) -> Result<()> {
    let wake = Arc::new(wake);
    let (tx, rx) = channel();
    let manager = Manager::RequestAsync()?.join()?;
    let sessions_changed = tx.clone();
    let token = manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
        _ = sessions_changed.send(true);
        Ok(())
    }))?;

    let mut current: Option<Subscription> = None;
    let mut resubscribe = true;
    while !stop.load(Ordering::Relaxed) {
        if resubscribe {
            current = find(&manager).and_then(|s| Subscription::new(s, &tx).ok());
        }
        if current
            .as_ref()
            .is_none_or(|sub| refresh(&sub.session, &state, &wake).is_err())
        {
            state.lock().unwrap().playing = false;
        }
        wake();
        // Spotify fires events in bursts. Collapse each burst into one refresh.
        loop {
            if stop.load(Ordering::Relaxed) {
                return manager.RemoveSessionsChanged(token);
            }
            if let Ok(changed) = rx.recv_timeout(Duration::from_millis(500)) {
                resubscribe = changed;
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(40));
        resubscribe |= rx.try_iter().fold(false, |a, b| a | b);
    }
    manager.RemoveSessionsChanged(token)
}

fn find(manager: &Manager) -> Option<Session> {
    manager.GetSessions().ok()?.into_iter().find(|s| {
        s.SourceAppUserModelId()
            .is_ok_and(|id| id.to_string_lossy().to_lowercase().contains("spotify"))
    })
}

struct Subscription {
    session: Session,
    tokens: [i64; 3],
}

impl Subscription {
    fn new(session: Session, tx: &Sender<bool>) -> Result<Self> {
        let (a, b, c) = (tx.clone(), tx.clone(), tx.clone());
        let tokens = [
            session.MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                _ = a.send(false);
                Ok(())
            }))?,
            session.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                _ = b.send(false);
                Ok(())
            }))?,
            session.TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                _ = c.send(false);
                Ok(())
            }))?,
        ];
        Ok(Self { session, tokens })
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        _ = self.session.RemoveMediaPropertiesChanged(self.tokens[0]);
        _ = self.session.RemovePlaybackInfoChanged(self.tokens[1]);
        _ = self.session.RemoveTimelinePropertiesChanged(self.tokens[2]);
    }
}

fn refresh(session: &Session, state: &Arc<Mutex<State>>, wake: &Arc<impl Fn() + Send + Sync + 'static>) -> Result<()> {
    let playing = session.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing;
    let timeline = session.GetTimelineProperties()?;
    let position = timeline.Position()?.duration as f64 / 1e7;
    let duration = timeline.EndTime()?.duration as f64 / 1e7;
    // DateTime counts 100 ns ticks from 1601.
    let updated = timeline.LastUpdatedTime()?.universal_time as f64 / 1e7 - 11_644_473_600.0;
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64();
    let age = if playing {
        (now - updated).clamp(0.0, duration.max(0.0))
    } else {
        0.0
    };
    {
        let mut s = state.lock().unwrap();
        s.playing = playing;
        s.position = Some((position + age, Instant::now()));
    }

    if !playing {
        return Ok(());
    }
    let Ok(props) = session.TryGetMediaPropertiesAsync().and_then(|op| op.join()) else {
        return Ok(());
    };
    let track = Track {
        title: props.Title()?.to_string_lossy(),
        artist: props.Artist()?.to_string_lossy(),
        album: props.AlbumTitle()?.to_string_lossy(),
        duration,
    };
    if track.title.is_empty() {
        return Ok(()); // Spotify clears the title for a moment between songs.
    }

    let old = state.lock().unwrap().cover.clone();
    let cover = props.Thumbnail().and_then(|t| load_cover(&t)).ok().map(Arc::new);
    let cover = if cover == old { old } else { cover };

    let mut s = state.lock().unwrap();
    s.cover = cover;
    if *s.track != track {
        let track = Arc::new(track);
        s.track = Arc::clone(&track);
        s.lyrics = Arc::default();
        let (state, wake) = (state.clone(), wake.clone());
        std::thread::spawn(move || {
            let lines = lyrics::fetch(&track).unwrap_or_default();
            let mut s = state.lock().unwrap();
            if Arc::ptr_eq(&s.track, &track) {
                s.lyrics = Arc::new(lines);
                drop(s);
                wake();
            }
        });
    }
    Ok(())
}

fn load_cover(thumb: &IRandomAccessStreamReference) -> Result<Cover> {
    let stream = thumb.OpenReadAsync()?.join()?;
    let mut bgra = vec![0u8; (COVER * COVER * 4) as usize];
    unsafe {
        let stream: IStream = CreateStreamOverRandomAccessStream(&stream)?;
        let wic: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let frame = wic
            .CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand)?
            .GetFrame(0)?;
        let scaled = wic.CreateBitmapScaler()?;
        scaled.Initialize(&frame, COVER, COVER, WICBitmapInterpolationModeFant)?;
        let converted = wic.CreateFormatConverter()?;
        converted.Initialize(
            &scaled,
            &GUID_WICPixelFormat32bppBGRA,
            WICBitmapDitherTypeNone,
            None,
            0.0,
            WICBitmapPaletteTypeCustom,
        )?;
        converted
            .cast::<IWICBitmapSource>()?
            .CopyPixels(std::ptr::null(), COVER * 4, &mut bgra)?;
    }
    let colors = palette(&bgra);
    Ok(Cover { bgra, colors })
}

/// Average colour of the cover's left, middle and right thirds, so the bar's gradient follows the artwork.
/// Vivid pixels count more, because a flat average of a colourful cover is mud.
fn palette(bgra: &[u8]) -> [Rgb; 3] {
    let mut sum = [[0f32; 3]; 3];
    for (i, px) in bgra.chunks_exact(4).enumerate() {
        let rgb = [px[2], px[1], px[0]].map(|c| c as f32 / 255.0);
        let (hi, lo) = (rgb[0].max(rgb[1]).max(rgb[2]), rgb[0].min(rgb[1]).min(rgb[2]));
        let weight = (hi - lo).powi(2) + 0.004;
        let third = (i as u32 % COVER * 3 / COVER) as usize;
        for c in 0..3 {
            sum[third][c] += rgb[c] * weight;
        }
    }
    sum.map(vivid)
}

/// Full brightness, with saturation held in a range that glows but stays readable.
fn vivid(c: Rgb) -> Rgb {
    let hi = c[0].max(c[1]).max(c[2]).max(1e-6);
    let c = c.map(|v| v / hi);
    let sat = 1.0 - c[0].min(c[1]).min(c[2]);
    let k = if sat < 0.08 {
        1.0
    } else {
        (sat * 1.5).clamp(0.4, 0.78) / sat
    };
    c.map(|v| 1.0 - (1.0 - v) * k)
}

#[test]
fn palette_follows_the_cover() {
    let bgra: Vec<u8> = (0..COVER * COVER)
        .flat_map(|i| match i % COVER * 3 / COVER {
            0 => [0, 0, 120, 255],
            1 => [90, 90, 90, 255],
            _ => [200, 30, 0, 255],
        })
        .collect();
    let [left, mid, right] = palette(&bgra);
    assert!(left[0] == 1.0 && left[2] < 0.3, "{left:?}");
    assert!(mid.iter().all(|v| (v - 1.0).abs() < 1e-3), "{mid:?}");
    assert!(right[2] == 1.0 && right[0] < 0.3, "{right:?}");
}
