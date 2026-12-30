import { Loader } from "../components/Loader";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "../Icon";
import { clock, dateKey, midnight, shift } from "../calendar/model";
import { useCalendar } from "../calendar/useCalendar";
import { Page } from "../layout/Page";
import { usePages } from "../layout/PageSettings";
import type { MoneyTab, PageId } from "../layout/pages";
import { formatMoney } from "../money/money";
import type { MoneyState } from "../money/useMoney";
import { usePlayers } from "../music/usePlayers";
import type { useNotes } from "../notes/store";
import { WeatherSummary } from "../weather/Conditions";
import { useWeather } from "../weather/useWeather";
import { degrees } from "../weather/weather";
import { greeting, spending, week, type Row } from "./day";
import "./today.css";

interface Props {
  store?: ReturnType<typeof useNotes>;
  reveal?: (id: string) => void;
  money: MoneyState;
  select: (page: PageId) => void;
  openCalendar: (day: Date) => void;
  openMoney: (tab: MoneyTab) => void;
}

const fullDay = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const shortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });

function useMinute() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      setNow(new Date());
      timer = window.setTimeout(tick, 60_000 - Date.now() % 60_000);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  return now;
}

function Forecast({ open }: { open: () => void }) {
  const weather = useWeather();
  if (!weather.city) return <button onClick={open}><Icon name="weather" />Choose a city for weather</button>;
  const daily = weather.data?.daily;
  const temp = (value: number) => degrees(value, weather.fahrenheit) + "°";
  return <button className="today-forecast" onClick={open}>
    <span><WeatherSummary {...weather} /></span>
    {daily && <small>High {temp(daily.temperature_2m_max[0])}　Low {temp(daily.temperature_2m_min[0])}
      {daily.precipitation_probability_max[0] != null && "　Rain " + daily.precipitation_probability_max[0] + "%"}</small>}
    {weather.failed && <small>{daily ? "Saved forecast" : "Weather unavailable"}</small>}
  </button>;
}

