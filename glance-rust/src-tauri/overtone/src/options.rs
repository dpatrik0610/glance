//! Everything the user can tune. Values are atomics, so the audio and drawing threads read them without locks.
use std::path::PathBuf;
use std::sync::Once;
use std::sync::atomic::{AtomicU32, Ordering};

#[derive(Clone, Copy, PartialEq, serde::Serialize)]
pub enum Unit {
    /// Frequency on a logarithmic scale.
    Hz,
    Percent,
    Decibels,
    Seconds,
}

#[derive(serde::Serialize)]
pub struct Opt {
    /// Name in the options file.
    pub key: &'static str,
    pub label: &'static str,
    pub unit: Unit,
    pub min: f32,
    pub max: f32,
    pub default: f32,
}

const fn opt(key: &'static str, label: &'static str, unit: Unit, min: f32, max: f32, default: f32) -> Opt {
    Opt {
        key,
        label,
        unit,
        min,
        max,
        default,
    }
}

pub const KICK_LOW: usize = 0;
pub const KICK_HIGH: usize = 1;
pub const KICK_SENSITIVITY: usize = 2;
pub const KICK_PULSE: usize = 3;
pub const SNARE_LOW: usize = 4;
pub const SNARE_HIGH: usize = 5;
pub const SNARE_SENSITIVITY: usize = 6;
pub const SNARE_GLOW: usize = 7;
pub const REACTIVITY: usize = 8;
pub const SMOOTHING: usize = 9;
pub const DETAIL: usize = 10;
pub const BEHIND_LYRICS: usize = 11;
pub const BACKGROUND: usize = 12;
pub const LYRICS_SHIFT: usize = 13;
/// A switch: 0 is off, 1 is on.
pub const HIDE_ON_FULLSCREEN: usize = 14;
pub const SCALE_Y: usize = 15;
pub const COUNT: usize = 16;

pub const TABLE: [Opt; COUNT] = [
    opt("kick_low", "Kick range", Unit::Hz, 25.0, 400.0, 44.0),
    opt("kick_high", "Kick range", Unit::Hz, 25.0, 400.0, 106.0),
    opt("kick_sensitivity", "Sensitivity", Unit::Percent, 0.0, 1.0, 0.5),
    opt("kick_pulse", "Cover pulse", Unit::Percent, 0.0, 2.0, 1.0),
    opt("snare_low", "Snare and clap range", Unit::Hz, 300.0, 12_000.0, 1_530.0),
    opt("snare_high", "Snare and clap range", Unit::Hz, 300.0, 12_000.0, 4_420.0),
    opt("snare_sensitivity", "Sensitivity", Unit::Percent, 0.0, 1.0, 0.5),
    opt("snare_glow", "Lyrics glow", Unit::Percent, 0.0, 2.0, 1.0),
    opt("reactivity", "Reactivity", Unit::Percent, 0.2, 3.0, 1.0),
    opt("smoothing", "Smoothing", Unit::Percent, 0.0, 1.0, 0.5),
    opt("detail", "Quiet sounds down to", Unit::Decibels, -50.0, -12.0, -26.0),
    opt("behind_lyrics", "Visible behind lyrics", Unit::Percent, 0.0, 1.0, 0.25),
    opt("background", "Background", Unit::Percent, 0.0, 1.0, 0.5),
    opt("lyrics_shift", "Lyrics timing", Unit::Seconds, -3.0, 3.0, 0.0),
    opt("hide_on_fullscreen", "Hide on fullscreen", Unit::Percent, 0.0, 1.0, 1.0),
    opt("scale_y", "Scale on Y", Unit::Percent, 0.5, 2.0, 1.0),
];

/// A range never gets narrower than this ratio, so its filter stays usable.
const MIN_RATIO: f32 = 1.3;

static VALUES: [AtomicU32; COUNT] = {
    let mut values = [const { AtomicU32::new(0) }; COUNT];
    let mut i = 0;
    while i < COUNT {
        values[i] = AtomicU32::new(TABLE[i].default.to_bits());
        i += 1;
    }
    values
};

pub fn get(i: usize) -> f32 {
    f32::from_bits(VALUES[i].load(Ordering::Relaxed))
}

