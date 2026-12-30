//! Captures only Spotify's sound (not the whole system mix) and turns it into a spectrum.
use crate::options::{self, *};
use std::collections::VecDeque;
use std::f32::consts::PI;
use std::mem::ManuallyDrop;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, E_FAIL, HANDLE};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::BLOB;
use windows::Win32::System::Com::StructuredStorage::*;
use windows::Win32::System::Diagnostics::ToolHelp::*;
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;
use windows::core::{Error, HRESULT, Interface, Ref, Result, implement};

pub const BANDS: usize = 64;
/// Span of the spectrum.
pub const FIRST_HZ: f32 = 40.0;
pub const LAST_HZ: f32 = 14_000.0;

pub struct Sound {
    pub bands: [f32; BANDS],
    /// Strength of a hit since the last look, 0 to 1. The reader resets them.
    pub kick: f32,
    pub snare: f32,
}

impl Default for Sound {
    fn default() -> Self {
        Self {
            bands: [0.0; BANDS],
            kick: 0.0,
            snare: 0.0,
        }
    }
}

const RATE: u32 = 48_000;
const N: usize = 2048;

/// Runs until `stop` is set.
pub fn capture(stop: &AtomicBool, out: &Mutex<Sound>) -> Result<()> {
    let pid = spotify_pid().ok_or_else(|| Error::from_hresult(E_FAIL))?;
    unsafe {
        let client = activate(pid)?;
        let format = WAVEFORMATEX {
            wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
            nChannels: 2,
            nSamplesPerSec: RATE,
            nAvgBytesPerSec: RATE * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        let flags =
            AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM;
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 200_000, 0, &format, None)?;
        let ready = CreateEventW(None, false, false, None)?;
        client.SetEventHandle(ready)?;
        let reader: IAudioCaptureClient = client.GetService()?;
        client.Start()?;
        let result = pump(stop, out, &reader, ready);
        _ = client.Stop();
        _ = CloseHandle(ready);
        *out.lock().unwrap() = Sound::default();
        result
    }
}

unsafe fn pump(stop: &AtomicBool, out: &Mutex<Sound>, reader: &IAudioCaptureClient, ready: HANDLE) -> Result<()> {
    let mut ring = [0f32; N];
    let mut head = 0;
    let mut level = Level::new(f32::from_bits(LEVEL.load(Ordering::Relaxed)));
    let mut analyzer = Analyzer::new();
    let mut drums = Drums::new();
    let mut last = Instant::now();
    while !stop.load(Ordering::Relaxed) {
        unsafe {
            WaitForSingleObject(ready, 100);
            while reader.GetNextPacketSize()? > 0 {
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                reader.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                for i in 0..frames as usize {
                    let s = data.cast::<[f32; 2]>().add(i);
                    let mono = level.even(if silent { 0.0 } else { (*s)[0] + (*s)[1] });
                    ring[head] = mono;
                    drums.push(mono);
                    head = (head + 1) % N;
                }
                reader.ReleaseBuffer(frames)?;
            }
        }
        let dt = last.elapsed();
        if dt >= Duration::from_millis(14) {
            last = Instant::now();
            LEVEL.store(level.top.to_bits(), Ordering::Relaxed);
            drums.tune();
            let bands = analyzer.run(|i| ring[(head + i) % N], dt.as_secs_f32());
            let mut out = out.lock().unwrap();
            out.bands = bands;
            out.kick = out.kick.max(std::mem::take(&mut drums.kick_hit));
            out.snare = out.snare.max(std::mem::take(&mut drums.snare_hit));
        }
    }
    Ok(())
}

/// The root of Spotify's process tree. Its children produce the sound.
fn spotify_pid() -> Option<u32> {
    let mut all = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut e = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut e);
        while more.is_ok() {
            let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(0);
            if String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case("spotify.exe") {
                all.push((e.th32ProcessID, e.th32ParentProcessID));
            }
            more = Process32NextW(snapshot, &mut e);
        }
        _ = CloseHandle(snapshot);
    }
    all.iter()
        .find(|(_, parent)| !all.iter().any(|(id, _)| id == parent))
        .map(|p| p.0)
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Activated(Sender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
    fn ActivateCompleted(&self, _: Ref<IActivateAudioInterfaceAsyncOperation>) -> Result<()> {
        _ = self.0.send(());
        Ok(())
    }
}

