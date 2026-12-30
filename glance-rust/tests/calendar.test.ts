import { expect, test } from "bun:test";
import { agenda, dateKey, grid, midnight, type Calendar } from "../src/calendar/model";
import { blankItem, newNote } from "../src/notes/model";

test("six local weeks respect the first weekday across DST", () => {
  const days = grid(midnight("2026-03-29"), 1);
  expect(days.map(dateKey)[0]).toBe("2026-02-23");
  expect(new Set(days.map(dateKey)).size).toBe(42);
  expect(dateKey(days[41])).toBe("2026-04-05");
  expect(dateKey(grid(midnight("2026-03-29"), 7)[0])).toBe("2026-03-01");
});

test("agenda merges due items and overnight events, excluding the end date at midnight", () => {
  const days = grid(midnight("2026-03-29"), 1);
  const cal: Calendar = { id: "c", summary: "Calendar", backgroundColor: "red", accessRole: "reader", events: [
    { id: "1", etag: "a", summary: "Night", start: { dateTime: "2026-03-28T23:00" }, end: { dateTime: "2026-03-29T04:30" } },
    { id: "2", etag: "b", summary: "Trip", start: { date: "2026-03-28" }, end: { date: "2026-03-30" } },
  ] };
  const note = newNote("Checklist");
  note.Items.push({ ...blankItem, Text: "Call", Due: "2026-03-29T10:00" });
  const result = agenda(days, [cal], [note]);
  expect(result.get("2026-03-29")?.map(e => e.title)).toEqual(["Trip", "Night", "Call"]);
  expect(result.get("2026-03-30")).toEqual([]);
});
