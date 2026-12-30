import { Loader } from "../components/Loader";
import { useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { GlanceMark } from "../components/GlanceMark";
import { clock, dateKey, midnight, shift, stamp, writable, type Calendar, type GoogleEvent } from "./model";
import "../components/dialog.css";

interface Props {
  day: Date;
  calendars: Calendar[];
  event?: GoogleEvent;
  close: (changed?: boolean) => void;
}

export function EventEditor({ day, calendars, event, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  const [allDay, setAllDay] = useState(!!event?.start.date);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cal = event ? calendars.find(c => c.events?.includes(event)) : undefined;
  const readOnly = !!event && (!cal || !writable(cal) || !!event.locked || (event.eventType ?? "default") !== "default");
  const start = event ? stamp(event.start) : day;
  const end = event ? stamp(event.end) : day;
  const custom = event?.reminders?.overrides ?? [];
  const reminder = event?.reminders?.useDefault ? "Calendar default" : custom.length ? custom.map(r => r.method + " · " + r.minutes + " min").join(", ") : "None";

  async function submit(data: FormData) {
    const field = (key: string) => String(data.get(key) ?? "");
    const existing = event && { id: event.id, etag: event.etag };
    const calendar = cal?.id ?? field("calendar");
    setError("");
    setBusy(true);
    try {
      const time = (key: string) => {
        const date = field(key);
        if (allDay) return key === "end" ? dateKey(shift(midnight(date), 1)) : date;
        const value = new Date(date + "T" + field(key + "Time"));
        if (clock(value) !== field(key + "Time")) throw Error("That local time doesn't exist. Choose another time.");
        const original = event && stamp(key === "start" ? event.start : event.end);
        if (original && !event?.start.date && dateKey(original) === date && clock(original) === clock(value)) return original.toISOString();
        return value.toISOString();
      };
      const draft = confirm ? undefined : {
        summary: field("title"), location: field("location"), description: field("description"),
        start: time("start"), end: time("end"), allDay, reminder: field("reminder") ? Number(field("reminder")) : null,
      };
      await invoke("calendar", { action: { kind: confirm ? "delete" : "save", calendar, existing, draft } });
      close(true);
    } catch (e) { setError(String(e)); setBusy(false); }
  }

  return <dialog className="glance-dialog cal-editor" ref={dialog} aria-label="Calendar event" data-danger={confirm}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <GlanceMark className="dialog-mark" />
    <form className="dialog-body" onSubmit={e => { e.preventDefault(); void submit(new FormData(e.currentTarget)); }}>
      <div className="dialog-label">{event?.recurringEventId ? "This occurrence" : cal?.summary ?? "New event"}</div>
      {confirm && <h2>Delete “{event?.summary || "Untitled"}” from Google Calendar?</h2>}
      <fieldset disabled={busy || !!readOnly || confirm} hidden={confirm}>
        <input aria-label="Event title" name="title" placeholder="Event title" required defaultValue={event?.summary} />
        {!event && <select name="calendar" aria-label="Calendar" required defaultValue={calendars.find(c => c.primary && writable(c) && c.events)?.id ?? calendars.find(c => writable(c) && c.events)?.id}>
          {calendars.filter(writable).map(c => <option key={c.id} value={c.id}>{c.summary}</option>)}
        </select>}
        <label><input type="checkbox" checked={allDay} onChange={e => setAllDay(e.target.checked)} /> All day</label>
        {(["start", "end"] as const).map(key => {
          const value = key === "start" ? start : event?.start.date ? shift(end, -1) : end;
          return <label key={key}>{key === "start" ? "From" : allDay ? "Through" : "To"}
            <input name={key} type="date" required defaultValue={dateKey(value)} />
            {!allDay && <input type="time" name={key + "Time"} required defaultValue={event && !event.start.date ? clock(value) : key === "start" ? "09:00" : "10:00"} />}
          </label>;
        })}
        <input name="location" aria-label="Location" placeholder="Location" defaultValue={event?.location} />
        <textarea name="description" aria-label="Description" placeholder="Description" defaultValue={event?.description} />
        <label>Reminder<select name="reminder" defaultValue={event ? "" : "-2"}>
          {event && <option value="">Keep · {reminder}</option>}
          <option value="-2">Calendar default</option><option value="-1">None</option>
          {[0, 5, 10, 15, 30, 60, 1440].map(m => <option value={m} key={m}>{m ? m + " min before" : "At start"}</option>)}
        </select></label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        {event && !readOnly && !confirm && <button type="button" disabled={busy} onClick={() => { setConfirm(true); setError(""); }}>Delete</button>}
        <button type="button" disabled={busy} onClick={() => confirm ? setConfirm(false) : close()}>{readOnly ? "Close" : "Cancel"}</button>
        {!readOnly && <button type="submit" formNoValidate={confirm} disabled={busy}>{busy ? <Loader label="Working…" /> : confirm ? "Delete event" : "Save"}</button>}
      </div>
    </form>
  </dialog>;
}