unsafe fn activate(pid: u32) -> Result<IAudioClient> {
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };
    let blob = BLOB {
        cbSize: size_of_val(&params) as u32,
        pBlobData: (&raw mut params).cast(),
    };
    // The blob points at our stack, so Windows must never free this PROPVARIANT.
    let variant = ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 { blob },
            }),
        },
    });
    let (tx, rx) = channel();
    let handler: IActivateAudioInterfaceCompletionHandler = Activated(tx).into();
    unsafe {
        let op = ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*variant),
            &handler,
        )?;
        rx.recv().map_err(|_| Error::from_hresult(E_FAIL))?;
        let (mut status, mut unknown) = (HRESULT(0), None);
        op.GetActivateResult(&mut status, &mut unknown)?;
        status.ok()?;
        unknown.ok_or_else(|| Error::from_hresult(E_FAIL))?.cast()
    }
}

/// Loudness at the last look, so a paused song does not start from scratch.
static LEVEL: AtomicU32 = AtomicU32::new(0.3f32.to_bits());

/// Brings the sound to the same loudness whatever Spotify's volume is. Spotify applies its volume before Windows
/// gets the sound and does not publish it, so it has to be judged by ear.
struct Level {
    /// What counts as full loudness right now. Rises at once.
    top: f32,
    /// How `top` falls, per sample.
    fall: f32,
    /// Loudest sample in this block and the one before. Together they span at least one beat of a slow song.
    now: f32,
    before: f32,
    count: u32,
}

impl Level {
    /// Anything below this is silence or its noise (-90 dB), and says nothing about the volume.
    const SILENCE: f32 = 3e-5;
    const BLOCK: u32 = RATE * 3 / 4;

    fn new(top: f32) -> Self {
        Self {
            top,
            fall: 1.0,
            now: 0.0,
            before: top,
            count: 0,
        }
    }

    fn even(&mut self, x: f32) -> f32 {
        self.now = self.now.max(x.abs());
        self.count += 1;
        if self.count.is_multiple_of(RATE / 100) {
            let loud = self.now.max(self.before);
            let below = 20.0 * (self.top / loud.max(Self::SILENCE)).log10();
            // A quiet passage may stay a little quieter. A big drop is the volume, so catch up fast.
            let speed = if loud <= Self::SILENCE {
                0.0
            } else {
                3.0 + 8.0 * (below - 6.0).max(0.0)
            };
            self.fall = 10f32.powf(-speed / 20.0 / RATE as f32);
        }
        if self.count >= Self::BLOCK {
            (self.before, self.now, self.count) = (self.now, 0.0, 0);
        }
        self.top = (self.top * self.fall).max(x.abs()).max(Self::SILENCE);
        x / self.top
    }
}

struct Analyzer {
    /// Loudest recent level in dB, overall and per band. Levels are shown relative to both: quiet volume still
    /// moves the line, and a strong bass does not flatten everything else.
    peak: f32,
    peaks: [f32; BANDS],
}

impl Analyzer {
    fn new() -> Self {
        Self {
            peak: -20.0,
            peaks: [-20.0; BANDS],
        }
    }

