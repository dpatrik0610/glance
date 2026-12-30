import { createContext, memo, useContext, useEffect, useEffectEvent, useState, type CSSProperties, type ReactNode } from "react";
import { Handle, NodeResizer, Position, useNodeConnections, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { attachment, pointSlots, splitAttachment } from "./points";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../Icon";
import Preview from "../notes/Preview";
import type { Note } from "../notes/model";
import { useSystem } from "../system/useSystem";
import { bytes, percent } from "../system/format";
import { adapterRate } from "../system/usageHistory";
import { metrics, tagPattern, tags, tint, type Card } from "./model";

export function noteText(note: Note) {
  return note.Kind === "Text" ? note.Text : note.Items.map(i => "- [" + (i.Done ? "x" : " ") + "] " + i.Text).join("\n");
}

export const CardContext = createContext<{
  notes: Note[];
  editing: string;
  finish: () => void;
  patch: (id: string, data: Partial<Card["data"]>) => void;
  search: (tag: string) => void;
  hits?: Set<string>;
  error: (message: string) => void;
}>(null!);

const Readings = createContext<Record<string, string>>({});
export function LiveStats({ children }: { children: ReactNode }) {
  const { current: s, failed } = useSystem(false, false);
  const values: Record<string, string> = s && !failed ? {
    CPU: percent(s.cpuPercent), GPU: percent(s.performance.gpuPercent),
    RAM: percent(s.totalBytes && s.availableBytes != null ? 100 * (1 - s.availableBytes / s.totalBytes) : null),
    Download: bytes(adapterRate(s.adapters, "receivedBytesPerSecond"), true),
    Upload: bytes(adapterRate(s.adapters, "sentBytesPerSecond"), true),
  } : {};
  return <Readings value={values}>{children}</Readings>;
}
function Metric({ name }: { name: string }) {
  const values = useContext(Readings);
  return <div className="board-stat"><Icon name="monitor" />{name}<strong>{values[name] ?? "—"}</strong></div>;
}

function Picture({ blob, alt }: { blob: Blob; alt: string }) {
  const [src, set] = useState("");
  useEffect(() => {
    const reader = new FileReader();
    reader.onload = () => set(String(reader.result));
    reader.readAsDataURL(blob);
    return () => reader.abort();
  }, [blob]);
  return src && <img draggable={false} src={src} alt={alt} />;
}

function Editor({ id, data }: Pick<Card, "id" | "data">) {
  const { notes, finish, patch } = useContext(CardContext);
  const { kind, title, text } = data;
  return <div className="board-edit nodrag nowheel nopan"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) finish(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || kind === "group"))) finish();
    }}>
    {kind === "stat" || kind === "embed" ?
      <select aria-label={kind === "stat" ? "Metric" : "Linked note"} autoFocus value={text}
        onChange={event => { patch(id, { text: event.target.value }); finish(); }}>
        {kind === "stat" ? metrics.map(m => <option key={m}>{m}</option>) : <>
          <option value="">Select a note</option>
          {notes.map(n => <option key={n.Id} value={n.Id}>{n.Title || n.Text.slice(0, 40) || "Untitled"}</option>)}
        </>}
      </select> : <>
        <input aria-label="Card title" placeholder="Title" autoFocus={kind === "group" || kind === "image"} value={title}
          onChange={event => patch(id, { title: event.target.value })} />
        {(kind === "note" || kind === "link") && <textarea autoFocus aria-label="Card content" value={text}
          placeholder={kind === "note" ? "Markdown and [#tags]…" : "https://…"}
          onChange={event => patch(id, { text: event.target.value })} />}
      </>}
    <button onClick={finish} title="Finish editing (Ctrl+Enter)"><Icon name="check" />Done</button>
  </div>;
}

export const CardBody = memo(function CardBody({ id, data }: Pick<Card, "id" | "data">) {
  const { editing, search, hits, notes, error } = useContext(CardContext);
  const note = data.kind === "embed" && notes.find(n => n.Id === data.text);
  const title = note ? note.Title : data.title;
  const text = note ? noteText(note) : data.kind === "embed" ? "Linked note unavailable" : data.text;
  const labels = tags(title + "\n" + text);
  const body = data.kind === "note" ? text.replace(tagPattern, "") : text;
  return <div className="board-card" data-kind={data.kind} data-match={hits && hits.has(id)}
    style={{ "--tint": tint(data.color) } as CSSProperties}>
    {editing === id ? <Editor id={id} data={data} /> : <div className="board-paper nowheel">
      {title && <strong>{title}</strong>}
      {data.kind === "image" ? data.picture ? <Picture blob={data.picture} alt={title || "Picture"} /> : "Picture missing"
        : data.kind === "stat" ? <Metric name={text} />
        : data.kind === "link" ? <button className="nodrag board-link" title={text}
          disabled={!/^https?:\/\//i.test(text)} onClick={() => void invoke("developer_open", { target: text }).catch(e => error(String(e)))}>
          <Icon name="network" />{text || "Double-click to add a link"}</button>
        : data.kind !== "group" && (body.trim() ? <Preview text={body} /> : !title && !labels.length && <em>Double-click to edit</em>)}
      {labels.length > 0 && <div className="board-tags">{labels.map(tag =>
        <button key={tag} className="nodrag" onClick={() => search("#" + tag)}>#{tag}</button>)}</div>}
    </div>}
  </div>;
});

const CardPoints = memo(function CardPoints({ id, width = 258, height = 78 }: Pick<NodeProps<Card>, "id" | "width" | "height">) {
  const connections = useNodeConnections();
  const used = connections.map(c => splitAttachment(c.source === id ? c.sourceHandle : c.targetHandle));
  const sides = Object.values(Position).map(side => {
    const horizontal = side === Position.Top || side === Position.Bottom;
    const length = horizontal ? width : height;
    const pairs = pointSlots(length, used.filter(p => p.side === side).map(p => p.slot));
    return { side, horizontal, pairs, gap: Math.min(22, (length - 24) / (2 * pairs.length)) };
  });
  const layout = sides.map(s => s.pairs.join(",") + "/" + s.gap).join(";");
  const update = useUpdateNodeInternals();
  const refresh = useEffectEvent(() => update(id));
  useEffect(() => { refresh(); }, [layout]);

  return sides.flatMap(({ side, horizontal, pairs, gap }) =>
    [0, ...pairs.flatMap(n => [-n, n])].map((slot, index) => {
      const offset = Math.sign(slot) * Math.ceil(index / 2) * gap;
      const point = attachment(side, slot);
      return <Handle key={point} id={point} type="source" position={side}
        className={slot ? "board-extra-point" : undefined}
        style={{ [horizontal ? "left" : "top"]: "calc(50% + " + offset + "px)" }} />;
    }));
});

function FlowCard({ id, data, selected, draggable, width, height }: NodeProps<Card>) {
  return <>
    <NodeResizer isVisible={selected && draggable} minWidth={150} minHeight={76} color="var(--accent)" />
    <CardBody id={id} data={data} />
    {!draggable && <span className="board-lock"><Icon name="pin" /></span>}
    <CardPoints id={id} width={width} height={height} />
  </>;
}
export const nodeTypes = { card: memo(FlowCard) };
