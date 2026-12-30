export const colors = {
  Graphite: ["#1E1E22", "#9C9CA3"], Orange: ["#3A2016", "#FF6A3D"],
  Yellow: ["#3A3214", "#F5C53D"], Green: ["#16301F", "#4CC37A"],
  Blue: ["#152A40", "#5AA9FF"], Purple: ["#2A1D40", "#B07CFF"],
};

export interface Item {
  Text: string;
  Done: boolean;
  Due: string | null;
  Remind: boolean;
  Reminded: boolean;
}

export const blankItem: Item = { Text: "", Done: false, Due: null, Remind: false, Reminded: false };

export function newNote(Kind: "Text" | "Checklist") {
  return {
    Id: crypto.randomUUID().replace(/-/g, ""), Kind, Title: "", Text: "",
    Items: [] as Item[], Edited: new Date().toISOString(), Sticky: false,
    Color: "Yellow" as keyof typeof colors, Opacity: .85,
    Width: 320, Height: 270, Left: null as number | null, Top: null as number | null,
    Font: "Segoe UI Variable Text, Segoe UI", FontSize: 16,
  };
}

export type Note = ReturnType<typeof newNote>;
export type Change = Partial<Omit<Note, "Id">>;

export function duplicateNote(note: Note): Note {
  const copy = newNote(note.Kind);
  return {
    ...copy, Title: (note.Title.trim() || "Untitled") + " (copy)", Text: note.Text,
    Color: note.Color, Opacity: note.Opacity, Font: note.Font, FontSize: note.FontSize,
    Items: note.Items.map(item => ({ ...item, Remind: false, Reminded: false })),
  };
}

export function importNote(raw: Partial<Note>): Note {
  const base = newNote("Text");
  const note = { ...base, Edited: "", ...raw };
  if (!raw || !["Text", "Checklist"].includes(note.Kind) ||
      typeof note.Title !== "string" || typeof note.Text !== "string" ||
      !Array.isArray(note.Items) || note.Items.some(item => typeof item?.Text !== "string")) {
    throw new Error("Unrecognized legacy note format");
  }
  return {
    ...note, Id: /^[a-f0-9]{32}$/i.test(note.Id) ? note.Id : base.Id,
    Color: Object.keys(colors).includes(note.Color) ? note.Color : base.Color,
    Items: note.Items.map(item => ({ ...blankItem, ...item })),
  };
}

export function matches(note: Note, query: string) {
  const term = query.trim().toLowerCase();
  return !term || note.Title.toLowerCase().includes(term) || note.Text.toLowerCase().includes(term)
    || note.Items.some(item => item.Text.toLowerCase().includes(term));
}

export function nextDue(note: Note, remindersOnly = false) {
  return note.Items.reduce((earliest, item) => {
    if (!item.Due || item.Done || (remindersOnly && (!item.Remind || item.Reminded))) return earliest;
    const time = Date.parse(item.Due);
    return time < earliest ? time : earliest;
  }, Infinity);
}

export function localTime(time: number) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