    fn run(&mut self, sample: impl Fn(usize) -> f32, dt: f32) -> [f32; BANDS] {
        let mut re: [f32; N] =
            std::array::from_fn(|i| sample(i) * (0.5 - 0.5 * (2.0 * PI * i as f32 / N as f32).cos()));
        let mut im = [0f32; N];
        fft(&mut re, &mut im);

        let power: [f32; N / 2] = std::array::from_fn(|k| re[k] * re[k] + im[k] * im[k]);
        let edge = |b: usize| FIRST_HZ * (LAST_HZ / FIRST_HZ).powf(b as f32 / BANDS as f32) * N as f32 / RATE as f32;
        let db: [f32; BANDS] = std::array::from_fn(|b| {
            let (lo, hi) = (edge(b), edge(b + 1));
            let power = if hi - lo < 2.0 {
                // Bass bands are narrower than an FFT bin. Read between the bins to avoid steps.
                let k = (lo + hi) / 2.0;
                power[k as usize] * (1.0 - k.fract()) + power[k as usize + 1] * k.fract()
            } else {
                let bins = &power[lo as usize..hi as usize];
                bins.iter().sum::<f32>() / bins.len() as f32
            };
            // Music loses energy as pitch rises. Lift the highs so the whole line moves.
            10.0 * (power / (N * N) as f32 + 1e-12).log10() + b as f32 * 0.45
        });
        let loudest = db.iter().copied().fold(f32::MIN, f32::max);
        self.peak = loudest.max(self.peak - 3.0 * dt).max(-70.0);
        let span = -options::get(DETAIL);
        std::array::from_fn(|b| {
            self.peaks[b] = db[b].max(self.peaks[b] - 3.0 * dt).max(self.peak - 24.0);
            let top = (self.peak + self.peaks[b]) / 2.0;
            ((db[b] - top) / span + 1.0).clamp(0.0, 1.0).powf(1.5)
        })
    }
}

/// Finds drum hits by their attack: a sudden jump over the recent level of one frequency range.
/// Works on single samples, so a hit shows within milliseconds. An FFT window would smear it.
struct Drums {
    kick: Onset,
    snare: Onset,
    /// The last BEFORE + LISTEN samples, for a closer look at an attack.
    recent: VecDeque<f32>,
    kick_hit: f32,
    snare_hit: f32,
}

/// 25 ms. Long enough to tell what was hit, too short to see the delay.
const LISTEN: usize = RATE as usize / 40;
const BEFORE: usize = RATE as usize / 100;

impl Drums {
    fn new() -> Self {
        Self {
            kick: Onset::new(TABLE[KICK_LOW].default, TABLE[KICK_HIGH].default, 0.045, 1.6, 0.1),
            snare: Onset::new(TABLE[SNARE_LOW].default, TABLE[SNARE_HIGH].default, 0.022, 1.7, 0.0),
            recent: vec![0.0; BEFORE + LISTEN].into(),
            kick_hit: 0.0,
            snare_hit: 0.0,
        }
    }

    /// Follows the options.
    fn tune(&mut self) {
        self.kick.tune(
            options::get(KICK_LOW),
            options::get(KICK_HIGH),
            options::get(KICK_SENSITIVITY),
        );
        self.snare.tune(
            options::get(SNARE_LOW),
            options::get(SNARE_HIGH),
            options::get(SNARE_SENSITIVITY),
        );
    }

    fn push(&mut self, x: f32) {
        self.kick.push(x);
        if (self.kick.since as usize) < LISTEN {
            self.kick_hit = self.kick_hit.max(self.kick.strength());
        }
        self.snare.push(x);
        self.recent.pop_front();
        self.recent.push_back(x);
        if self.snare.since as usize == LISTEN
            && is_snare(self.recent.make_contiguous(), self.snare.range, self.snare.strict)
        {
            self.snare_hit = self.snare.strength();
        }
    }
}

/// Snares and claps are a burst of noise that jumps out and fades again. Synths and voices are tones, or they
/// hold their level. The click of a kick dies too early, and a hi-hat sits higher up.
/// The limits come from measuring real songs, where the hits on the backbeat stood clearly apart.
fn is_snare(sound: &[f32], range: (f32, f32), strict: f32) -> bool {
    let f = features(sound, range);
    f.jump > 1.0 + 0.2 * strict
        && f.noise > 0.4 * strict.min(1.3)
        && (0.25 * strict.min(1.0)..0.88 / strict.min(1.0).sqrt()).contains(&f.ring)
        // With a range that reaches into the hi-hats, the user wants them.
        && (f.body > 1.0 || range.1 > 7_000.0)
}

