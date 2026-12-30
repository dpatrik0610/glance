import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useReactFlow, type Rect, type XYPosition } from "@xyflow/react";
import { groupFrame } from "./groups";
import { Icon } from "../Icon";
import { useContextMenu } from "../components/ContextMenu";
import type { Ask, NotesProps } from "./BoardPage";
import { Canvas, duration } from "./Canvas";
import { CardContext, LiveStats, noteText } from "./Cards";
import { Kanban } from "./Kanban";
import { card, colors, matches, remove, routes, tint, uid, type Board, type Card, type Kind, type Route, type Wire } from "./model";
import { useBoard } from "./store";

type Props = NotesProps & {
  initial: Board;
  request: Ask;
  report: (message: string) => void;
  load: (file: File) => void;
  update: (board: Board) => void;
};

export function Workspace({ initial, notes, stats, reveal, request, report, load, update }: Props) {
  const state = useBoard(initial);
  const { draft: board, committed, change, undo, redo } = state;
  const sync = useEffectEvent(update);
  useEffect(() => { if (committed !== initial) sync(committed); }, [committed]);
  const flow = useReactFlow<Card, Wire>();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const location = useRef<XYPosition>({ x: 0, y: 0 });
  const menu = useContextMenu<{ at: XYPosition; id?: string }>();
  const [tool, setTool] = useState<"pen" | "group">();
  const [editing, setEditing] = useState("");
  const typing = useRef(false);
  const [query, search] = useState("");
  const [index, setIndex] = useState(-1);
  const canvas = board.layout === "canvas";
  const node = board.nodes.find(n => n.id === menu.target?.id);
  const edge = board.edges.find(e => e.id === menu.target?.id);
  const selection = canvas && menu.target && !edge && (!node || node.selected)
    ? board.nodes.filter(n => n.selected && n.data.kind !== "group") : [];
  const hits = useMemo(() => {
    if (!query.trim()) return;
    return new Set(board.nodes.filter(n => {
      const d = n.data;
      if (!canvas && d.kind === "group") return false;
      const note = d.kind === "embed" && notes.find(note => note.Id === d.text);
      return matches(note ? note.Title + "\n" + noteText(note) : d.title + "\n" + d.text, query);
    }).map(n => n.id));
  }, [board.nodes, canvas, notes, query]);

  function find(value: string) {
    search(value);
    setIndex(-1);
  }
  function jump(direction: number) {
    if (!hits?.size) return;
    const next = ((index < 0 && direction < 0 ? 0 : index) + direction + hits.size) % hits.size;
    setIndex(next);
    const id = [...hits][next];
    if (canvas) void flow.fitView({ nodes: [{ id }], maxZoom: 1.15, duration: duration() });
    else root.current?.querySelector('[data-card="' + id + '"]')?.scrollIntoView({ block: "nearest", behavior: duration() ? "smooth" : "instant" });
  }
  function edit(id: string) {
    typing.current = false;
    setEditing(id);
  }
  function patch(id: string, data: Partial<Card["data"]>) {
    const mode = editing === id && typing.current ? "continue" : "commit";
    typing.current = editing === id;
    change(b => ({ ...b, nodes: b.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, ...data } } : n) }), mode);
  }
  function center() {
    const rect = root.current!.getBoundingClientRect();
    return canvas ? flow.screenToFlowPosition({ x: rect.x + rect.width / 2 - 120, y: rect.y + rect.height / 2 - 75 })
      : { x: board.nodes.length % 4 * 310, y: Math.floor(board.nodes.length / 4) * 230 };
  }
  function insert(n: Card, focus = true) {
    change(b => ({ ...b, nodes: [...b.nodes.map(old => old.selected ? { ...old, selected: false } : old), { ...n, selected: true }] }));
    setTool(undefined);
    if (focus) edit(n.id);
  }
  function add(kind: Kind, at = menu.target?.at ?? center(), column = "") {
    if (kind === "image") {
      location.current = at;
      picker.current?.click();
    } else insert(card(kind, at, { column }));
  }
  async function receive(file: File, at: XYPosition) {
    if (/\.(glanceboard|canvas)$/i.test(file.name)) return load(file);
    try {
      const { picture } = await import("./files");
      insert(card("image", at, picture(file, file.name)), false);
    } catch (e) { report(String(e)); }
  }
  function duplicate(n: Card) {
    insert({ ...n, id: uid(), position: { x: n.position.x + 36, y: n.position.y + 36 } }, false);
  }
  function modify(id: string, values: Partial<Wire>) {
    change(b => ({ ...b, edges: b.edges.map(e => e.id === id ? { ...e, ...values } : e) }));
  }
  function label(e: Wire) {
    request("Connection label", e.label, text => modify(e.id, { label: text }));
  }
  function rename(column?: string) {
    request(column ? "Rename column" : "New column", column ?? "", name => {
      if (!name || name === column) return;
      if (board.columns.includes(name)) return report("That column already exists.");
      change(b => ({ ...b, columns: column ? b.columns.map(c => c === column ? name : c) : [...b.columns, name],
        nodes: column ? b.nodes.map(n => (n.data.column || b.columns[0]) === column
          ? { ...n, data: { ...n.data, column: name } } : n) : b.nodes }));
    });
  }

  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || document.querySelector("dialog[open], :popover-open")) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && key === "f") { event.preventDefault(); input.current?.select(); return; }
    if ((event.target as Element).closest("input,textarea,select,[contenteditable=true]")) return;
    const selected = board.nodes.filter(n => n.selected);
    if (ctrl && key === "z") event.shiftKey ? redo() : undo();
    else if (ctrl && key === "y") redo();
    else if (key === "escape") { setTool(undefined); find(""); }
    else if (!canvas || (event.target as Element).closest("button")) return;
    else if (ctrl && key === "d" && selected.length === 1) duplicate(selected[0]);
    else if (key === "enter" && selected.length === 1) edit(selected[0].id);
    else if (key === "delete" && (selected.length || board.edges.some(e => e.selected)))
      change(b => remove(b, new Set(selected.map(n => n.id)), new Set(b.edges.filter(e => e.selected).map(e => e.id))));
    else if (key === "f") void flow.fitView({ duration: duration(), maxZoom: 1.4 });
    else return;
    event.preventDefault();
  });
  const paste = useEffectEvent((event: ClipboardEvent) => {
    if ((event.target as Element).closest("input,textarea,select,[contenteditable=true]") || document.querySelector("dialog[open]")) return;
    const file = event.clipboardData?.files[0];
    const text = event.clipboardData?.getData("text/plain");
    if (file) void receive(file, center());
    else if (text) insert(card("note", center(), { text }), false);
  });
  useEffect(() => {
    window.addEventListener("keydown", keydown);
    window.addEventListener("paste", paste);
    return () => { window.removeEventListener("keydown", keydown); window.removeEventListener("paste", paste); };
  }, []);

  const context = useMemo(() => ({ notes, editing, finish: () => edit(""), patch, search: find, hits, error: report }),
    [notes, editing, hits, report, change]);
  function finishGroup(rect: Rect, cards = board.nodes) {
    const frame = groupFrame(rect, cards);
    change(b => ({ ...b, nodes: [frame, ...b.nodes.map(n => n.selected ? { ...n, selected: false } : n)],
      edges: b.edges.map(e => e.selected ? { ...e, selected: false } : e) }));
    setTool(undefined);
  }
  const content = canvas ? <Canvas state={state} tool={tool} finishGroup={finishGroup}
    edit={edit} label={label} add={at => add("note", at)} />
    : <Kanban board={board} change={change} edit={edit} editing={editing} rename={rename} add={column => add("note", center(), column)} />;
  const links = Object.entries(routes).map(([key, name]) => <option key={key} value={key}>{name}</option>);
  return <>
    <div className="board-tools">
      <button className="board-new" onClick={() => add("note", center())}><Icon name="plus" />Note</button>
      <button onClick={event => menu.show(event, { at: center() })}>More ▾</button>
      <input hidden ref={picker} type="file" accept="image/*" onChange={event => {
        const file = event.target.files?.[0];
        if (file) void receive(file, location.current);
        event.target.value = "";
      }} />
      <button title="Undo (Ctrl+Z)" disabled={!state.past.length} onClick={undo}>↶</button>
      <button title="Redo (Ctrl+Y)" disabled={!state.future.length} onClick={redo}>↷</button>
      <select aria-label="Layout" value={board.layout} onChange={e => {
        const layout = e.target.value as Board["layout"];
        change(b => ({ ...b, layout }));
        setTool(undefined);
      }}><option value="canvas">Canvas</option><option value="kanban">Kanban</option></select>
      {canvas && <>
        <select title="New connections" aria-label="New connections" value={board.route} onChange={e => {
          const route = e.target.value as Route;
          change(b => ({ ...b, route }));
        }}>{links}</select>
        <select aria-label="Background" value={board.background} onChange={e => {
          const background = e.target.value as Board["background"];
          change(b => ({ ...b, background }));
        }}><option value="dots">Dots</option><option value="grid">Grid</option><option value="plain">Plain</option></select>
        <button aria-pressed={tool === "group"} title="Draw a group frame"
          onClick={() => setTool(tool === "group" ? undefined : "group")}>Group</button>
        <button aria-pressed={tool === "pen"} onClick={() => setTool(tool === "pen" ? undefined : "pen")}>Pen</button>
      </>}
      <div className="board-find">
        <Icon name="search" />
        <input ref={input} aria-label="Search board" placeholder="Find or #tag" value={query} onChange={e => find(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") jump(e.shiftKey ? -1 : 1); if (e.key === "Escape") find(""); }} />
        {hits && <><button disabled={!hits.size} title="Next match (Enter)" onClick={() => jump(1)}>
          {index >= 0 && index < hits.size && (index + 1) + "/"}{hits.size} ↓</button>
          <button title="Clear search" onClick={() => find("")}><Icon name="close" /></button></>}
      </div>
    </div>
    <div className="board-space" ref={root} onContextMenu={event => {
      const el = (event.target as Element).closest<HTMLElement>(".react-flow__node,.react-flow__edge,[data-card]");
      menu.show(event, { id: el?.dataset.id ?? el?.dataset.card, at: canvas ?
        flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }) : center() });
    }} onDragOver={e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
      onDrop={e => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file) void receive(file, canvas ? flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }) : center());
      }}>
      <CardContext value={context}>
        {stats && board.nodes.some(n => n.data.kind === "stat") ? <LiveStats>{content}</LiveStats> : content}
      </CardContext>
    </div>
    {menu.render("Board actions", <>
      {selection.length > 1 && <>
        <button onClick={() => finishGroup(flow.getNodesBounds(selection), selection)}>
          <Icon name="board" />Group together
        </button><hr />
      </>}
      {node ? <>
      <div className="board-palette">{colors.map((_, i) => <button key={i} title={["Theme","Red","Orange","Yellow","Green","Blue","Purple"][i]}
        style={{ background: tint(String(i)) }} onClick={() => patch(node.id, { color: i ? String(i) : "" })} />)}</div>
      <button onClick={() => edit(node.id)}>{node.data.kind === "group" ? "Rename group" : "Edit card"}</button>
      {node.data.kind === "embed" && reveal && notes.some(n => n.Id === node.data.text) &&
        <button onClick={() => reveal(node.data.text)}>Open in Notes</button>}
      {node.data.picture && <button onClick={() => void import("./files").then(({ download }) =>
        download(node.data.picture!, (node.data.title || "Picture") + "." + node.data.extension))}>Save picture</button>}
      <button onClick={() => duplicate(node)}><Icon name="copy" />Duplicate</button>
      <button onClick={() => change(b => ({ ...b, nodes: b.nodes.map(n => n.id === node.id ? { ...n, draggable: n.draggable === false } : n) }))}>
        <Icon name="pin" />{node.draggable === false ? "Unlock" : "Lock position"}</button>
      <button disabled={!board.edges.some(e => e.source === node.id || e.target === node.id)}
        onClick={() => change(b => ({ ...b, edges: b.edges.filter(e => e.source !== node.id && e.target !== node.id) }))}>Disconnect</button>
      <hr /><button className="danger" onClick={() => change(b => remove(b, new Set([node.id]), new Set()))}>
        <Icon name="trash" />{node.data.kind === "group" ? "Remove frame · keep cards" : "Delete card"}</button>
    </> : edge ? <>
      <button onClick={() => label(edge)}>Edit label</button>
      <button onClick={() => modify(edge.id, { source: edge.target, target: edge.source,
        sourceHandle: edge.targetHandle, targetHandle: edge.sourceHandle })}>Reverse arrow</button><hr />
      {Object.entries(routes).map(([key, name]) => <button key={key} onClick={() => modify(edge.id, { type: key as Route })}>
        {name}{key === edge.type && <Icon name="check" />}</button>)}
      <hr /><button className="danger" onClick={() => change(b => remove(b, new Set(), new Set([edge.id])))}>Delete connection</button>
    </> : <>
      <button onClick={() => add("note")}><Icon name="plus" />New note</button>
      <button onClick={() => add("image")}>Picture…</button>
      <button onClick={() => add("link")}>Web link</button>
      {notes.length > 0 && <button onClick={() => add("embed")}>Link existing note</button>}
      {stats && <button onClick={() => add("stat")}>Live metric</button>}
      {canvas && <>
        <button onClick={() => setTool("group")}>Group frame</button><hr />
        <button onClick={() => flow.fitView({ duration: duration(), maxZoom: 1.4 })}>Fit board</button>
        {!!board.strokes.length && <button onClick={() => change(b => ({ ...b, strokes: [] }))}>Clear drawing</button>}
      </>}
    </>}
    </>)}
  </>;
}
