use super::{
    model::{Action, Phase, Schedule},
    storage,
};

fn countdown() -> Schedule {
    let mut schedule = Schedule::default();
    schedule.apply(Action::Add { id: "tea".into() }, 0).unwrap();
    schedule
        .apply(
            Action::Length {
                id: "tea".into(),
                length: 3000,
            },
            0,
        )
        .unwrap();
    schedule
        .apply(Action::Toggle { id: "tea".into() }, 100)
        .unwrap();
    schedule
}

#[test]
fn pause_resume_and_reset_preserve_duration() {
    let mut s = countdown();
    s.apply(Action::Toggle { id: "tea".into() }, 2100).unwrap();
    assert_eq!(s.next(), None);
    assert_eq!(s.timers[0].clock.left, 1000);
    s.apply(Action::Toggle { id: "tea".into() }, 6000).unwrap();
    assert_eq!(s.next(), Some(7000));
    s.apply(Action::Reset { id: "tea".into() }, 6100).unwrap();
    assert_eq!(s.timers[0].clock.left, 0);
    assert!(s.expire(7100).is_empty());
}

#[test]
fn changed_length_resets_only_that_timer() {
    let mut s = countdown();
    s.apply(Action::StartPause, 0).unwrap();
    s.apply(
        Action::Length {
            id: "tea".into(),
            length: 5000,
        },
        1000,
    )
    .unwrap();
    assert_eq!(s.next(), Some(1_500_000));
    s.apply(Action::Delete { id: "tea".into() }, 1000).unwrap();
    assert!(s.timers.is_empty());
}

#[test]
fn disabled_defers_simultaneous_alerts_across_restart() {
    let mut s = countdown();
    s.pomo.work = 3000;
    s.apply(Action::StartPause, 100).unwrap();
    s.apply(Action::Sync { enabled: false }, 1100).unwrap();
    assert_eq!(s.next(), None);
    assert!(s.expire(4000).is_empty());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("timers.json");
    storage::save(&path, &s).unwrap();
    let mut s = storage::load(&path, &dir.path().join("unused")).unwrap();
    s.apply(Action::Sync { enabled: true }, 6000).unwrap();
    assert_eq!(s.expire(6000).len(), 2);
    assert!(s.expire(6000).is_empty());
    assert_eq!(s.next(), Some(306000));
}

#[test]
fn pomodoro_handles_pauses_skips_and_long_breaks() {
    let mut s = Schedule::default();
    s.apply(
        Action::Configure {
            field: "every".into(),
            value: 2,
        },
        0,
    )
    .unwrap();
    s.apply(Action::StartPause, 1000).unwrap();
    s.apply(Action::StartPause, 2000).unwrap();
    assert_eq!(s.next(), None);
    s.apply(Action::StartPause, 9000).unwrap();
    assert_eq!(s.next(), Some(1508000));
    assert_eq!(s.expire(1508000).len(), 1);
    assert!(matches!(s.pomo.phase, Some(Phase::Short)));
    s.apply(Action::Skip, 1510000).unwrap();
    assert!(matches!(s.pomo.phase, Some(Phase::Work)));
    s.apply(Action::Skip, 1520000).unwrap();
    assert!(matches!(s.pomo.phase, Some(Phase::Long)));
    assert_eq!(s.pomo.done, 2);
    assert_eq!(s.expire(2420000).len(), 1);
    assert!(matches!(s.pomo.phase, Some(Phase::Work)));
    s.apply(Action::Stop, 2430000).unwrap();
    assert_eq!(s.next(), None);
    assert_eq!(s.pomo.done, 0);
}

#[test]
fn legacy_import_is_read_only_and_respects_time_zone_offsets() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new.json");
    let old = dir.path().join("old.json");
    let raw = r#"{"Timers":[{"Id":"x","Name":"test","Seconds":90,"Ends":"1970-01-01T01:01:30+01:00","Left":0}],"Work":25,"ShortBreak":5,"LongBreak":15,"LongEvery":4,"Phase":"short","PhaseLeft":1.5,"Done":2}"#;
    std::fs::write(&old, raw).unwrap();
    let mut s = storage::load(&path, &old).unwrap();
    assert_eq!(s.next(), Some(90000));
    assert_eq!(s.pomo.clock.left, 1500);
    assert_eq!(std::fs::read_to_string(&old).unwrap(), raw);
    s.timers.clear();
    storage::save(&path, &s).unwrap();
    assert!(storage::load(&path, &old).unwrap().timers.is_empty());
}

#[test]
fn invalid_settings_and_duplicate_ids_are_rejected() {
    let mut s = countdown();
    assert!(s.apply(Action::Add { id: "tea".into() }, 0).is_err());
    let mut s = Schedule::default();
    assert!(
        s.apply(
            Action::Configure {
                field: "every".into(),
                value: 0
            },
            0
        )
        .is_err()
    );
}

#[test]
fn editing_minutes_does_not_shorten_a_running_or_paused_phase() {
    let mut s = Schedule::default();
    s.apply(Action::StartPause, 0).unwrap();
    s.apply(
        Action::Configure {
            field: "work".into(),
            value: 60_000,
        },
        1000,
    )
    .unwrap();
    assert_eq!(s.next(), Some(1_500_000));
    s.apply(Action::StartPause, 2000).unwrap();
    assert_eq!(s.pomo.clock.left, 1_498_000);
    s.apply(Action::StartPause, 3000).unwrap();
    assert_eq!(s.next(), Some(1_501_000));
    s.apply(Action::Skip, 4000).unwrap();
    s.apply(Action::Skip, 5000).unwrap();
    assert_eq!(s.next(), Some(65_000));
}
