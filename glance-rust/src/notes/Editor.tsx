import { Loader } from "../components/Loader";
import { lazy, Suspense, useRef, useState } from "react";
import { useContextMenu } from "../components/ContextMenu";
import { NoteMenuItems, type NoteActions } from "./NoteActions";
import { Icon } from "../Icon";
import { blankItem, colors, localTime, type Change, type Item, type Note } from "./model";

const Preview = lazy(() => import("./Preview"));

interface Props {
  note: Note;
  change: (patch: Change) => void;
  sticky?: boolean;
  actions?: NoteActions;
}

function Checklist({ note, change }: Props) {
  const [draft, setDraft] = useState("");
  const [scheduling, schedule] = useState<number>();
  const input = useRef<HTMLInputElement>(null);
  const items = note.Items;
  const menu = useContextMenu<number>();
  const index = menu.target;
  const target = index === undefined ? undefined : items[index];
  function remove(index: number) {
    schedule(undefined);
    change({ Items: items.filter((_, i) => index !== i) });
  }
  function edit(index: number, patch: Partial<Item>) {
    change({ Items: items.map((item, i) => index === i ? { ...item, ...patch } : item) });
  }
  return <div className="note-checklist">
    {items.map((item, index) => (
      <div className="note-item" key={index} onContextMenu={event => menu.show(event, index)}>
        <input type="checkbox" checked={item.Done} aria-label={`Complete ${item.Text}`}
          onChange={e => edit(index, { Done: e.target.checked })} />
        <input spellCheck={false} aria-label="Item" value={item.Text} onChange={e => edit(index, { Text: e.target.value })}
          onKeyDown={e => { if (e.key === "Enter") input.current?.focus(); }} />
        <button title="Set due time" aria-expanded={scheduling === index}
          onClick={() => schedule(scheduling === index ? undefined : index)}><Icon name="history" /></button>
        <button title="Remove item" onClick={() => remove(index)}>
          <Icon name="close" />
        </button>
        {(item.Due || scheduling === index) && <div className="note-due">
          <input type="datetime-local" aria-label="Due time"
            value={item.Due && Number.isFinite(Date.parse(item.Due)) ? localTime(Date.parse(item.Due)) : ""}
            onChange={e => edit(index, { Due: e.target.value || null, Reminded: false })} />
          {item.Due && <button aria-pressed={item.Remind} onClick={() => edit(index, { Remind: !item.Remind, Reminded: false })}>Remind</button>}
        </div>}
      </div>
    ))}
    <form onSubmit={e => {
      e.preventDefault();
      if (!draft.trim()) return;
      change({ Items: [...items, { ...blankItem, Text: draft.trim() }] });
      setDraft("");
      input.current?.focus();
    }}>
      <button title="Add item"><Icon name="plus" /></button>
      <input spellCheck={false} ref={input} placeholder="Add an item" aria-label="Add an item" value={draft} onChange={e => setDraft(e.target.value)} />
    </form>
    {index !== undefined && target && menu.render("Checklist item actions", <>
      <button onClick={() => edit(index, { Done: !target.Done })}><Icon name="check" />{target.Done ? "Mark incomplete" : "Mark complete"}</button>
      <button onClick={() => schedule(index)}><Icon name="history" />Set due time</button>
      {target.Due && <button onClick={() => edit(index, { Due: null, Remind: false, Reminded: false })}>
        <Icon name="close" />Clear due time</button>}
      <hr />
      <button className="danger" onClick={() => remove(index)}><Icon name="trash" />Remove item</button>
    </>)}
  </div>;
}

export function Editor({ note, change, sticky, actions }: Props) {
  const [preview, setPreview] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const menu = useContextMenu<null>();
  const togglePin = () => change({ Sticky: !note.Sticky });
  const text = note.Kind === "Text";
  const words = text ? note.Text.match(/\S+/g)?.length || 0 : 0;
  return <section className="note-editor" onContextMenu={event => menu.show(event, null)}>
    <div className="note-actions" data-tauri-drag-region={sticky ? "" : undefined}>
      {!sticky && <small>{text ? `${words} word${words === 1 ? "" : "s"}` :
        `${note.Items.filter(i => i.Done).length}/${note.Items.length} done`}</small>}
      {text && <button aria-pressed={preview} onClick={() => setPreview(!preview)}>{preview ? "Edit" : "Preview"}</button>}
      <button title="Note appearance" aria-expanded={styleOpen} onClick={() => setStyleOpen(!styleOpen)}><Icon name="palette" /></button>
      <button title={note.Sticky ? "Unpin from desktop" : "Pin to desktop"} aria-pressed={note.Sticky}
        onClick={togglePin}><Icon name={sticky ? "close" : "pin"} /></button>
      {actions && <button title="Delete note" onClick={() => actions.remove(note)}><Icon name="trash" /></button>}
    </div>
    {styleOpen && <div className="note-style">
      {Object.entries(colors).map(([name, [, dot]]) => <button key={name} title={name} aria-pressed={note.Color === name}
        style={{ backgroundColor: dot }} onClick={() => change({ Color: name as Note["Color"] })} />)}
      <select aria-label="Font" value={note.Font} onChange={e => change({ Font: e.target.value })}>
        {[...new Set(["Segoe UI Variable Text, Segoe UI", "Georgia", "Consolas", note.Font])].map(font =>
          <option key={font} value={font}>{font.split(",")[0]}</option>)}
      </select>
      <input aria-label="Font size" type="range" min="9" max="40" value={note.FontSize} onChange={e => change({ FontSize: +e.target.value })} />
      {note.Sticky && <label>Opacity <input type="range" min=".3" max="1" step=".05" value={note.Opacity}
        onChange={e => change({ Opacity: +e.target.value })} /></label>}
    </div>}
    <input className="note-title" aria-label="Title" placeholder="Untitled" value={note.Title}
      onChange={e => change({ Title: e.target.value })} />
    <div className="note-body" style={{ fontFamily: note.Font, fontSize: note.FontSize }}>
      {!text ? <Checklist note={note} change={change} /> : preview ?
        <Suspense fallback={<Loader label="Loading preview…" />}><Preview text={note.Text} /></Suspense> :
        <textarea aria-label="Note text" placeholder="Start writing… Markdown is supported." value={note.Text}
          onChange={e => change({ Text: e.target.value })} />}
    </div>
    {menu.render("Editor actions", <>
      {text && <button onClick={() => setPreview(!preview)}><Icon name="inspect" />{preview ? "Edit Markdown" : "Preview Markdown"}</button>}
      <button onClick={() => setStyleOpen(!styleOpen)}><Icon name="palette" />Note appearance</button>
      <NoteMenuItems note={note} actions={actions} togglePin={togglePin} />
    </>)}
  </section>;
}
