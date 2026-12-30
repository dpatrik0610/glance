import { Loader } from "../components/Loader";
import { useRef, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { Icon } from "../Icon";
import { Page, PageTabs } from "../layout/Page";
import { Dialog } from "../components/Dialog";
import { useContextMenu } from "../components/ContextMenu";
import type { Note } from "../notes/model";
import { newBoard, type Board } from "./model";
import { useLibrary } from "./store";
import { Workspace } from "./Workspace";
import "@xyflow/react/dist/base.css";
import "../notes/notes.css";
import "./board.css";

export interface NotesProps { stats: boolean; notes: Note[]; reveal?: (id: string) => void }
export type Ask = (title: string, value: string, save: (text: string) => void) => void;

export default function BoardPage(props: NotesProps) {
  const { library, set, error, retry } = useLibrary();
  const menu = useContextMenu<string>();
  const input = useRef<HTMLInputElement>(null);
  const [message, report] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Board>();
  const [prompt, ask] = useState<{title: string; value: string; save: (text: string) => void}>();
  const request: Ask = (title, value, save) => ask({ title, value, save });
  if (!library) return <Page title="Board">{error || <Loader label="Opening boards…" />}</Page>;
  const { boards, current } = library;
  const board = boards.find(b => b.id === current)!;
  const target = boards.find(b => b.id === menu.target) ?? board;
  const index = boards.indexOf(target);
  function open(b: Board) {
    set(old => old && { current: b.id, boards: [...old.boards, b] });
  }
  function rename(id: string) {
    request("Rename board", boards.find(b => b.id === id)!.name, name => {
      if (name) set(old => old && { ...old, boards: old.boards.map(b => b.id === id ? { ...b, name } : b) });
    });
  }
  function move(delta: number) {
    const next = boards.slice();
    next.splice(index, 1);
    next.splice(index + delta, 0, target);
    set({ current, boards: next });
  }
  async function fileAction(action: () => Promise<void>) {
    setBusy(true);
    report("");
    try { await action(); } catch (e) { report(String(e)); }
    finally { setBusy(false); }
  }
  function load(file: File) {
    void fileAction(async () => {
      const { readBoard } = await import("./files");
      open(await readBoard(file));
    });
  }
  function output(b: Board, canvas = false) {
    void fileAction(async () => {
      const { download, pack, canvasFile } = await import("./files");
      download(canvas ? canvasFile(b) : await pack(b), b.name + (canvas ? ".canvas" : ".glanceboard"));
    });
  }
  return <Page title="Board">
    <div className="boards">
      <div className="board-tabs">
        <PageTabs label="Boards" tabs={boards.map(b => ({ id: b.id, label: b.name, icon: "board" }))}
          selected={current} onSelect={id => set(old => old && { ...old, current: id })}
          onMenu={menu.show} onEdit={rename} />
        <button title="New board" aria-label="New board" onClick={() => request("New board", "", name => {
          if (name) open(newBoard(name));
        })}><Icon name="plus" /></button>
        <input hidden ref={input} type="file" accept=".glanceboard,.canvas" onChange={event => {
          const file = event.target.files?.[0];
          if (file) load(file);
          event.target.value = "";
        }} />
        <button className="board-import" disabled={busy} onClick={() => input.current?.click()}><Icon name="folder" />Import</button>
        <button disabled={busy} onClick={() => output(board)}>Export</button>
        <button title="Board options" onClick={event => menu.show(event, current)}><Icon name="menu" /></button>
      </div>
      {error && <button className="danger" onClick={retry}>Changes unsaved · {error} · Retry</button>}
      {message && <button role="alert" onClick={() => report("")}>{message}<Icon name="close" /></button>}
      {board.ink && <small>Legacy Windows Ink is preserved on export. Open the original app to view it.</small>}
      <ReactFlowProvider key={current}>
        <Workspace {...props} initial={board} request={request} report={report} load={load}
          update={next => set(old => old && { ...old, boards: old.boards.map(b =>
            b.id === next.id ? { ...next, name: b.name } : b) })} />
      </ReactFlowProvider>
      {menu.render("Board options", <>
        <button onClick={() => rename(target.id)}>Rename board</button>
        <button disabled={!index} onClick={() => move(-1)}>Move left</button>
        <button disabled={index === boards.length - 1} onClick={() => move(1)}>Move right</button>
        <hr />
        <button disabled={busy} onClick={() => output(target)}>Export .glanceboard</button>
        <button disabled={busy} onClick={() => output(target, true)}>Export Obsidian canvas</button>
        <hr />
        <button className="danger" onClick={() => setDeleting(target)}><Icon name="trash" />Delete board</button>
      </>)}
      {deleting && <Dialog label="Board" title={"Delete “" + deleting.name + "”?"} action="Delete"
        onClose={() => setDeleting(undefined)} onConfirm={() => {
          const next = boards.filter(b => b.id !== deleting.id);
          if (!next.length) next.push(newBoard());
          set({ boards: next, current: deleting.id === current ? next[0].id : current });
          setDeleting(undefined);
        }}>All cards, pictures and connections on this board will be removed. This can’t be undone.</Dialog>}
      {prompt && <dialog className="board-prompt" ref={el => { if (el && !el.open) el.showModal(); }}
        onCancel={() => ask(undefined)}>
        <form onSubmit={event => {
          event.preventDefault();
          prompt.save(String(new FormData(event.currentTarget).get("value")).trim());
          ask(undefined);
        }}>
          <label>{prompt.title}<input name="value" defaultValue={prompt.value} autoFocus onFocus={e => e.target.select()} /></label>
          <button type="button" onClick={() => ask(undefined)}>Cancel</button><button className="primary">Save</button>
        </form>
      </dialog>}
    </div>
  </Page>;
}
