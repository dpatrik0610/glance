import { invoke, isTauri } from "@tauri-apps/api/core";
import { openDB, type DBSchema } from "idb";
import { useEffect, useRef, useState } from "react";
import { newNote, importNote, type Change, type Note } from "./model";

interface NotesDB extends DBSchema {
  notes: { key: string; value: Note };
  meta: { key: string; value: boolean };
}

const db = openDB<NotesDB>("glance-notes", 1, {
  upgrade(database) {
    database.createObjectStore("notes", { keyPath: "Id" });
    database.createObjectStore("meta");
  },
});
const changes = new BroadcastChannel("glance-notes");

async function initialize() {
  const database = await db;
  if (await database.get("meta", "imported")) return;
  const legacy = isTauri() ? await invoke<Partial<Note>[]>("legacy_notes") : [];
  const notes = legacy.map(importNote);
  const tx = database.transaction(["meta", "notes"], "readwrite");
  const imported = await tx.objectStore("meta").get("imported");
  if (!imported) {
    await Promise.all([tx.done, ...notes.map(note => tx.objectStore("notes").add(note)),
      tx.objectStore("meta").put(true, "imported")]);
  } else await tx.done;
}

export async function captureNote(text: string) {
  const note = { ...newNote("Text"), Text: text };
  await (await db).add("notes", note);
  changes.postMessage(note.Id);
}

let ready: Promise<void> | undefined;
export function useNotes(only?: string) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [failed, setFailed] = useState(false);
  const revisions = useRef(new Map<string, number>());
  const pending = useRef(new Set<string>());
  const [retry, setRetry] = useState(0);

  function replace(id: string, value?: Note) {
    setNotes(list => !value ? list.filter(n => n.Id !== id)
      : list.some(n => n.Id === id) ? list.map(n => n.Id === id ? value : n) : [value, ...list]);
  }

  useEffect(() => {
    let active = true;
    async function load() {
      ready ??= initialize();
      await ready;
      const database = await db;
      const rows = only ? [await database.get("notes", only)].filter(n => !!n) : await database.getAll("notes");
      if (!active) return;
      setNotes(rows.sort((a, b) => (Date.parse(b.Edited) || 0) - (Date.parse(a.Edited) || 0)));
      setStatus("ready");
    }
    function refresh({ data: id }: MessageEvent<string>) {
      if ((only && id !== only) || pending.current.has(id)) return;
      const revision = revisions.current.get(id);
      void db.then(database => database.get("notes", id)).then(note => {
        if (active && revision === revisions.current.get(id) && !pending.current.has(id)) replace(id, note);
      }).catch(() => setFailed(true));
    }
    changes.addEventListener("message", refresh);
    void load().catch(() => {
      ready = undefined;
      if (active) setStatus("error");
    });
    return () => {
      active = false;
      changes.removeEventListener("message", refresh);
    };
  }, [only, retry]);

  async function save(id: string, value?: Note, patch?: Change) {
    revisions.current.set(id, (revisions.current.get(id) ?? 0) + 1);
    try {
      const database = await db;
      const tx = database.transaction("notes", "readwrite");
      if (patch) {
        const previous = await tx.store.get(id);
        if (!previous) return;
        await Promise.all([tx.store.put({ ...previous, ...patch }), tx.done]);
      } else {
        await Promise.all([value ? tx.store.put(value) : tx.store.delete(id), tx.done]);
      }
      changes.postMessage(id);
      pending.current.delete(id);
      setFailed(pending.current.size > 0);
    } catch {
      pending.current.add(id);
      setFailed(true);
    }
  }

  function update(note: Note, patch: Change) {
    if ("Title" in patch || "Text" in patch || "Items" in patch) patch = { ...patch, Edited: new Date().toISOString() };
    setNotes(list => list.map(n => n.Id === note.Id ? { ...n, ...patch } : n));
    void save(note.Id, { ...note, ...patch }, pending.current.has(note.Id) ? undefined : patch);
  }

  function put(id: string, value?: Note) {
    replace(id, value);
    void save(id, value);
  }

  function retrySave() {
    for (const id of pending.current) void save(id, notes.find(n => n.Id === id));
  }

  return { notes, status, update, put, failed, retrySave, reload: () => setRetry(n => n + 1) };
}
