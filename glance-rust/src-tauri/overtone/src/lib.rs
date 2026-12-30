//! Overtone: a click-through music bar at the top of the screen.
mod audio;
mod lyrics;
mod media;
mod options;
pub use options::{Setting, settings, update};
mod render;

use media::{COVER, Cover, State};
use options::*;
use render::{Frame, Image, Renderer};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicPtr, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{Result, init_mta, w};

const WM_WAKE: u32 = WM_APP;
/// Set when the display changes and the bar must be rebuilt at the new size.
static STALE: AtomicBool = AtomicBool::new(false);
static VISIBLE: AtomicBool = AtomicBool::new(false);
struct Worker {
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<()>,
}
static WORKER: Mutex<Option<Worker>> = Mutex::new(None);
static WINDOW: AtomicPtr<std::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());

pub fn enable(enabled: bool, changed: impl Fn() + Send + 'static) -> bool {
    let mut worker = WORKER.lock().unwrap();
    if worker.as_ref().is_some_and(|w| w.thread.is_finished()) {
        *worker = None;
    }
    if !enabled {
        if let Some(w) = worker.as_ref()
            && !w.stop.swap(true, Ordering::SeqCst)
        {
            let hwnd = WINDOW.load(Ordering::SeqCst);
            if !hwnd.is_null() {
                unsafe {
                    _ = PostMessageW(Some(HWND(hwnd)), WM_WAKE, WPARAM(0), LPARAM(0));
                }
            }
        }
        return false;
    }
    if worker.is_none() {
        options::load();
        let stop = Arc::new(AtomicBool::new(false));
        let signal = stop.clone();
        let thread = std::thread::spawn(move || {
            if let Err(e) = run(signal.clone(), &changed) {
                eprintln!("Overtone: {e}");
            }
            signal.store(true, Ordering::Relaxed);
            if VISIBLE.swap(false, Ordering::Relaxed) {
                changed();
            }
        });
        *worker = Some(Worker { stop, thread });
    }
    VISIBLE.load(Ordering::Relaxed)
}

#[derive(Clone, Copy)]
struct Meter {
    bands: [f32; audio::BANDS],
    pub kick: f32,
    pub snare: f32,
}
const QUIET: Meter = Meter {
    bands: [0.; audio::BANDS],
    kick: 0.,
    snare: 0.,
};
static LIVE: Mutex<Meter> = Mutex::new(QUIET);

#[derive(serde::Serialize)]
pub struct Live {
    bands: Vec<f32>,
    kick: f32,
    snare: f32,
}

pub fn live() -> Live {
    let meter = LIVE.lock().unwrap();
    Live {
        bands: meter.bands.to_vec(),
        kick: meter.kick,
        snare: meter.snare,
    }
}

fn run(stop: Arc<AtomicBool>, changed: &impl Fn()) -> Result<()> {
    unsafe {
        init_mta()?;
        let instance = GetModuleHandleW(None)?.into();
        let class = WNDCLASSW {
            lpfnWndProc: Some(wndproc),
            hInstance: instance,
            lpszClassName: w!("Overtone"),
            ..Default::default()
        };
        RegisterClassW(&class);
        // TRANSPARENT + LAYERED send every click to whatever is below the bar.
        let hwnd = CreateWindowExW(
            WS_EX_TRANSPARENT
                | WS_EX_LAYERED
                | WS_EX_NOREDIRECTIONBITMAP
                | WS_EX_TOPMOST
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE,
            class.lpszClassName,
            w!("Overtone"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance),
            None,
        )?;
        WINDOW.store(hwnd.0, Ordering::SeqCst);

        let state = Arc::new(Mutex::new(State::default()));
        let (shared, window) = (state.clone(), hwnd.0 as usize);
        let stopped = stop.clone();
        std::thread::spawn(move || {
            let _ = init_mta();
            let guard = stopped.clone();
            media::watch(stopped, shared, move || {
                if guard.load(Ordering::Relaxed) {
                    return;
                }
                _ = PostMessageW(Some(HWND(window as _)), WM_WAKE, WPARAM(0), LPARAM(0));
            })
        });

        let mut bar = Bar::new(hwnd, state);
        let mut msg = MSG::default();
        while !stop.load(Ordering::SeqCst) {
            let visible = bar.reveal > 0.0 && bar.renderer.is_some();
            if VISIBLE.swap(visible, Ordering::Relaxed) != visible {
                changed();
            }
            if !bar.visible() {
                if bar.playing() {
                    SetTimer(Some(hwnd), 1, 300, None);
                }
                if !GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    break;
                }
            } else if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                bar.frame();
                continue;
            }
            if msg.message == WM_QUIT {
                break;
            }
            _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        WINDOW.store(std::ptr::null_mut(), Ordering::SeqCst);
        stop.store(true, Ordering::Relaxed);
        bar.listen(false);
        *LIVE.lock().unwrap() = QUIET;
        drop(bar);
        _ = DestroyWindow(hwnd);
    }
    Ok(())
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_DISPLAYCHANGE | WM_DPICHANGED => STALE.store(true, Ordering::Relaxed),
            WM_TIMER => _ = KillTimer(Some(hwnd), wp.0),
            WM_DESTROY => PostQuitMessage(0),
            _ => return DefWindowProcW(hwnd, msg, wp, lp),
        }
        LRESULT(0)
    }
}