struct Features {
    /// Level of the first 10 ms compared to the moment before.
    jump: f32,
    /// Level of the last 15 ms compared to the first 10 ms.
    ring: f32,
    /// 0 for a pure tone, about 0.55 for noise.
    noise: f32,
    /// Power per Hz in the snare range compared to the hi-hat range.
    body: f32,
}

fn features(sound: &[f32], (low, high): (f32, f32)) -> Features {
    let attack = &sound[BEFORE..];
    let n = attack.len();
    let mut re = [0f32; N];
    let mut im = [0f32; N];
    for (i, x) in attack.iter().enumerate() {
        re[i] = x * (PI * (i as f32 + 0.5) / n as f32).sin().powi(2);
    }
    fft(&mut re, &mut im);
    let bin = |hz: f32| (hz * N as f32 / RATE as f32) as usize;
    let power = |k: usize| re[k] * re[k] + im[k] * im[k] + 1e-12;
    let mean = |lo: f32, hi: f32| (bin(lo)..bin(hi)).map(power).sum::<f32>() / (bin(hi) - bin(lo)) as f32;
    let (lo, hi) = (bin(low * 0.8), bin(high * 1.35));
    let log_mean = (lo..hi).map(|k| power(k).ln()).sum::<f32>() / (hi - lo) as f32;

    let mut filter = BandPass::between(low, high);
    let level: Vec<f32> = sound.iter().map(|x| filter.run(*x).abs()).collect();
    let (before, attack) = level.split_at(BEFORE);
    let (early, late) = attack.split_at(n * 2 / 5);
    let average = |v: &[f32]| v.iter().sum::<f32>() / v.len() as f32;
    Features {
        jump: average(early) / average(&before[BEFORE / 4..]).max(1e-9),
        ring: average(late) / average(early).max(1e-9),
        noise: log_mean.exp() / mean(low * 0.8, high * 1.35),
        body: mean(low * 0.8, high * 1.13) / mean(8_000.0, 14_000.0),
    }
}

struct Onset {
    range: (f32, f32),
    /// 1 at normal sensitivity, less when more sensitive.
    strict: f32,
    filters: [BandPass; 2],
    release: f32,
    ratio: f32,
    /// The least part of the whole sound a hit must be, so leakage into an empty range is no hit.
    share: f32,
    whole: f32,
    /// Level now, level over the last 150 ms, the loudest recent level, and the top of the last attack.
    fast: f32,
    slow: f32,
    peak: f32,
    top: f32,
    armed: bool,
    since: u32,
}

impl Onset {
    fn new(low: f32, high: f32, release: f32, ratio: f32, share: f32) -> Self {
        Self {
            range: (low, high),
            strict: 1.0,
            filters: [BandPass::between(low, high), BandPass::between(low, high)],
            release: per_sample(release),
            ratio,
            share,
            whole: 0.0,
            fast: 0.0,
            slow: 0.0,
            peak: 0.05, // So the first faint sound does not count as the loudest.
            top: 0.0,
            armed: true,
            since: RATE,
        }
    }

    fn tune(&mut self, low: f32, high: f32, sensitivity: f32) {
        self.strict = 8f32.powf(0.5 - sensitivity);
        if self.range != (low, high) {
            self.range = (low, high);
            self.filters = [BandPass::between(low, high), BandPass::between(low, high)];
        }
    }

    fn push(&mut self, x: f32) {
        self.whole = x.abs().max(self.whole * self.release);
        let x = self.filters.iter_mut().fold(x, |x, f| f.run(x)).abs();
        self.fast = x.max(self.fast * self.release);
        self.slow += (self.fast - self.slow) * (1.0 - per_sample(0.15));
        self.peak = self.fast.max(self.peak * per_sample(4.0));
        self.since = self.since.saturating_add(1);
        self.top = self.top.max(self.fast);
        let ratio = 1.0 + (self.ratio - 1.0) * self.strict;
        // Re-arm well below the trigger level, or one hit would count twice.
        let calm = (1.0 + (ratio - 1.0) * 0.6).min(1.35);
        self.armed |= self.since > RATE / 14 && self.fast < self.slow * calm;
        let hit = self.armed
            && self.fast > self.slow * ratio
            && self.fast > self.peak * (0.4 * self.strict).min(0.9)
            && self.fast > self.whole * self.share * self.strict
            && self.fast > 2e-3;
        if hit {
            (self.armed, self.since, self.top) = (false, 0, self.fast);
        }
    }

