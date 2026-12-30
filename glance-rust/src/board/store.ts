import { openDB, type DBSchema } from "idb";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { newBoard, type Board } from "./model";

interface BoardDB extends DBSchema {
  boards: { key: string; value: Board };
  tabs: { key: string; value: { ids: string[]; current: string } };
}
const database = openDB<BoardDB>("glance-boards", 1, {
  upgrade(db) {
    db.createObjectStore("boards", { keyPath: "id" });
    db.createObjectStore("tabs");
  },
});

type Library = { boards: Board[]; current: string };
async function load(): Promise<Library> {
  const db = await database;
  const tx = db.transaction(["tabs", "boards"]);
  const [tabs, all] = await Promise.all([tx.objectStore("tabs").get("order"), tx.objectStore("boards").getAll()]);
  if (tabs) all.sort((a, b) => tabs.ids.indexOf(a.id) - tabs.ids.indexOf(b.id));
  return { boards: all, current: all.find(b => b.id === tabs?.current)?.id ?? all[0]?.id ?? "" };
}

async function save(library: Library, previous?: Library) {
  const db = await database;
  const tx = db.transaction(["tabs", "boards"], "readwrite");
  const boards = tx.objectStore("boards");
  const ids = library.boards.map(b => b.id);
  const writes = library.boards.filter(b => !previous?.boards.includes(b)).map(b => boards.put({
    ...b, nodes: b.nodes.map(({ selected, dragging, resizing, measured, ...node }) => node),
    edges: b.edges.map(({ selected, ...edge }) => edge),
  }));
  const deletes = previous?.boards.filter(b => !ids.includes(b.id)).map(b => boards.delete(b.id)) ?? [];
  await Promise.all([...writes, ...deletes, tx.objectStore("tabs").put({ ids, current: library.current }, "order"), tx.done]);
}

export function useLibrary() {
  const [library, set] = useState<Library>();
  const [error, fail] = useState("");
  const saved = useRef<Library | undefined>(undefined);
  const pending = useRef<Library | undefined>(undefined);
  const saving = useRef(false);
  useEffect(() => {
    let active = true;
    void load().then(result => {
      if (!active) return;
      saved.current = result;
      const board = result.boards[0] ?? newBoard();
      set(result.current ? result : { boards: [board], current: board.id });
    }, e => fail(String(e)));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!library || saved.current === library) return;
    pending.current = library;
    async function flush() {
      saving.current = true;
      while (pending.current) {
        const next = pending.current;
        pending.current = undefined;
        try {
          await save(next, saved.current);
          saved.current = next;
          fail("");
        } catch (e) { fail(String(e)); }
      }
      saving.current = false;
    }
    if (!saving.current) void flush();
  }, [library]);
  return { library, error, set, retry: () => set(old => old && { ...old }) };
}

type History = { past: Board[]; draft: Board; committed: Board; future: Board[] };
type Mode = "draft" | "commit" | "view" | "continue";
type Action = "undo" | "redo" | { change: (board: Board) => Board; mode: Mode };
function history(state: History, action: Action): History {
  const { past, draft, committed, future } = state;
  if (action === "undo" || action === "redo") {
    const back = action === "undo";
    const source = back ? past : future;
    if (!source.length) return state;
    const board = { ...source[source.length - 1], viewport: draft.viewport };
    return { past: back ? past.slice(0, -1) : [...past, committed], draft: board, committed: board,
      future: back ? [...future, committed] : future.slice(0, -1) };
  }
  const next = action.change(draft);
  if (action.mode === "draft") return { ...state, draft: next };
  if (action.mode === "continue") return { ...state, draft: next, committed: next, future: [] };
  if (action.mode === "view") return { ...state, draft: next, committed: { ...committed, viewport: next.viewport } };
  return { past: [...past.slice(-49), committed], draft: next, committed: next, future: [] };
}

export function useBoard(initial: Board) {
  const [state, dispatch] = useReducer(history, { past: [], draft: initial, committed: initial, future: [] });
  const change = useCallback((update: (board: Board) => Board, mode: Mode = "commit") => {
    dispatch({ change: update, mode });
  }, []);
  return { ...state, change, undo: () => dispatch("undo"), redo: () => dispatch("redo") };
}