/// The bar and all its animation state.
struct Bar {
    hwnd: HWND,
    state: Arc<Mutex<State>>,
    sound: Arc<Mutex<audio::Sound>>,
    listening: Option<Arc<AtomicBool>>,
    rect: RECT,
    renderer: Option<Renderer>,
    start: Instant,
    last: Instant,
    last_played: Option<Instant>,
    /// 0 is hidden, 1 is fully open.
    reveal: f32,
    /// Progress of the wave that carries in a new song, and of the cover's flip. 1 is done.
    change: f32,
    flip: f32,
    fade: f32,
    bands: [f32; audio::BANDS],
    kick: f32,
    snare: f32,
    colors: [media::Rgb; 3],
    old_colors: [media::Rgb; 3],
    /// Title and artist now on the bar.
    song: Arc<media::Track>,
    cover: Option<Arc<Cover>>,
    cover_image: Option<Image>,
    /// Title and artist, then those of the previous song.
    titles: [Option<Image>; 4],
    title_end: f32,
    lyrics: Arc<Vec<lyrics::Line>>,
    lines: HashMap<usize, Image>,
    lyrics_in: f32,
    /// Song position the lyrics are drawn for.
    lyrics_at: f64,
    /// Lyric position in lines. It springs towards the current line.
    scroll: f32,
    scroll_speed: f32,
    /// Half the width of the lyrics on screen, in pixels.
    lyric_half: f32,
}

impl Bar {
    fn new(hwnd: HWND, state: Arc<Mutex<State>>) -> Self {
        Self {
            hwnd,
            state,
            sound: Default::default(),
            listening: None,
            rect: RECT::default(),
            renderer: None,
            start: Instant::now(),
            last: Instant::now(),
            last_played: None,
            reveal: 0.0,
            change: 1.0,
            flip: 1.0,
            fade: 1.0,
            bands: [0.0; audio::BANDS],
            kick: 0.0,
            snare: 0.0,
            colors: [[1.0; 3]; 3],
            old_colors: [[1.0; 3]; 3],
            song: Default::default(),
            cover: None,
            cover_image: None,
            titles: Default::default(),
            title_end: 0.0,
            lyrics: Default::default(),
            lines: HashMap::new(),
            lyrics_in: 0.0,
            lyrics_at: 0.0,
            scroll: 0.0,
            scroll_speed: 0.0,
            lyric_half: 0.0,
        }
    }

    fn visible(&self) -> bool {
        self.reveal > 0.0 || (self.playing() && !self.must_hide())
    }

    fn playing(&self) -> bool {
        self.state.lock().unwrap().playing
    }

    fn must_hide(&self) -> bool {
        let at = POINT {
            x: (self.rect.left + self.rect.right) / 2,
            y: self.rect.bottom / 2,
        };
        options::is_on(HIDE_ON_FULLSCREEN) && fullscreen_at(at)
    }

