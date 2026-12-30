import { Loader } from "../components/Loader";
import { Dialog } from "../components/Dialog";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { PageId } from "../layout/pages";
import { Tasks } from "./Tasks";
import { Page } from "../layout/Page";
import { Icon } from "../Icon";
import { GlanceMark } from "../components/GlanceMark";
import { useContextMenu } from "../components/ContextMenu";
import { NoteMenuItems, type NoteActions } from "./NoteActions";
import { Editor } from "./Editor";
import { colors, duplicateNote, matches, newNote, nextDue, type Note } from "./model";
import { useNotes } from "./store";
import "./notes.css";

let syncing = Promise.resolve();
function sync(pins: Note[]) {
  const placements = pins.map(({ Id, Width, Height, Left, Top }) => ({ Id, Width, Height, Left, Top }));
  syncing = syncing.catch(() => {}).then(() => invoke<void>("sync_stickies", { pins: placements }));
  return syncing;
}

function useStickies(notes: Note[], ready: boolean) {
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const pins = notes.filter(n => n.Sticky);
  const ids = pins.map(n => n.Id).join();
  useEffect(() => {
    if (!isTauri() || !ready) return;
    void sync(pins).then(() => setError(false), () => setError(true));
  }, [ids, ready, retry]);
  useEffect(() => () => {
    if (isTauri()) void sync([]).catch(console.error);
  }, []);
  return error && <button onClick={() => setRetry(n => n + 1)}>Couldn’t sync desktop stickies. Retry</button>;
}

function useReminder(notes: Note[]) {
  const [now, setNow] = useState(Date.now);
  const next = notes.reduce((min, n) => Math.min(min, nextDue(n, true)), Infinity);
  useEffect(() => {
    if (!Number.isFinite(next) || next <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - Date.now(), 2147483647));
    return () => clearTimeout(timer);
  }, [next, now]);
  const note = notes.find(n => nextDue(n, true) <= now);
  const item = note?.Items.find(i => i.Remind && !i.Done && !i.Reminded && i.Due && Date.parse(i.Due) <= now);
  return note && item && { note, item };
}

