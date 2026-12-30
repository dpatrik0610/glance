import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import { Stopwatch } from "./StopwatchPanel";
import { useTimers } from "./TimerProvider";
import { clockText, parseDuration, parseSetting, type Clock, type Pomodoro, type Timer } from "./schedule";
import { useNow } from "./useNow";
import "./timer.css";

function Field({ label, value, hint, commit }: {
  label: string;
  value: string;
  hint?: string;
  commit: (text: string) => void;
}) {
  return <input key={value} aria-label={label} title={hint ?? label} defaultValue={value}
    onFocus={e => e.currentTarget.select()}
    onKeyDown={e => {
      if (e.key === "Escape") e.currentTarget.value = value;
      if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
    }}
    onBlur={e => {
      if (e.target.value !== value) commit(e.target.value);
      e.target.value = value;
    }} />;
}

function Countdown({ clock, length, now, ready = false }: {
  clock: Clock; length: number; now: number; ready?: boolean;
}) {
  const ms = clock.ends === null ? clock.left || length : clock.ends - now;
  return <>
    <span role="timer" className="watch-time">{clockText(ms)}</span>
    <progress aria-label="Time remaining" max={length} value={ready ? 0 : Math.max(0, ms)} />
  </>;
}

function TimerCard({ timer, now }: { timer: Timer; now: number }) {
  const { send } = useTimers();
  const { name, id, clock, length } = timer;
  const toggle = clock.ends !== null ? "Pause" : clock.left ? "Resume" : "Start";
  return (
    <article className="timer-card" aria-label={name || "Timer"} data-idle={toggle === "Start"}>
      <Field label="Timer name" value={name} commit={name => send({ type: "rename", id, name })} />
      <Countdown clock={clock} length={length} now={now} />
      <Field label="Timer length" value={clockText(length)} hint="25 = 25 minutes, 1:30 = 90 seconds, 1:00:00 = an hour"
        commit={text => {
          const duration = parseDuration(text);
          if (duration && duration !== length) send({ type: "length", id, length: duration });
        }} />
      <div className="watch-actions">
        <button title={toggle} aria-label={toggle} onClick={() => send({ type: "toggle", id })}>
          <Icon name={clock.ends === null ? "play" : "pause"} />
        </button>
        <button title="Reset" aria-label="Reset" onClick={() => send({ type: "reset", id })}><Icon name="refresh" /></button>
        <button title="Delete timer" aria-label="Delete timer" onClick={() => send({ type: "delete", id })}><Icon name="trash" /></button>
      </div>
    </article>
  );
}

const phases = { work: "Work", short: "Short break", long: "Long break" };
const settings = [["work", "Work"], ["short", "Break"], ["long", "Long break"], ["every", "Long every"]] as const;

function PomodoroPanel({ pomo, now }: { pomo: Pomodoro; now: number }) {
  const { send } = useTimers();
  const { phase, done, clock } = pomo;
  return (
    <section className="pomodoro" aria-label="Pomodoro" data-break={phase === "short" || phase === "long"}>
      <header><h2>Pomodoro</h2>{phase && <span>{done} {done === 1 ? "round" : "rounds"} done</span>}</header>
      <p className="details">{phase ? phases[phase] : "Ready"}</p>
      <Countdown clock={clock} length={pomo[phase ?? "work"]} now={now} ready={!phase} />
      <div className="watch-actions">
        <button className="primary" onClick={() => send({ type: "startPause" })}>
          {!phase ? "Start" : clock.ends === null ? "Resume" : "Pause"}
        </button>
        <button disabled={!phase} onClick={() => send({ type: "skip" })}>Skip</button>
        <button disabled={!phase} onClick={() => send({ type: "stop" })}>Stop</button>
      </div>
      <div className="pomo-settings">
        {settings.map(([field, label]) => (
          <label key={field}>{label}
            <Field label={label} value={String(field === "every" ? pomo.every : +(pomo[field] / 60000).toFixed(5))}
              hint={field === "every" ? "Work rounds between long breaks" : label + " in minutes"}
              commit={text => {
                const value = parseSetting(field, text);
                if (value && value !== pomo[field]) send({ type: "configure", field, value });
              }} />
          </label>
        ))}
      </div>
    </section>
  );
}

export default function TimerPage() {
  const { schedule, deadline, error, send } = useTimers();
  const now = useNow(deadline, 1000, schedule);
  return (
    <Page title="Timer">
      <div className="timer-page">
        <section aria-label="Timers">
          <header>
            <h2>Timers</h2>
            <button disabled={!schedule} aria-label="New timer" onClick={() => send({ type: "add", id: crypto.randomUUID() })}>
              <Icon name="plus" />Timer
            </button>
          </header>
          {error && <p role="alert" className="danger">{error}</p>}
          <p className="details">Alerts work while Glance is in the tray.</p>
          {schedule?.timers.length === 0 && <div className="timer-empty">
            <Icon name="timer" />
            <p>Add a timer and give it a name.</p>
            <p className="details">Enter 25 for 25 minutes or 1:30 for 90 seconds.</p>
          </div>}
          <div className="timer-grid">
            {schedule?.timers.map(timer => <TimerCard key={timer.id} timer={timer} now={now} />)}
          </div>
        </section>
        <div>
          <Stopwatch />
          {schedule && <PomodoroPanel pomo={schedule.pomo} now={now} />}
        </div>
      </div>
    </Page>
  );
}
