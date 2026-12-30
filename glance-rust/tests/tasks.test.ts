import { expect, test } from "bun:test";
import { blankItem, newNote } from "../src/notes/model";
import { groupTasks } from "../src/notes/taskGroups";

test("tasks retain source indices across due sorting and local midnight", () => {
  const note = newNote("Checklist");
  note.Sticky = true;
  note.Items = [null, "2026-03-30T00:00", "2026-03-29T11:00", "2026-03-29T10:00", "invalid", "2026-03-28T15:00"]
    .map((Due, i) => ({ ...blankItem, Text: "Same", Due, Done: i === 5 }));
  const { rows, open, wake } = groupTasks([note], Date.parse("2026-03-29T10:00"));
  expect(open).toBe(5);
  expect(rows.Today[0].note).toBe(note);
  expect(rows.Today[0].index).toBe(2);
  expect(rows.Overdue[0].index).toBe(3);
  expect(rows.Upcoming[0].index).toBe(1);
  expect(rows.Done[0].index).toBe(5);
  expect(rows["No date"].map(task => task.index)).toEqual([0, 4]);
  expect(wake).toBe(Date.parse("2026-03-29T11:00"));
  expect(groupTasks([note], wake).rows.Overdue.map(task => task.index)).toEqual([3, 2]);
  expect(groupTasks([note], wake).wake).toBe(Date.parse("2026-03-30T00:00"));
});
