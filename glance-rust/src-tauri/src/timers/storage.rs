use super::model::{Clock, Phase, Pomodoro, Schedule, Timer};
use serde::Deserialize;
use std::{fs, io, path::Path};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct LegacyTimer {
    id: String,
    name: String,
    seconds: f64,
    ends: Option<String>,
    left: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Legacy {
    timers: Vec<LegacyTimer>,
    work: f64,
    short_break: f64,
    long_break: f64,
    long_every: u32,
    phase: String,
    phase_ends: Option<String>,
    phase_left: f64,
    done: u32,
}

fn clock(ends: Option<String>, left: f64) -> io::Result<Clock> {
    let ends = ends
        .map(|s| {
            OffsetDateTime::parse(&s, &Rfc3339)
                .map(|date| (date.unix_timestamp_nanos() / 1_000_000).max(0) as u64)
                .map_err(io::Error::other)
        })
        .transpose()?;
    Ok(Clock {
        ends,
        left: (left * 1000.).round() as u64,
    })
}

fn import(raw: &str) -> io::Result<Schedule> {
    let data: Legacy = serde_json::from_str(raw.trim_start_matches('\u{feff}'))?;
    let timers = data
        .timers
        .into_iter()
        .map(|t| {
            Ok(Timer {
                id: t.id,
                name: t.name,
                length: (t.seconds * 1000.).round() as u64,
                clock: clock(t.ends, t.left)?,
            })
        })
        .collect::<io::Result<_>>()?;
    let pomo = Pomodoro {
        work: (data.work * 60000.).round().max(1000.) as u64,
        short: (data.short_break * 60000.).round().max(1000.) as u64,
        long: (data.long_break * 60000.).round().max(1000.) as u64,
        every: data.long_every,
        done: data.done,
        phase: match data.phase.as_str() {
            "work" => Some(Phase::Work),
            "short" => Some(Phase::Short),
            "long" => Some(Phase::Long),
            "" => None,
            _ => return Err(io::Error::other("Unknown Pomodoro phase")),
        },
        clock: clock(data.phase_ends, data.phase_left)?,
    };
    Ok(Schedule {
        timers,
        pomo,
        disabled: false,
    })
}

pub(super) fn load(path: &Path, legacy: &Path) -> io::Result<Schedule> {
    let schedule: Schedule = if path.try_exists()? {
        serde_json::from_slice(&fs::read(path)?)?
    } else if legacy.try_exists()? {
        let data = import(&fs::read_to_string(legacy)?)?;
        data.validate().map_err(io::Error::other)?;
        save(path, &data)?;
        data
    } else {
        Schedule::default()
    };
    schedule.validate().map_err(io::Error::other)?;
    Ok(schedule)
}

pub(super) fn save(path: &Path, schedule: &Schedule) -> io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("Invalid timer path"))?;
    fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut temp, schedule)?;
    temp.persist(path)?;
    Ok(())
}
