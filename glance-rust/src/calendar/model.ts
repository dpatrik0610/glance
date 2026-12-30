import type { Note } from "../notes/model";

type Stamp = { date: string; dateTime?: never } | { dateTime: string; date?: never };
export interface GoogleEvent {
  id: string;
  etag: string;
  summary?: string;
  start: Stamp;
  end: Stamp;
  description?: string;
  location?: string;
  recurringEventId?: string;
  eventType?: string;
  locked?: boolean;
  reminders?: { useDefault: boolean; overrides?: { method: string; minutes: number }[] };
}
export interface Calendar {
  id: string;
  summary: string;
  backgroundColor: string;
  accessRole: string;
  primary?: boolean;
  events?: GoogleEvent[];
}

export function writable(cal: Calendar) {
  return cal.accessRole === "owner" || cal.accessRole === "writer";
}

const pad = (n: number) => String(n).padStart(2, "0");
export const dateKey = (d: Date) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
export const clock = (d: Date) => pad(d.getHours()) + ":" + pad(d.getMinutes());
export const shift = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const midnight = (s: string) => new Date(s + "T00:00:00");

export function grid(month: Date, firstDay: number) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = shift(first, -((first.getDay() - firstDay + 7) % 7));
  return Array.from({ length: 42 }, (_, i) => shift(start, i));
}

export function stamp(value: Stamp) {
  return value.dateTime !== undefined ? new Date(value.dateTime) : midnight(value.date);
}

export interface Entry {
  title: string;
  source: string;
  color: string;
  start: Date;
  end: Date;
  allDay: boolean;
  event?: GoogleEvent;
  noteId?: string;
  done?: boolean;
}

export function agenda(days: Date[], calendars: Calendar[], notes: Note[]) {
  const rows = new Map(days.map(d => [dateKey(d), [] as Entry[]]));
  const limit = shift(days[days.length - 1], 1);
  for (const cal of calendars) for (const event of cal.events ?? []) {
    const start = stamp(event.start), end = stamp(event.end);
    const entry = { title: event.summary || "Untitled", source: cal.summary, color: cal.backgroundColor,
      start, end, allDay: !!event.start.date, event };
    for (let d = start < days[0] ? days[0] : shift(start, 0); d < limit && (d < end || d <= start); d = shift(d, 1)) {
      rows.get(dateKey(d))?.push(entry);
    }
  }
  for (const note of notes) for (const item of note.Items) {
    if (!item.Due) continue;
    const start = new Date(item.Due);
    rows.get(dateKey(start))?.push({ title: item.Text, source: note.Title || (note.Sticky ? "Sticky" : "Checklist"),
      noteId: note.Id, done: item.Done, color: "var(--accent)", start, end: start, allDay: false });
  }
  for (const row of rows.values()) row.sort((a, b) => Number(b.allDay) - Number(a.allDay) || +a.start - +b.start);
  return rows;
}
