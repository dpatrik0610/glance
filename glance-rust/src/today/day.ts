import { agenda, dateKey, midnight, shift, type Calendar } from "../calendar/model";
import { formatMoney, type Bill, type Entry } from "../money/money";
import type { Note } from "../notes/model";
import { groupTasks, type Task } from "../notes/taskGroups";

export function greeting(now: Date) {
  const hour = now.getHours();
  const [hello, ...lines] = hour < 5
    ? ["Hey, night owl.", "The sun called in late.", "One more tab and then bed, right?", "Even the snooze button is asleep."]
    : hour < 12
    ? ["Morning, sunshine.", "Let’s pretend that was the first alarm.", "Coffee first. Heroics later.", "Look at you, up and clicking."]
    : hour < 18
    ? ["Hey there.", "A quick stretch counts as a side quest.", "You’ve officially survived the morning.", "How’s that glass of water doing?"]
    : ["Evening, friend.", "Time to give those tabs a goodnight kiss.", "The couch has requested a meeting.", "You made it. Socks are optional now."];
  return { hello, line: lines[now.getDate() % lines.length] };
}

export function spending(entries: Entry[], day: string) {
  let today = 0, month = 0;
  const prefix = day.slice(0, 7);
  for (const { date, amount } of entries) {
    if (amount >= 0 || !date.startsWith(prefix) || date > day) continue;
    month -= amount;
    if (date === day) today -= amount;
  }
  return { today, month };
}

export interface Row {
  title: string;
  detail: string;
  at: Date;
  allDay: boolean;
  late?: boolean;
  item: { kind: "task"; task: Task } | { kind: "bill" } | { kind: "event"; color: string; end: Date };
}

export function week(days: Date[], now: Date, calendars: Calendar[], notes: Note[], bills: Bill[]) {
  const events = agenda(days, calendars, []);
  const rows = new Map<string, Row[]>();
  for (const [key, entries] of events) {
    rows.set(key, entries.filter(e => e.end > now).map(e => ({
      title: e.title, detail: e.event?.location || e.source, at: e.start, allDay: e.allDay,
      item: { kind: "event", color: e.color, end: e.end },
    })));
  }
  const today = dateKey(days[0]);
  const limit = shift(days[days.length - 1], 1);
  const { Overdue, Today, Upcoming } = groupTasks(notes, +now).rows;
  for (const task of [...Overdue, ...Today, ...Upcoming]) {
    if (task.due >= +limit) break;
    const at = new Date(task.due);
    const { note, index } = task;
    rows.get(at < days[0] ? today : dateKey(at))!.push({
      title: note.Items[index].Text || "Untitled task", detail: note.Title || (note.Sticky ? "Sticky" : "Checklist"),
      at, allDay: false, late: at <= now, item: { kind: "task", task },
    });
  }
  for (const bill of bills) {
    const late = bill.due < today;
    rows.get(late ? today : bill.due)?.push({
      title: bill.name, detail: formatMoney(bill.amount, bill.currency) + " · " + bill.kind,
      at: midnight(bill.due), allDay: true, late, item: { kind: "bill" },
    });
  }
  for (const list of rows.values()) list.sort((a, b) => Number(!!b.late) - Number(!!a.late)
    || Number(b.allDay) - Number(a.allDay) || +a.at - +b.at);
  return rows;
}
