import { expect, test } from "bun:test";
import { blankItem, duplicateNote, importNote, localTime, matches, newNote, nextDue } from "../src/notes/model";

test("legacy stickies retain their identity, placement and Markdown", () => {
  const legacy = { Id: "a".repeat(32), Text: "# Hello", Sticky: true, Left: -340, Top: 12, Color: "Green" } as const;
  const note = importNote(legacy);
  expect(note).toMatchObject(legacy);
  expect(matches(note, " HELLO ")).toBe(true);
  expect(importNote({ Text: "old pad" }).Id).toMatch(/^[a-f0-9]{32}$/);
  expect(() => importNote({ Items: [{ Text: 42 }] } as never)).toThrow();
});

test("due filtering and reminder scheduling skip completed items", () => {
  const note = newNote("Checklist");
  note.Items = [
    { ...blankItem, Text: "Review", Due: "2026-03-15T12:30", Remind: true },
    { ...blankItem, Due: "2026-03-15T12:00", Remind: true, Reminded: true },
    { ...blankItem, Due: "2026-03-15T11:00", Remind: true, Done: true },
  ];
  expect(matches(note, "review")).toBe(true);
  expect(localTime(nextDue(note))).toBe("2026-03-15T12:00");
  expect(localTime(nextDue(note, true))).toBe("2026-03-15T12:30");
  note.Items[0].Done = true;
  expect(nextDue(note, true)).toBe(Infinity);
});

test("duplicating a pinned checklist keeps its content without extra reminders or windows", () => {
  const note = newNote("Checklist");
  note.Sticky = true;
  note.Items.push({ ...blankItem, Text: "Review", Due: "2026-03-15T12:00", Remind: true });
  const copy = duplicateNote(note);
  expect(copy.Id).not.toBe(note.Id);
  expect(copy.Sticky).toBe(false);
  expect(copy.Items[0]).toEqual({ ...note.Items[0], Remind: false });
  expect(note.Items[0].Remind).toBe(true);
});