    fn strength(&self) -> f32 {
        self.top / self.peak
    }
}

/// Decay per sample for a time constant in seconds.
fn per_sample(seconds: f32) -> f32 {
    (-1.0 / (seconds * RATE as f32)).exp()
}

struct BandPass {
    b: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl BandPass {
    fn new(hz: f32, q: f32) -> Self {
        let (sin, cos) = (2.0 * PI * hz / RATE as f32).sin_cos();
        let alpha = sin / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b: alpha / a0,
            a1: -2.0 * cos / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn between(low: f32, high: f32) -> Self {
        let hz = (low * high).sqrt();
        Self::new(hz, hz / (high - low))
    }

    fn run(&mut self, x: f32) -> f32 {
        let y = self.b * x + self.z1;
        self.z1 = self.z2 - self.a1 * y;
        self.z2 = -self.b * x - self.a2 * y;
        y
    }
}

/// In-place radix-2 FFT.
fn fft(re: &mut [f32; N], im: &mut [f32; N]) {
    for i in 0..N {
        let j = i.reverse_bits() >> (usize::BITS - N.trailing_zeros());
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut half = 1;
    while half < N {
        for k in 0..half {
            let (s, c) = (-PI * k as f32 / half as f32).sin_cos();
            for a in (k..N).step_by(half * 2) {
                let b = a + half;
                let (tr, ti) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                (re[b], im[b]) = (re[a] - tr, im[a] - ti);
                (re[a], im[a]) = (re[a] + tr, im[a] + ti);
            }
        }
        half *= 2;
    }
}

#[test]
fn tone_lands_in_its_band() {
    let tone = |i: usize| (2.0 * PI * 1000.0 * i as f32 / RATE as f32).sin();
    let bands = Analyzer::new().run(tone, 0.016);
    let top = (0..BANDS).max_by(|&a, &b| bands[a].total_cmp(&bands[b])).unwrap();
    let expected = ((1000f32 / FIRST_HZ).ln() / (LAST_HZ / FIRST_HZ).ln() * BANDS as f32) as usize;
    assert_eq!(top, expected);
    assert_eq!(bands[0], 0.0);
}

#[test]
fn silence_is_flat() {
    assert_eq!(Analyzer::new().run(|_| 0.0, 0.016), [0.0; BANDS]);
}

/// A kick every 0.5 s, a snare 0.25 s after it, hats every 0.125 s, over a held bass note and a pad.
#[cfg(test)]
fn drum_song(seconds: u32) -> Vec<f32> {
    let mut seed = 1u32;
    let mut noise = move || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        seed as f32 / u32::MAX as f32 * 2.0 - 1.0
    };
    let (mut crack, mut sizzle) = (BandPass::new(2_500.0, 0.7), BandPass::new(10_000.0, 1.0));
    let mut tick = BandPass::new(2_500.0, 0.7);
    let sample = |i: u32| {
        let t = i as f32 / RATE as f32;
        let since = |every: f32, offset: f32| (t - offset).rem_euclid(every);
        let (k, s, h) = (since(0.5, 0.0), since(0.5, 0.25), since(0.125, 0.0));
        let kick = (2.0 * PI * (55.0 * k + 3.0 * (1.0 - (-k * 40.0).exp()))).sin() * (-k * 14.0).exp() * 0.8;
        let snare = crack.run(noise()) * (-s * 22.0).exp() * if t > 0.25 { 0.9 } else { 0.0 };
        let click = tick.run(noise()) * (-k * 400.0).exp() * 0.8;
        let hat = sizzle.run(noise()) * (-h * 60.0).exp() * 0.4;
        let held = (2.0 * PI * 82.0 * t).sin() * 0.12 + (2.0 * PI * 2_000.0 * t).sin() * 0.02;
        kick + click + snare + hat + held
    };
    (0..RATE * seconds).map(sample).collect()
}

/// Times of all kicks and snares.
#[cfg(test)]
fn hits(song: impl Iterator<Item = f32>) -> [Vec<f32>; 2] {
    let mut drums = Drums::new();
    let mut times = [Vec::new(), Vec::new()];
    for (i, x) in song.enumerate() {
        let t = i as f32 / RATE as f32;
        drums.push(x);
        for (hit, times) in [&mut drums.kick_hit, &mut drums.snare_hit].into_iter().zip(&mut times) {
            if std::mem::take(hit) > 0.0 && times.last().is_none_or(|last| t - last > 0.05) {
                times.push(t);
            }
        }
    }
    times
}

#[test]
fn tells_kicks_snares_and_hats_apart() {
    let [kicks, snares] = hits(drum_song(2).into_iter());
    let near = |got: &[f32], want: [f32; 4]| got.len() == 4 && got.iter().zip(want).all(|(g, w)| (g - w).abs() < 0.03);
    assert!(near(&kicks, [0.0, 0.5, 1.0, 1.5]), "kicks {kicks:?}");
    assert!(near(&snares, [0.25, 0.75, 1.25, 1.75]), "snares {snares:?}");
}

#[test]
fn volume_makes_no_difference() {
    let song = drum_song(8);
    // Volume changes after 2 s. From 5 s on, everything must be as if it never did.
    let listen = |volume: f32| {
        let mut level = Level::new(0.3);
        let even: Vec<f32> = song
            .iter()
            .enumerate()
            .map(|(i, x)| level.even(x * if i < 2 * RATE as usize { 1.0 } else { volume }))
            .collect();
        let mut analyzer = Analyzer::new();
        let mut bands = [0.0; BANDS];
        for end in (N..even.len()).step_by(RATE as usize / 60) {
            bands = analyzer.run(|i| even[end - N + i], 1.0 / 60.0);
        }
        let hits = hits(even.into_iter()).map(|times| times.iter().filter(|&&t| t > 4.9).count());
        (bands, hits)
    };
    let (bands, count) = listen(1.0);
    // The snares are random noise, and now and then one is too odd to count.
    assert!(count[0] == 6 && count[1] >= 5, "{count:?}");
    for volume in [4f32, 0.1, 0.01, 0.001] {
        let (b, c) = listen(volume);
        assert!(
            c[0] == count[0] && c[1].abs_diff(count[1]) <= 1,
            "hits at {volume}: {c:?}, not {count:?}"
        );
        let off = b.iter().zip(bands).map(|(b, a)| (b - a).abs()).fold(0.0, f32::max);
        assert!(off < 0.12, "wave differs by {off} at {volume}");
    }
}

#[test]
fn silence_keeps_the_level() {
    let mut level = Level::new(0.5);
    let loudest = (0..RATE * 5)
        .map(|i| level.even(if i % 2 == 0 { 1e-5 } else { -1e-5 }).abs())
        .fold(0.0, f32::max);
    assert!(loudest < 1e-3 && level.top > 0.15, "{loudest} {}", level.top);
}

#[test]
fn range_and_sensitivity_decide_what_counts() {
    // Soft 200 Hz thumps between loud ones, twice a second.
    let hits = |low: f32, high: f32, sensitivity: f32| {
        let mut onset = Onset::new(44.0, 106.0, 0.045, 1.6, 0.1);
        onset.tune(low, high, sensitivity);
        let mut hits = 0;
        for i in 0..RATE * 3 {
            let t = i as f32 / RATE as f32;
            let (beat, loud) = (t.rem_euclid(0.5), if t.rem_euclid(1.0) < 0.5 { 0.8 } else { 0.2 });
            onset.push((2.0 * PI * 200.0 * beat).sin() * (-beat * 25.0).exp() * loud);
            hits += u32::from(onset.since == 0);
        }
        hits
    };
    assert_eq!(hits(150.0, 270.0, 0.5), 3, "loud ones only");
    assert_eq!(hits(150.0, 270.0, 0.9), 6, "soft ones too");
    assert_eq!(hits(25.0, 40.0, 0.5), 0, "outside the range");
}