function Playing({ open }: { open: () => void }) {
  const { player, control, error } = usePlayers();
  if (!player?.title) return null;
  return <div className="today-song">
    <button onClick={open}>
      {player.cover ? <img src={player.cover} alt="" /> : <Icon name="music" />}
      <span>{player.title}<small>{player.artist || player.source}</small></span>
    </button>
    {player.toggle && <button aria-label={player.playing ? "Pause" : "Play"} onClick={() => control(player.playing ? "pause" : "play")}>
      <Icon name={player.playing ? "pause" : "play"} />
    </button>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

function when(row: Row, day: Date, now: Date) {
  if (row.late && row.at < day) return shortDay.format(row.at);
  if (row.item.kind === "bill") return "Bill";
  if (row.allDay) return "All day";
  if (row.item.kind === "event" && row.at <= now && day <= now) return "Now";
  return row.at < day ? "Continues" : clock(row.at);
}

export default function TodayPage({ store, reveal, money, select, openCalendar, openMoney }: Props) {
  const { enabled } = usePages();
  const now = useMinute();
  const today = dateKey(now);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => shift(midnight(today), i)), [today]);
  const [picked, pick] = useState("");
  const day = days.find(d => dateKey(d) === picked) ?? days[0];
  const calendar = useCalendar(days, enabled("calendar"));
  const tasks = enabled("tasks") ? store : undefined;
  const bills = enabled("money-bills") ? money.data?.bills : undefined;
  const budget = enabled("money-budget") ? money.data : undefined;
  const usesMoney = enabled("money-budget") || enabled("money-bills");
  const loading = tasks?.status === "loading" || calendar.status === "Syncing…" || (usesMoney && !money.data && !money.error);
  const incomplete = tasks?.status === "error" || calendar.error || (usesMoney && money.error);
  const plan = useMemo(() => week(days, now, calendar.calendars, tasks?.notes ?? [], bills ?? []),
    [days, now, calendar.calendars, tasks?.notes, bills]);
  const rows = plan.get(dateKey(day))!;
  const late = rows.filter(r => r.late);
  const upcoming = rows.filter(r => !r.late);
  const next = plan.get(today)!.find(r => !r.allDay && r.at > now);
  const { hello, line } = greeting(now);
  const spent = useMemo(() => budget && spending(budget.entries, today), [budget, today]);

  function open({ item }: Row, date: Date) {
    if (item.kind === "task") reveal?.(item.task.note.Id);
    else if (item.kind === "bill") openMoney("money-bills");
    else openCalendar(date);
  }

  function renderRow(row: Row, index: number) {
    const { item } = row;
    const task = item.kind === "task" ? item.task : undefined;
    const time = when(row, day, now);
    return <div className="today-row" key={index} data-late={row.late}>
      <time title={row.at.toLocaleString()}>{time}</time>
      {task ? <input type="checkbox" checked={false} aria-label={"Complete " + row.title}
        onChange={() => store?.update(task.note, { Items: task.note.Items.map((value, i) =>
          i === task.index ? { ...value, Done: true } : value) })} />
        : item.kind === "event" ? <i style={{ backgroundColor: item.color }} /> : <Icon name="receipt" />}
      <button onClick={() => open(row, day)}>
        <span>{row.title}<small>{item.kind === "event" && !row.allDay && item.end <= shift(day, 1)
          ? "Until " + clock(item.end) + " · " : ""}{row.detail}</small></span>
        <Icon name="chevron" />
      </button>
    </div>;
  }

  return <Page title="Today">
    <div className="today-view">
      <header className="today-hello">
        <svg viewBox="0 0 640 180" preserveAspectRatio="xMidYMax slice" aria-hidden="true" fill="currentColor">
          <circle cx="336" cy="112" r="67" opacity=".06" />
          <circle cx="336" cy="112" r="49" opacity=".11" />
          <circle cx="336" cy="112" r="34" opacity=".52" />
          <path opacity=".13" d="M0 113 Q100 73 222 119 T430 128 T640 82 V180 H0Z" />
          <path opacity=".16" d="M0 164 Q128 197 273 132 T486 143 T640 133 V180 H0Z" />
          <path opacity=".25" d="M0 144 Q140 118 278 158 T527 148 T640 119 V180 H0Z" />
        </svg>
        <div><time>{fullDay.format(now)}</time><h2>{hello}</h2><p>{line}</p></div>
        <time className="today-clock">{clock(now)}</time>
      </header>
      <div className="today-layout">
        <section className="today-agenda">
          <div className="today-week" role="group" aria-label="Next seven days">
            {days.map(d => {
              const key = dateKey(d);
              const count = plan.get(key)!.length;
              return <button key={key} aria-pressed={day === d} aria-current={key === today ? "date" : undefined}
                aria-label={fullDay.format(d) + ", " + count + " items"} onClick={() => pick(key)}>
                {key === today ? "Today" : weekday.format(d)}<strong>{d.getDate()}</strong>
                <span>{Array.from({ length: Math.min(count, 3) }, (_, i) => <i key={i} />)}</span>
              </button>;
            })}
          </div>
          <div className="today-heading"><h2>{day === days[0] ? "On the agenda" : fullDay.format(day)}</h2>
            {enabled("calendar") && <button onClick={() => openCalendar(day)}><Icon name="calendar" />Calendar</button>}
            {tasks && <button onClick={() => select("tasks")}><Icon name="check" />Tasks</button>}
          </div>
          {calendar.error && <button role="alert" onClick={() => openCalendar(day)}>Couldn’t sync events. Open Calendar</button>}
          {tasks?.status === "error" && <button role="alert" onClick={tasks.reload}>Couldn’t load tasks. Retry</button>}
          {tasks?.failed && <button role="alert" onClick={tasks.retrySave}>Unsaved changes. Retry saving</button>}
          {money.error && usesMoney &&
            <button role="alert" onClick={money.retry}>Couldn’t load Money. Retry</button>}
          {loading && <Loader label="Updating agenda…" />}
          {upcoming.map(renderRow)}
          {!rows.length && !incomplete && !loading &&
            <p className="today-empty">Nothing scheduled {day === days[0] ? "for the rest of today" : "for this day"}.</p>}
          {late.length > 0 && <details open><summary>Overdue · {late.length}</summary>{late.map(renderRow)}</details>}
        </section>
        <aside className="today-side">
          {next && <button className="today-next" onClick={() => open(next, days[0])}>
            <small>Next up · {clock(next.at)}</small><strong>{next.title}</strong>
            <small>In {Math.ceil((+next.at - +now) / 60000)} min</small>
          </button>}
          {enabled("weather") && <Forecast open={() => select("weather")} />}
          {budget && spent && <button className="today-spent" onClick={() => openMoney("money-budget")}>
            <span>Spent today</span><strong>{formatMoney(spent.today, budget.currency)}</strong>
            <small>This month</small><small>{formatMoney(spent.month, budget.currency)}</small>
          </button>}
          {bills && <button onClick={() => openMoney("money-bills")}><Icon name="receipt" />Bills
            <small>{bills.filter(b => b.due <= today).length} due or overdue</small></button>}
          {enabled("music") && <Playing open={() => select("music")} />}
        </aside>
      </div>
    </div>
  </Page>;
}