pub fn is_on(i: usize) -> bool {
    get(i) > 0.5
}

pub fn set(i: usize, value: f32) {
    let value = match i {
        KICK_LOW | SNARE_LOW => value.min(get(i + 1) / MIN_RATIO),
        KICK_HIGH | SNARE_HIGH => value.max(get(i - 1) * MIN_RATIO),
        _ => value,
    };
    VALUES[i].store(value.clamp(TABLE[i].min, TABLE[i].max).to_bits(), Ordering::Relaxed);
}

pub fn reset() {
    for (value, opt) in VALUES.iter().zip(&TABLE) {
        value.store(opt.default.to_bits(), Ordering::Relaxed);
    }
}

fn appdata() -> std::io::Result<PathBuf> {
    let root = std::env::var_os("APPDATA").ok_or_else(|| std::io::Error::other("Missing APPDATA"))?;
    Ok(PathBuf::from(root))
}

pub fn load() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        let Ok(root) = appdata() else { return };
        let path = root.join("Glance/overtone.txt");
        let path = if path.exists() {
            path
        } else {
            root.join("Overtone/options.txt")
        };
        if let Ok(text) = std::fs::read_to_string(path) {
            for (value, new) in VALUES.iter().zip(parse(&text)) {
                value.store(new.to_bits(), Ordering::Relaxed);
            }
        }
    });
}

#[derive(serde::Serialize)]
pub struct Setting {
    #[serde(flatten)]
    option: &'static Opt,
    value: f32,
}

pub fn settings() -> Vec<Setting> {
    load();
    TABLE
        .iter()
        .enumerate()
        .map(|(i, option)| Setting { option, value: get(i) })
        .collect()
}

pub fn update(key: &str, value: f32) -> std::result::Result<(), String> {
    load();
    if key == "reset" {
        reset();
        super::STALE.store(true, Ordering::Relaxed);
    } else {
        let i = TABLE.iter().position(|o| o.key == key).ok_or("Unknown option")?;
        if !value.is_finite() {
            return Err("Invalid value".into());
        }
        set(i, value);
        if i == SCALE_Y {
            super::STALE.store(true, Ordering::Relaxed);
        }
    }
    let folder = appdata().map_err(|e| e.to_string())?.join("Glance");
    let text: String = (0..COUNT).map(|i| format!("{} {}\n", TABLE[i].key, get(i))).collect();
    std::fs::create_dir_all(&folder)
        .and_then(|_| std::fs::write(folder.join("overtone.txt"), text))
        .map_err(|e| e.to_string())
}

/// Unknown names and broken values fall back to the defaults.
fn parse(text: &str) -> [f32; COUNT] {
    let mut values = TABLE.map(|o| o.default);
    for (key, value) in text.lines().filter_map(|l| l.split_once(' ')) {
        if let (Some(i), Ok(v)) = (TABLE.iter().position(|o| o.key == key), value.trim().parse::<f32>())
            && v.is_finite()
        {
            values[i] = v.clamp(TABLE[i].min, TABLE[i].max);
        }
    }
    for low in [KICK_LOW, SNARE_LOW] {
        if values[low + 1] < values[low] * MIN_RATIO * 0.999 {
            (values[low], values[low + 1]) = (TABLE[low].default, TABLE[low + 1].default);
        }
    }
    values
}

#[test]
fn reads_only_sane_options() {
    let got = parse("kick_low 60\nkick_high 300\nsmoothing NaN\nreactivity 99\nnonsense 4\nsnare_low 9000\ndetail\n");
    assert_eq!((got[KICK_LOW], got[KICK_HIGH]), (60.0, 300.0));
    assert_eq!((got[SMOOTHING], got[REACTIVITY]), (0.5, 3.0));
    // A low end above the high end makes no sense: both go back to the defaults.
    assert_eq!((got[SNARE_LOW], got[SNARE_HIGH]), (1_530.0, 4_420.0));
}

#[test]
fn scale_defaults_and_limits() {
    assert_eq!(parse("")[SCALE_Y], 1.0);
    assert_eq!(parse("scale_y 3")[SCALE_Y], 2.0);
    assert_eq!(parse("scale_y -1")[SCALE_Y], 0.5);
}
