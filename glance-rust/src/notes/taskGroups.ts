import type { Note } from "./model";

export const groups = ["Overdue", "Today", "Upcoming", "No date", "Done"] as const;
export type Task = { note: Note; index: number; due: number };

export function groupTasks(notes: Note[], now: number) {
  const tomorrow = new Date(now);
  tomorrow.setHours(24, 0, 0, 0);
  const rows: Record<typeof groups[number], Task[]> = {
    Overdue: [], Today: [], Upcoming: [], "No date": [], Done: [],
  };
  let open = 0;
  let wake = Infinity;
  for (const note of notes) {
    note.Items.forEach((item, index) => {
      const time = Date.parse(item.Due ?? "");
      const due = Number.isFinite(time) ? time : Infinity;
      const group = item.Done ? "Done" : !Number.isFinite(due) ? "No date"
        : due <= now ? "Overdue" : due < tomorrow.getTime() ? "Today" : "Upcoming";
      rows[group].push({ note, index, due });
      if (!item.Done) {
        open++;
        if (Number.isFinite(due) && due > now) wake = Math.min(wake, due, tomorrow.getTime());
      }
    });
  }
  for (const list of Object.values(rows)) list.sort((a, b) => a.due - b.due);
  return { rows, open, wake };
}