    fn frame(&mut self) {
        if let Err(e) = self.try_frame() {
            // The GPU was reset or the display is gone. Start over with a new device.
            eprintln!("render: {e}");
            self.renderer = None;
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    fn try_frame(&mut self) -> Result<()> {
        if STALE.swap(false, Ordering::Relaxed) || self.renderer.is_none() {
            self.build()?;
        }
        if self.reveal == 0.0 {
            unsafe {
                _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
                let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                SetWindowPos(self.hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags)?;
            }
            self.last = Instant::now();
        }
        let dt = self.last.elapsed().as_secs_f32().min(0.05);
        self.last = Instant::now();

        let state = self.state.lock().unwrap().clone();
        self.listen(state.playing);
        if state.playing {
            self.last_played = Some(Instant::now());
        }
        // Spotify reports a short pause between songs. Stay open through it.
        let open = self
            .last_played
            .is_some_and(|t| t.elapsed() < Duration::from_millis(1200))
            && !self.must_hide();
        self.reveal = (self.reveal + if open { dt / 1.25 } else { -dt / 0.8 }).clamp(0.0, 1.0);
        if self.reveal == 0.0 {
            _ = unsafe { ShowWindow(self.hwnd, SW_HIDE) };
            self.listen(false);
            *LIVE.lock().unwrap() = QUIET;
            return Ok(());
        }

        self.change_song(&state, dt)?;

        let frame = self.animate(&state, dt)?;
        let slot = |i: usize| self.lines.get(&(self.first_line() + i));
        let [title, artist, old_title, old_artist] = self.titles.each_ref().map(|t| t.as_ref());
        let cover = self.cover_image.as_ref();
        let images = [
            cover,
            title,
            artist,
            old_title,
            old_artist,
            slot(0),
            slot(1),
            slot(2),
            slot(3),
        ];
        let before = Instant::now();
        self.renderer.as_ref().unwrap().draw(&frame, images)?;
        // Present stops waiting while the screen is off. Do not spin then.
        if before.elapsed() < Duration::from_millis(1) && dt < 0.004 {
            std::thread::sleep(Duration::from_millis(12));
        }
        Ok(())
    }

    /// From 10% of the width to the window buttons, 5% of the height at default scale.
    fn build(&mut self) -> Result<()> {
        unsafe {
            let (sw, sh) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
            let buttons = (sw * 12 / 100).max(GetDpiForSystem() as i32 * 170 / 96);
            self.rect = RECT {
                left: sw / 10,
                top: 0,
                right: sw - buttons,
                bottom: (sh as f32 * options::get(SCALE_Y) / 20.).round() as i32,
            };
            let (w, h) = (self.rect.right - self.rect.left, self.rect.bottom);
            SetWindowPos(self.hwnd, Some(HWND_TOPMOST), self.rect.left, 0, w, h, SWP_NOACTIVATE)?;
            self.renderer = None; // A window holds one composition target at a time.
            self.renderer = Some(Renderer::new(self.hwnd, w as u32, h as u32)?);
        }
        self.lines.clear();
        self.titles = Default::default();
        self.load_titles()?;
        self.load_cover()
    }

    /// A wave runs from left to right with the new song behind it, while the cover flips over.
    fn change_song(&mut self, state: &State, dt: f32) -> Result<()> {
        self.change = (self.change + dt / 1.3).min(1.0);
        if self.change == 1.0 && (self.song.title != state.track.title || self.song.artist != state.track.artist) {
            self.song = Arc::clone(&state.track);
            // Nothing to replace while the bar is still opening.
            if self.reveal > 0.3 {
                self.change = 0.0;
                self.old_colors = self.colors;
                let [title, artist, ..] = std::mem::take(&mut self.titles);
                self.titles = [None, None, title, artist];
            }
            self.load_titles()?;
        }
        if self.flip == 1.0 && self.cover != state.cover {
            self.flip = if self.cover_image.is_some() { 0.0 } else { 0.5 };
        }
        let before = self.flip;
        self.flip = (self.flip + dt / 0.6).min(1.0);
        if before <= 0.5 && self.flip > 0.5 {
            self.cover = state.cover.clone();
            self.load_cover()?;
        }
        Ok(())
    }

    fn load_titles(&mut self) -> Result<()> {
        let (w, h) = self.size();
        let r = self.renderer.as_ref().unwrap();
        self.titles[0] = Some(r.text(&self.song.title, h * 0.25, 650, w * 0.19)?);
        self.titles[1] = Some(r.text(&self.song.artist, h * 0.2, 450, w * 0.19)?);
        Ok(())
    }

    fn load_cover(&mut self) -> Result<()> {
        let r = self.renderer.as_ref().unwrap();
        self.cover_image = self.cover.as_ref().map(|c| r.image(&c.bgra, COVER)).transpose()?;
        Ok(())
    }

    fn size(&self) -> (f32, f32) {
        ((self.rect.right - self.rect.left) as f32, self.rect.bottom as f32)
    }

    /// Four lyric slots are drawn: the leaving line, the current one, the next, and the one arriving.
    fn first_line(&self) -> usize {
        self.scroll.floor().max(0.0) as usize
    }

    fn animate(&mut self, state: &State, dt: f32) -> Result<Frame> {
        let (w, h) = self.size();
        let ease = |rate: f32| 1.0 - (-dt * rate).exp();

        {
            let mut sound = self.sound.lock().unwrap();
            let speed = 16f32.powf(0.5 - options::get(SMOOTHING));
            for (shown, level) in self.bands.iter_mut().zip(sound.bands) {
                *shown += (level - *shown) * ease(speed * if level > *shown { 30.0 } else { 9.0 });
            }
            self.kick = (self.kick * (-dt * 7.0).exp()).max(std::mem::take(&mut sound.kick));
            self.snare = (self.snare * (-dt * 6.0).exp()).max(std::mem::take(&mut sound.snare));
        }

        let goal = self.cover.as_ref().map_or([[0.75, 0.8, 1.0]; 3], |c| c.colors);
        for (shown, goal) in self.colors.iter_mut().flatten().zip(goal.iter().flatten()) {
            *shown += (goal - *shown) * ease(7.0);
        }

        *LIVE.lock().unwrap() = Meter {
            bands: self.bands,
            kick: self.kick,
            snare: self.snare,
        };
        // Above 100% the quiet parts rise and the loud ones still fit.
        let gain = options::get(REACTIVITY);
        let lift = |v: f32| {
            if gain > 1.0 {
                v * gain / (1.0 + (gain - 1.0) * v)
            } else {
                v * gain
            }
        };

        // Point at something under the bar and the bar gets out of the way.
        let mut at = POINT::default();
        let hovered = unsafe { GetCursorPos(&mut at).is_ok() }
            && (self.rect.left..self.rect.right).contains(&at.x)
            && (self.rect.top..self.rect.bottom).contains(&at.y);
        self.fade += (if hovered { 0.07 } else { 1.0 } - self.fade) * ease(if hovered { 16.0 } else { 5.0 });

        // Opening: a line of light spreads from the centre, the glass drops, then the content settles in.
        let part = |from: f32, to: f32| ((self.reveal - from) / (to - from)).clamp(0.0, 1.0);
        let content = smooth(part(0.45, 0.9));
        let changing = self.change < 1.0;
        let kick = self.kick * options::get(KICK_PULSE);
        let mut f = Frame {
            size: [w, h],
            time: self.start.elapsed().as_secs_f32(),
            open: 1.0 - (1.0 - part(0.0, 0.55)).powi(4),
            drop: back(part(0.18, 0.8)),
            kick,
            snare: self.snare * options::get(SNARE_GLOW),
            behind: options::get(BEHIND_LYRICS),
            glass: options::get(BACKGROUND),
            fade: self.fade * smooth(part(0.0, 0.1)),
            color: self.colors.map(|[r, g, b]| [r, g, b, 1.0]),
            old_color: self.old_colors.map(|[r, g, b]| [r, g, b, 1.0]),
            bands: std::array::from_fn(|i| std::array::from_fn(|k| lift(self.bands[i * 4 + k]))),
            // Slow over the cover and title, then it rushes along the bar.
            crest: if changing {
                -3.0 + (w / h + 6.0) * self.change.powf(2.2)
            } else {
                1e6
            },
            changing: f32::from(changing),
            ..Default::default()
        };

        let side = h * 0.56;
        let pop = side * back(part(0.4, 0.9)) * (1.0 + 0.11 * kick);
        // Turning over: the width shrinks to nothing, the picture changes, and it opens again.
        let turn = pop * (smooth(self.flip) * std::f32::consts::PI).cos().abs();
        let (cx, cy) = (h * 0.55 + side / 2.0, h * 0.09 + side / 2.0);
        f.rect[0] = [cx - turn / 2.0, cy - pop / 2.0, turn, pop];
        f.look[0][0] = if self.cover_image.is_some() { content } else { 0.0 };

        let left = h * 0.55 + side + h * 0.17 + (1.0 - content) * h * 0.25;
        let mut end = 0f32;
        for (i, img) in self.titles.iter().enumerate() {
            let Some(img) = img else { continue };
            let (y, alpha) = [(0.055, 1.0), (0.36, 0.72)][i % 2];
            if i < 2 || changing {
                f.rect[i + 1] = [left, h * y, img.w, img.h];
                f.look[i + 1] = [content * alpha, 1.0, 0.0, 0.0];
            }
            if i < 2 {
                end = end.max((left + img.w) / h);
            }
        }
        self.title_end += (end - self.title_end) * if self.title_end == 0.0 { 1.0 } else { ease(6.0) };
        f.title_end = self.title_end;
        f.title_dark = content;
        // The spectrum starts after the title, so the bass is never hidden behind it.
        f.spectrum_from = self.title_end + 0.5;

        self.animate_lyrics(state, dt, content, &mut f)?;
        Ok(f)
    }

    fn animate_lyrics(&mut self, state: &State, dt: f32, content: f32, f: &mut Frame) -> Result<()> {
        let (w, h) = self.size();
        // The previous song's lyrics stay, frozen, until the wave has passed them.
        if !Arc::ptr_eq(&self.lyrics, &state.lyrics) && self.change == 1.0 {
            self.lyrics = state.lyrics.clone();
            self.lines.clear();
            self.lyrics_in = 0.0;
        }
        if Arc::ptr_eq(&self.lyrics, &state.lyrics) {
            self.lyrics_at = state.now() + options::get(LYRICS_SHIFT) as f64;
        }
        // Start each move slightly early, so the line is in place when it is sung.
        let now = self.lyrics_at + 0.22;
        // Slot 0 is the empty place before the first line, so line i sits at i + 1.
        let current = self.lyrics.partition_point(|l| l.at <= now);
        if (current as f32 - self.scroll).abs() > 2.5 || self.lyrics_in == 0.0 {
            (self.scroll, self.scroll_speed) = (current as f32, 0.0);
        }
        // Critically damped spring.
        const STIFF: f32 = 11.0;
        self.scroll_speed += ((current as f32 - self.scroll) * STIFF - 2.0 * self.scroll_speed) * STIFF * dt;
        self.scroll += self.scroll_speed * dt;
        if self.lyrics.is_empty() {
            // Snares still light the middle of the bar.
            self.lyric_half = 0.0;
            f.lyric_half = self.lyric_half / h;
            return Ok(());
        }
        self.lyrics_in = (self.lyrics_in + dt / 0.6).min(1.0);

        let mut half = 0f32;
        let first = self.first_line();
        self.lines.retain(|i, _| (first..first + 4).contains(i));
        for slot in 0..4 {
            let i = first + slot;
            let Some(line) = i.checked_sub(1).and_then(|i| self.lyrics.get(i)) else {
                continue;
            };
            if !self.lines.contains_key(&i) {
                let image = self
                    .renderer
                    .as_ref()
                    .unwrap()
                    .text(&line.text, h * 0.33, 600, w * 0.48)?;
                self.lines.insert(i, image);
            }
            let img = &self.lines[&i];
            let [y, scale, alpha] = lyric_pose(i as f32 - self.scroll);
            let next = self.lyrics.get(i).map_or(f64::MAX, |l| l.at);
            // LRCLIB times whole lines. Guess the singing speed for the sweep inside a line.
            let length = (0.5 + line.text.chars().count() as f64 * 0.075)
                .min(next - line.at)
                .max(0.2);
            let sung = ((self.lyrics_at - line.at) / length).clamp(0.0, 1.0) as f32;
            let (iw, ih) = (img.w * scale, img.h * scale);
            f.rect[5 + slot] = [(w - iw) / 2.0, h * y - ih / 2.0, iw, ih];
            f.look[5 + slot] = [alpha * content * smooth(self.lyrics_in), sung, 0.0, 0.0];
            half = half.max(iw / 2.0 * alpha);
        }
        self.lyric_half += (half - self.lyric_half) * (1.0 - (-dt * 8.0).exp());
        f.lyric_half = self.lyric_half / h;
        f.lyric_dark = content * smooth(self.lyrics_in);
        Ok(())
    }

    /// Runs the audio capture only while music plays.
    fn listen(&mut self, playing: bool) {
        if playing && self.listening.is_none() {
            let (stop, out) = (Arc::new(AtomicBool::new(false)), self.sound.clone());
            self.listening = Some(stop.clone());
            std::thread::spawn(move || {
                _ = init_mta();
                // Without capture the bar still works, the wave is just calm.
                if let Err(e) = audio::capture(&stop, &out) {
                    eprintln!("audio: {e}");
                }
            });
        } else if !playing && let Some(stop) = self.listening.take() {
            stop.store(true, Ordering::Relaxed);
        }
    }
}

/// Whether the window at this place fills the whole main screen. The bar itself is click-through, so it is never found.
fn fullscreen_at(at: POINT) -> bool {
    unsafe {
        let window = GetAncestor(WindowFromPoint(at), GA_ROOT);
        let mut r = RECT::default();
        if GetWindowRect(window, &mut r).is_err()
            || r.left > 0
            || r.top > 0
            || r.right < GetSystemMetrics(SM_CXSCREEN)
            || r.bottom < GetSystemMetrics(SM_CYSCREEN)
        {
            return false;
        }
        // With a taskbar that hides itself, maximized windows fill the screen too. They still have a title bar.
        let framed = GetWindowLongPtrW(window, GWL_STYLE) as u32 & WS_CAPTION.0 == WS_CAPTION.0;
        // The desktop, Alt+Tab and the task view belong to the shell.
        let (mut owner, mut shell) = (0, 0);
        GetWindowThreadProcessId(window, Some(&mut owner));
        GetWindowThreadProcessId(GetShellWindow(), Some(&mut shell));
        owner != shell && !(framed && IsZoomed(window).as_bool())
    }
}

/// Centre height, scale and alpha of a lyric line `d` lines away from the current one.
fn lyric_pose(d: f32) -> [f32; 3] {
    const POSES: [[f32; 3]; 4] = [
        [0.02, 0.9, 0.0],
        [0.27, 1.0, 1.0],
        [0.59, 0.68, 0.85],
        [0.80, 0.55, 0.0],
    ];
    let at = (d + 1.0).clamp(0.0, 3.0);
    let i = (at as usize).min(2);
    let t = at - i as f32;
    std::array::from_fn(|k| POSES[i][k] + (POSES[i + 1][k] - POSES[i][k]) * t)
}

fn smooth(t: f32) -> f32 {
    t * t * (3.0 - 2.0 * t)
}

/// Eases out with a small overshoot.
fn back(t: f32) -> f32 {
    let u = t - 1.0;
    1.0 + 2.4 * u * u * u + 1.4 * u * u
}

#[test]
fn easing_ends_are_exact() {
    assert!(back(0.0).abs() < 1e-6 && smooth(0.0) == 0.0);
    assert_eq!((back(1.0), smooth(1.0)), (1.0, 1.0));
    assert_eq!(lyric_pose(0.0), [0.27, 1.0, 1.0]);
    assert_eq!(lyric_pose(-9.0)[2], 0.0);
}
