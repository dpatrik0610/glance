import { Loader } from "../components/Loader";
import { type CSSProperties, useMemo, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Page } from "../layout/Page";
import { Icon } from "../Icon";
import { Dialog } from "../components/Dialog";
import type { Note } from "../notes/model";
import { agenda, clock, dateKey, grid, shift, writable, type Calendar, type GoogleEvent } from "./model";
import { EventEditor } from "./EventEditor";
import { calendarVisibilityKey as key, useCalendar } from "./useCalendar";
import "./calendar.css";

const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
  getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number };
};
const firstDay = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1;
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const fullDay = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const monthName = new Intl.DateTimeFormat(undefined, { month: "long" });
export default function CalendarPage({ notes, reveal, initialDay }: { initialDay?: Date; notes: Note[]; reveal?: (id: string) => void }) {
  const [day, select] = useState(() => shift(initialDay ?? new Date(), 0));
  const month = day.getMonth(), year = day.getFullYear();
  const days = useMemo(() => grid(new Date(year, month, 1), firstDay), [year, month]);
  const { connected, setConnected, visibility, setVisibility, calendars, setCalendars, refresh,
    status, setStatus, error, setError } = useCalendar(days);
  const [busy, setBusy] = useState(false);
  const [disconnect, setDisconnect] = useState(false);
  const [editing, edit] = useState<{ event?: GoogleEvent; calendars: Calendar[] }>();
  const agendaByDay = useMemo(() => agenda(days, calendars, notes), [days, calendars, notes]);
  const rows = agendaByDay.get(dateKey(day)) ?? [];
  const today = dateKey(new Date());

  async function account(kind: "connect" | "disconnect") {
    setDisconnect(false);
    setBusy(true);
    setError("");
    try {
      if (!isTauri()) throw Error("Connect from the Glance desktop app.");
      const result = await invoke<boolean>("calendar", { action: { kind } });
      if (kind === "disconnect") {
        setConnected(false);
        setCalendars([]);
        setStatus("");
        setVisibility({});
        localStorage.removeItem(key);
      } else if (result) setConnected(true);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  function toggle(id: string, shown: boolean) {
    const next = { ...visibility, [id]: shown };
    setVisibility(next);
    if (!shown) setCalendars(list => list.map(c => c.id === id ? { ...c, events: undefined } : c));
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { setError("Cannot save calendar preferences."); }
  }

  return <Page title="Calendar">
    <div className="calendar-view">
      <section className="cal-month">
        <header>
          <h2>{monthName.format(day)} <span>{year}</span></h2>
          <button title="Previous month" onClick={() => select(new Date(year, month - 1, 1))}><Icon name="chevron" /></button>
          <button onClick={() => select(shift(new Date(), 0))}>Today</button>
          <button title="Next month" onClick={() => select(new Date(year, month + 1, 1))}><Icon name="chevron" /></button>
        </header>
        <div className="cal-grid" key={dateKey(days[0])}>
          {days.slice(0, 7).map(d => <span key={+d}>{weekday.format(d)}</span>)}
          {days.map(d => {
            const id = dateKey(d), entries = agendaByDay.get(id)!;
            return <button key={id} aria-label={fullDay.format(d) + ", " + entries.length + " items"}
              aria-current={id === today ? "date" : undefined} aria-pressed={id === dateKey(day)}
              data-outside={d.getMonth() !== month} onClick={() => select(d)}>
              <b>{d.getDate()}</b>
              <span>{entries.slice(0, 3).map((item, i) => <i key={i} style={{ background: item.color }} />)}
                {entries.length > 3 && "+" + (entries.length - 3)}</span>
              <small>{entries[0]?.title}</small>
            </button>;
          })}
        </div>
      </section>
      <aside className="cal-agenda">
        <header><h2>{fullDay.format(day)}</h2>
          {calendars.some(writable) && <button title="New event" aria-label="New event" onClick={() => edit({ calendars })}><Icon name="plus" />Event</button>}
        </header>
        <div className="cal-rows" key={dateKey(day)}>
          {!rows.length && <p className="details">Nothing scheduled</p>}
          {rows.map((entry, i) => <button key={i} data-done={entry.done} onClick={() => entry.event ? edit({ event: entry.event, calendars }) : reveal?.(entry.noteId!)}>
            <i style={{ background: entry.color }} />
            <span><small>{entry.allDay ? "All day" : entry.noteId ? clock(entry.start) :
              (entry.start < day ? "Continues" : clock(entry.start)) + " – " + (entry.end > shift(day, 1) ? "next day" : clock(entry.end))}</small>
              <strong>{entry.title}</strong><small>{entry.source}{entry.event?.location && " · " + entry.event.location}</small></span>
          </button>)}
        </div>
        <footer>
          {connected ? <>
            <header><h2>Calendars</h2><small role="status">{status === "Syncing…" ? <Loader label={status} /> : status}</small>
              <button title="Sync now" disabled={status === "Syncing…"} onClick={() => refresh(n => n + 1)}><Icon name="refresh" /></button>
            </header>
            {calendars.map(c => <label key={c.id}>
              <input type="checkbox" style={{ "--accent": c.backgroundColor } as CSSProperties} checked={visibility[c.id] ?? !!c.events}
                onChange={e => toggle(c.id, e.target.checked)} />{c.summary}
            </label>)}
            <button disabled={busy} onClick={() => setDisconnect(true)}>Disconnect</button>
          </> : <>
            <h2>Google Calendar</h2>
            <p className="details">Enable Calendar API in Google Cloud, choose your Desktop OAuth client JSON, then sign in through your browser.</p>
            <button className="cal-connect" disabled={busy} onClick={() => void account("connect")}>{busy ? <Loader label="Waiting for Google…" /> : "Connect Google Calendar"}</button>
          </>}
          {error && <p role="alert">{error}</p>}
        </footer>
      </aside>
    </div>
    {editing && <EventEditor day={day} calendars={editing.calendars} event={editing.event}
      close={changed => { edit(undefined); if (changed) refresh(n => n + 1); }} />}
    {disconnect && <Dialog label="Google Calendar" title="Disconnect this device?" action="Disconnect"
      onClose={() => setDisconnect(false)} onConfirm={() => void account("disconnect")}>
      Glance will forget the saved sign-in. Your Google events will stay intact.
    </Dialog>}
  </Page>;
}
