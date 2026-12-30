use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
pub(super) struct Clock {
    pub ends: Option<u64>,
    pub left: u64,
}

impl Clock {
    fn toggle(&mut self, now: u64, length: u64) {
        if let Some(end) = self.ends.take() {
            self.left = end.saturating_sub(now);
        } else {
            self.ends = Some(now + if self.left > 0 { self.left } else { length });
            self.left = 0;
        }
    }

    fn due(self, now: u64) -> bool {
        self.ends.is_some_and(|end| end <= now)
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Timer {
    pub id: String,
    pub name: String,
    pub length: u64,
    pub clock: Clock,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Phase {
    Work,
    Short,
    Long,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Pomodoro {
    pub work: u64,
    pub short: u64,
    pub long: u64,
    pub every: u32,
    pub done: u32,
    pub phase: Option<Phase>,
    pub clock: Clock,
}

impl Default for Pomodoro {
    fn default() -> Self {
        Self {
            work: 1_500_000,
            short: 300_000,
            long: 900_000,
            every: 4,
            done: 0,
            phase: None,
            clock: Clock::default(),
        }
    }
}

impl Pomodoro {
    fn length(&self) -> u64 {
        match self.phase {
            Some(Phase::Short) => self.short,
            Some(Phase::Long) => self.long,
            _ => self.work,
        }
    }

    fn advance(&mut self, now: u64) {
        self.phase = Some(match self.phase {
            None => return,
            Some(Phase::Work) => {
                self.done = self.done.saturating_add(1);
                if self.done.is_multiple_of(self.every) {
                    Phase::Long
                } else {
                    Phase::Short
                }
            }
            _ => Phase::Work,
        });
        self.clock = Clock {
            ends: Some(now + self.length()),
            left: 0,
        };
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub(crate) struct Schedule {
    pub(super) timers: Vec<Timer>,
    pub(super) pomo: Pomodoro,
    pub(super) disabled: bool,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Action {
    Sync { enabled: bool },
    Add { id: String },
    Rename { id: String, name: String },
    Length { id: String, length: u64 },
    Toggle { id: String },
    Reset { id: String },
    Delete { id: String },
    StartPause,
    Skip,
    Stop,
    Configure { field: String, value: u64 },
}

#[derive(Clone, Serialize)]
pub(crate) struct Alert {
    pub(super) target: &'static str,
    pub(super) label: String,
    pub(super) headline: String,
    pub(super) side: String,
    pub(super) duration: Option<u64>,
}

impl Schedule {
    pub(super) fn validate(&self) -> Result<(), &'static str> {
        let p = &self.pomo;
        let mut ids = std::collections::HashSet::new();
        if !(1..=99).contains(&p.every)
            || [p.work, p.short, p.long]
                .iter()
                .any(|v| !(1000..=36_000_000).contains(v))
            || p.clock.left > 36_000_000
            || (p.phase.is_none() && (p.clock.ends.is_some() || p.clock.left != 0))
            || self.timers.iter().any(|t| {
                t.id.is_empty()
                    || !ids.insert(&t.id)
                    || !(1..=8_000_000_000_000_000).contains(&t.length)
                    || t.clock.left > t.length
            })
        {
            return Err("Invalid timer data");
        }
        Ok(())
    }

    fn timer(&mut self, id: &str) -> Result<&mut Timer, &'static str> {
        self.timers
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or("Timer no longer exists")
    }

    pub(super) fn apply(&mut self, action: Action, now: u64) -> Result<(), &'static str> {
        let p = &mut self.pomo;
        match action {
            Action::Sync { enabled } => self.disabled = !enabled,
            Action::Add { id } => self.timers.push(Timer {
                id,
                name: format!("Timer {}", self.timers.len() + 1),
                length: 300_000,
                clock: Clock::default(),
            }),
            Action::Rename { id, name } => self.timer(&id)?.name = name,
            Action::Length { id, length } => {
                let t = self.timer(&id)?;
                if t.length != length {
                    t.length = length;
                    t.clock = Clock::default();
                }
            }
            Action::Toggle { id } => {
                let t = self.timer(&id)?;
                t.clock.toggle(now, t.length);
                t.clock.left = t.clock.left.min(t.length);
            }
            Action::Reset { id } => self.timer(&id)?.clock = Clock::default(),
            Action::Delete { id } => self.timers.retain(|t| t.id != id),
            Action::StartPause => {
                p.phase.get_or_insert(Phase::Work);
                p.clock.toggle(now, p.length());
                p.clock.left = p.clock.left.min(36_000_000);
            }
            Action::Skip => p.advance(now),
            Action::Stop => {
                p.phase = None;
                p.done = 0;
                p.clock = Clock::default();
            }
            Action::Configure { field, value } => match field.as_str() {
                "work" => p.work = value,
                "short" => p.short = value,
                "long" => p.long = value,
                "every" if value <= 99 => p.every = value as u32,
                _ => return Err("Invalid Pomodoro setting"),
            },
        }
        self.validate()
    }

    pub(super) fn next(&self) -> Option<u64> {
        if self.disabled {
            return None;
        }
        self.timers
            .iter()
            .filter_map(|t| t.clock.ends)
            .chain(self.pomo.clock.ends)
            .min()
    }

    pub(super) fn expire(&mut self, now: u64) -> Vec<Alert> {
        let mut alerts = Vec::new();
        if self.disabled {
            return alerts;
        }
        for t in &mut self.timers {
            if t.clock.due(now) {
                t.clock = Clock::default();
                alerts.push(Alert {
                    target: "timer",
                    label: if t.name.trim().is_empty() {
                        "Timer".into()
                    } else {
                        format!("Timer · {}", t.name)
                    },
                    headline: "Time’s up".into(),
                    side: "Length".into(),
                    duration: Some(t.length),
                });
            }
        }
        let p = &mut self.pomo;
        if p.clock.due(now) {
            p.advance(now);
            let work = matches!(p.phase, Some(Phase::Work));
            alerts.push(Alert {
                target: "timer",
                label: "Pomodoro".into(),
                headline: if work {
                    "Break’s over"
                } else {
                    "Time for a break"
                }
                .into(),
                side: if work { "Work" } else { "Break" }.into(),
                duration: Some(p.length()),
            });
        }
        alerts
    }
}