export default function Notes({ page, onOpen, renderPage }: {
  page: PageId;
  onOpen: () => void;
  renderPage?: (store: ReturnType<typeof useNotes>, reveal: (id: string) => void) => React.ReactNode;
}) {
  const store = useNotes();
  const { notes, status, put, update, reload, failed, retrySave } = store;
  const menu = useContextMenu<string | null>();
  const target = notes.find(n => n.Id === menu.target);
  const [removing, setRemoving] = useState("");
  const removal = notes.find(n => n.Id === removing);
  const [selected, select] = useState("");
  const [query, search] = useState("");
  const [filter, setFilter] = useState("All");
  const [collapsed, collapse] = useState(false);
  const stickiesError = useStickies(notes, status === "ready");
  const reminder = useReminder(notes);
  const note = notes.find(n => n.Id === selected) ?? notes[0];

  function open(id: string) {
    select(id);
    search("");
    setFilter("All");
  }

  function create(next: Note) {
    put(next.Id, next);
    open(next.Id);
    focusTitle();
  }

  function focusTitle() {
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".notes .note-title")?.select());
  }

  const actions: NoteActions = {
    rename(n) { select(n.Id); focusTitle(); },
    duplicate(n) { create(duplicateNote(n)); },
    remove(n) { setRemoving(n.Id); },
  };

  function dismiss() {
    if (!reminder) return;
    update(reminder.note, { Items: reminder.note.Items.map(item =>
      item === reminder.item ? { ...item, Reminded: true } : item) });
  }

  const alert = reminder && <aside className="note-reminder" role="alert">
    <button onClick={() => { open(reminder.note.Id); onOpen(); dismiss(); }}>
      {reminder.note.Title || "Reminder"} · {reminder.item.Text}
    </button>
    <button title="Dismiss reminder" onClick={dismiss}><Icon name="close" /></button>
  </aside>;

  if (renderPage) return <>{alert}{renderPage(store, id => { open(id); onOpen(); })}</>;
  if (page !== "notes" && page !== "tasks") return alert || null;
  const title = page === "tasks" ? "Tasks" : "Notes";
  if (status !== "ready") return <Page title={title}>{status === "loading" ? <Loader label="Loading notes…" /> :
    <button onClick={reload}>Couldn’t load notes. Retry</button>}</Page>;
  const notices = <>
    {alert}
    {failed && <button role="alert" onClick={retrySave}>Unsaved changes. Retry saving</button>}
    {stickiesError}
  </>;
  if (page === "tasks") return <Page title={title}>
    {notices}
    <Tasks notes={notes} update={update} open={(source, index) => {
      open(source.Id);
      onOpen();
      requestAnimationFrame(() => document.querySelectorAll<HTMLInputElement>('.notes .note-item input[aria-label="Item"]')[index]?.focus());
    }} create={() => { onOpen(); create(newNote("Checklist")); }} />
  </Page>;
  const results = notes.filter(n => matches(n, query) &&
    (filter === "All" || (filter === "Stickies" ? n.Sticky : Number.isFinite(nextDue(n)))));
  return <Page title={title}>
    {notices}
    <div className="notes" onContextMenu={event => {
      if (!(event.target as Element).closest("input, button, dialog")) menu.show(event, null);
    }}>
      <aside className="note-list" data-collapsed={collapsed}>
        <div className="note-tools">
          <button title={collapsed ? "Show notes" : "Hide notes"} aria-expanded={!collapsed}
            onClick={() => collapse(!collapsed)}><Icon name="sidebar" /></button>
          <button title="New note" className="new-note" onClick={() => create(newNote("Text"))}><Icon name="plus" />{!collapsed && "Note"}</button>
          <button title="New checklist" onClick={() => create(newNote("Checklist"))}><Icon name="check" />{!collapsed && "Checklist"}</button>
        </div>
        {!collapsed && <>
          <label className="note-search"><Icon name="search" /><input type="search" placeholder="Search notes" aria-label="Search notes"
            value={query} onChange={e => search(e.target.value)} /></label>
          <div className="note-filters">{["All", "Stickies", "Due"].map(f =>
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div>
          <div className="note-results">
            {results.map(n => <button key={n.Id} aria-current={note.Id === n.Id} onContextMenu={event => menu.show(event, n.Id)} onClick={() => select(n.Id)}>
              <strong><i style={{ background: colors[n.Color][1] }} />{n.Title.trim() || "Untitled"}</strong>
              {n.Sticky && <Icon name="pin" />}
              <small>{n.Kind === "Text" ? n.Text.trim().slice(0, 120) || "Empty" :
                `${n.Items.filter(i => i.Done).length}/${n.Items.length} done · ${n.Items.find(i => !i.Done)?.Text ?? "Checklist"}`}</small>
            </button>)}
            {!results.length && !!notes.length && <small>No matching notes</small>}
          </div>
        </>}
      </aside>
      {note ? <Editor key={note.Id} note={note} change={patch => update(note, patch)} actions={actions} /> :
        <div className="notes-empty"><GlanceMark /><h2>No notes yet</h2>
          <button onClick={() => create(newNote("Text"))}>Write your first note</button></div>}
      {menu.target === null && menu.render("Create note", <>
        <button onClick={() => create(newNote("Text"))}><Icon name="plus" />New note</button>
        <button onClick={() => create(newNote("Checklist"))}><Icon name="check" />New checklist</button>
      </>)}
      {target && menu.render("Note actions", <>
        <button onClick={() => select(target.Id)}><Icon name="notes" />Open note</button>
        <NoteMenuItems note={target} actions={actions} togglePin={() => update(target, { Sticky: !target.Sticky })} />
      </>)}
      {removal && <Dialog label="Delete note" title={`Delete “${removal.Title.trim() || "Untitled"}”?`}
        action="Delete" onClose={() => setRemoving("")} onConfirm={() => {
          setRemoving("");
          put(removal.Id);
        }}>
        {removal.Sticky && "It also leaves the desktop. "}This can’t be undone.
      </Dialog>}
    </div>
  </Page>;
}
