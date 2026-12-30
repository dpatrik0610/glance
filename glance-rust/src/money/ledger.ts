import type { Bill, MoneyData } from "./money";

export interface LedgerProps {
  data: MoneyData;
  save: (next: MoneyData) => Promise<void>;
}

export const repeats = ["Monthly", "Quarterly", "Yearly", "Weekly", "Once"];
export const kinds = [
  ["Subscription", "#b07cff", "refresh"],
  ["Housing", "#5aa9ff", "key"],
  ["Utilities", "#e6a65d", "startup"],
  ["Insurance", "#4cc37a", "check"],
  ["Loan", "#f38020", "money"],
  ["Other", "#3cc8c8", "notes"],
] as const;

const dayMs = 86_400_000;
const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function iso(date: Date) {
  if (!(date.getUTCFullYear() >= 1000 && date.getUTCFullYear() <= 9999)) return null;
  return date.toISOString().slice(0, 10);
}

export function parseDate(input: string, now = new Date()) {
  const text = input.trim().toLowerCase();
  const year = now.getFullYear();
  const start = Date.UTC(year, now.getMonth(), now.getDate());
  const offset = (days: number) => iso(new Date(start + days * dayMs));
  if (text === "today") return offset(0);
  if (text === "yesterday") return offset(-1);
  if (text === "tomorrow" || text === "tmrw") return offset(1);
  const relative = /^in\s*(\d+)\s*d(?:ays?)?$/.exec(text);
  if (relative) return offset(+relative[1]);
  if (/^(sun(day)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?)$/.test(text)) {
    const days = (weekdays.indexOf(text.slice(0, 3)) + 7 - now.getDay()) % 7;
    return offset(days === 0 && now.getHours() >= 9 ? 7 : days);
  }
  const parts = /^(?:(\d{4})[-. ])?(\d{1,2}|[a-z]+)[-. ](\d{1,2})\.?$/.exec(text);
  if (!parts || (parts[1] && +parts[1] < 1000)) return null;
  const month = /^\d/.test(parts[2]) ? +parts[2] - 1 : months.indexOf(parts[2].slice(0, 3));
  if (month < 0 || month > 11) return null;
  const date = new Date(Date.UTC(parts[1] ? +parts[1] : year, month, +parts[3]));
  if (date.getUTCMonth() !== month) return null;
  if (!parts[1] && date.getTime() < start) date.setUTCFullYear(year + 1);
  return date.getUTCMonth() === month ? iso(date) : null;
}

export function dateLabel(date: string, options: Intl.DateTimeFormatOptions) {
  return new Date(date).toLocaleDateString("en", { ...options, timeZone: "UTC" });
}

export function daysUntil(date: string, today: string) {
  return (Date.parse(date) - Date.parse(today)) / dayMs;
}

export function monthly(amount: number, repeat: number) {
  switch (repeats[repeat]) {
    case "Weekly": return amount * 52 / 12;
    case "Monthly": return amount;
    case "Quarterly": return amount / 3;
    case "Yearly": return amount / 12;
    default: return 0;
  }
}

function advance(bill: Bill) {
  const date = new Date(bill.due);
  const day = bill.day || date.getUTCDate();
  if (repeats[bill.repeat] === "Weekly") date.setUTCDate(date.getUTCDate() + 7);
  else {
    const months = [1, 3, 12][bill.repeat];
    date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
    date.setUTCDate(Math.min(day, date.getUTCDate()));
  }
  const due = iso(date);
  if (!due) throw new Error("The next due date is out of range.");
  return { due, day };
}

export function pay(data: MoneyData, bill: Bill, date: string, amount: number | null, note: string): MoneyData {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) throw new Error("A valid exchange rate is required.");
  const entry = { id: crypto.randomUUID(), date, amount: -amount, note };
  const bills = repeats[bill.repeat] === "Once"
    ? data.bills.filter(b => b.id !== bill.id)
    : data.bills.map(b => b.id !== bill.id ? b : {
      ...b, ...advance(b), paid: b.due, reminded: null, entryId: entry.id,
    });
  return { ...data, bills, entries: [...data.entries, entry] };
}

export function undoPayment(data: MoneyData, bill: Bill): MoneyData {
  const { paid, entryId } = bill;
  if (!paid || !entryId) throw new Error("No linked payment found.");
  return {
    ...data,
    bills: data.bills.map(b => b.id !== bill.id ? b : {
      ...b, due: paid, paid: null, reminded: null, entryId: null,
    }),
    entries: data.entries.filter(e => e.id !== entryId),
  };
}
