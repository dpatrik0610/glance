import { expect, test } from "bun:test";
import { midnight, shift, type Calendar } from "../src/calendar/model";
import { blankItem, newNote } from "../src/notes/model";
import { greeting, spending, week } from "../src/today/day";

test("Today keeps ongoing events and late items while excluding finished and out-of-week entries", () => {
  const now = new Date("2026-12-31T12:00");
  const days = Array.from({ length: 7 }, (_, i) => shift(now, i));
  const calendar: Calendar = { id: "c", summary: "Work", backgroundColor: "red", accessRole: "reader", events: [
    { id: "1", etag: "a", summary: "Ended", start: { dateTime: "2026-12-31T11:00" }, end: { dateTime: "2026-12-31T12:00" } },
    { id: "2", etag: "b", summary: "Trip", start: { dateTime: "2026-12-30T20:00" }, end: { dateTime: "2027-01-01T04:00" } },
  ] };
  const note = newNote("Checklist");
  note.Items = [
    { ...blankItem, Text: "Late", Due: "2026-12-30T11:00" },
    { ...blankItem, Text: "Done", Due: "2026-12-31T13:00", Done: true },
    { ...blankItem, Text: "Call", Due: "2026-12-31T13:00" },
    { ...blankItem, Text: "Later", Due: "2027-01-07T00:00" },
  ];
  const bill = { id: "b", name: "Rent", amount: 10, currency: "EUR", due: "2026-12-30", kind: "Home",
    day: 30, repeat: 0, remind: false, reminded: null, paid: null, entryId: null };
  const plan = week(days, now, [calendar], [note], [bill, { ...bill, id: "c", name: "Gas", due: "2026-12-31" }]);
  const rows = plan.get("2026-12-31")!;
  expect(rows.filter(r => r.late).map(r => r.title)).toEqual(["Rent", "Late"]);
  expect(rows.filter(r => !r.late).map(r => r.title)).toEqual(["Gas", "Trip", "Call"]);
  expect(plan.get("2027-01-01")?.map(r => r.title)).toEqual(["Trip"]);
  expect(plan.size).toBe(7);
});

test("spending excludes income, previous months and future expenses", () => {
  const entries = ["2026-11-30", "2026-12-01", "2026-12-30", "2026-12-31", "2026-12-30"].map((date, i) =>
    ({ date, amount: i === 4 ? 25 : -10, id: String(i), note: "" }));
  expect(spending(entries, "2026-12-30")).toEqual({ today: 10, month: 20 });
});

test("the greeting stays stable within a time period", () => {
  expect(greeting(midnight("2026-12-31"))).toEqual(greeting(new Date("2026-12-31T04:59")));
  expect(greeting(new Date("2026-12-31T05:00")).hello).toContain("Morning");
});
