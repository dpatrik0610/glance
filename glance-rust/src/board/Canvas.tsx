import { useRef, type PointerEvent } from "react";
import { Background, BackgroundVariant, ConnectionMode, ReactFlow, SelectionMode, useReactFlow, useViewport, ViewportPortal,
  type Rect, type XYPosition } from "@xyflow/react";
import { carryGroup, groupDrag } from "./groups";
import { nodeTypes } from "./Cards";
import { wire, type Card, type Wire, type Stroke } from "./model";
import type { useBoard } from "./store";

export const duration = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 320;

function Zoom() {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return <div className="board-zoom">
    <button title="Zoom out" onClick={() => flow.zoomOut({ duration: duration() })}>−</button>
    <button title="Actual size" onClick={() => flow.zoomTo(1, { duration: duration() })}>{Math.round(zoom * 100)}%</button>
    <button title="Zoom in" onClick={() => flow.zoomIn({ duration: duration() })}>+</button>
    <button onClick={() => flow.fitView({ duration: duration(), padding: .18, maxZoom: 1.4 })}>Fit</button>
  </div>;
}

function Drawing({ strokes, pen, add }: { strokes: Stroke[]; pen: boolean; add: (s: Stroke) => void }) {
  const flow = useReactFlow();
  const points = useRef<XYPosition[]>([]);
  const line = useRef<SVGPolylineElement>(null);
  function draw(event: PointerEvent) {
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const last = points.current[points.current.length - 1];
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 1 / flow.getZoom()) return;
    points.current.push(point);
    const vertex = line.current?.ownerSVGElement?.createSVGPoint();
    if (vertex) line.current?.points.appendItem(Object.assign(vertex, point));
  }
  return <>
    <ViewportPortal><svg className="board-lines">
      {strokes.map((s, i) => <polyline key={i} stroke={/^#[0-9a-f]{6}$/i.test(s.color) ? s.color : "var(--accent)"}
        points={s.points.map(p => p.x + "," + p.y).join(" ")} />)}
      <polyline ref={line} stroke="var(--accent)" />
    </svg></ViewportPortal>
    {pen && <div className="board-pen" onPointerDown={event => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      draw(event);
    }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) draw(event); }}
      onLostPointerCapture={() => {
        if (points.current.length > 1) add({ points: points.current, color: "" });
        points.current = [];
        line.current?.points.clear();
      }} />}
  </>;
}

function FrameTool({ create }: { create: (rect: Rect) => void }) {
  const flow = useReactFlow();
  const start = useRef<XYPosition>({ x: 0, y: 0 });
  const preview = useRef<HTMLDivElement>(null);
  function rectangle(event: PointerEvent) {
    const { x, y } = start.current;
    return { x: Math.min(x, event.clientX), y: Math.min(y, event.clientY),
      width: Math.abs(x - event.clientX), height: Math.abs(y - event.clientY) };
  }
  return <div className="board-pen" onPointerDown={event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.stopPropagation();
    start.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }} onPointerMove={event => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = rectangle(event);
    const box = event.currentTarget.getBoundingClientRect();
    Object.assign(preview.current!.style, { display: "block", left: rect.x - box.x + "px", top: rect.y - box.y + "px",
      width: rect.width + "px", height: rect.height + "px" });
  }} onLostPointerCapture={() => { if (preview.current) preview.current.style.display = "none"; }}
    onPointerUp={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const rect = rectangle(event);
      if (rect.width < 5 || rect.height < 5) return;
      const zoom = flow.getZoom();
      create({ ...flow.screenToFlowPosition(rect), width: rect.width / zoom, height: rect.height / zoom });
    }}><div className="board-frame-preview" ref={preview} /></div>;
}

export function Canvas({ state, tool, finishGroup, edit, label, add }: {
  state: ReturnType<typeof useBoard>;
  tool?: "pen" | "group";
  finishGroup: (rect: Rect) => void;
  edit: (id: string) => void;
  label: (edge: Wire) => void;
  add: (at: XYPosition) => void;
}) {
  const { draft: board, change } = state;
  const flow = useReactFlow<Card, Wire>();
  const drag = useRef<ReturnType<typeof groupDrag>>(undefined);
  return <div className="board-canvas" onDoubleClick={event => {
    if ((event.target as Element).classList.contains("react-flow__pane"))
      add(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  }}>
    <ReactFlow<Card, Wire> nodes={board.nodes} edges={board.edges} nodeTypes={nodeTypes}
      proOptions={{ hideAttribution: true }}
      defaultViewport={board.viewport} minZoom={.1} maxZoom={4} zoomOnDoubleClick={false}
      selectionOnDrag selectionMode={SelectionMode.Partial} panOnDrag={[1]} panActivationKeyCode="Space"
      elevateNodesOnSelect={false}
      onNodeDragStart={(_, __, nodes) => { drag.current = groupDrag(board.nodes, nodes); }}
      onSelectionDragStart={(_, nodes) => { drag.current = groupDrag(board.nodes, nodes); }}
      connectionMode={ConnectionMode.Loose} deleteKeyCode={null} edgesReconnectable
      isValidConnection={c => c.source !== c.target}
      onNodeDoubleClick={(event, node) => {
        if (!(event.target as Element).closest(".board-edit")) edit(node.id);
      }}
      onEdgeDoubleClick={(_, edge) => label(edge)}
      onNodesChange={changes => {
        const events = changes.toArray();
        const commit = !events.some(c => c.type === "dimensions" && c.resizing)
          && events.some(c => c.type === "position" ? !c.dragging : c.type === "dimensions" && c.resizing === false);
        const group = drag.current;
        const carry = group && events.some(c => c.type === "position" && c.id === group.anchor);
        if (commit) drag.current = undefined;
        change(b => {
          const nodes = changes.applyTo(b.nodes);
          return { ...b, nodes: carry ? carryGroup(b.nodes, nodes, group) : nodes };
        }, commit ? "commit" : "draft");
      }}
      onEdgesChange={changes => change(b => ({ ...b, edges: changes.applyTo(b.edges) }), "draft")}
      onConnect={c => change(b => ({ ...b, edges: [...b.edges, { ...wire(c.source, c.target, b.route), ...c }] }))}
      onReconnect={(edge, c) => change(b => ({ ...b, edges: b.edges.map(e => e.id === edge.id ? { ...e, ...c } : e) }))}
      onMoveEnd={(_, viewport) => change(b => ({ ...b, viewport }), "view")}>
      {board.background !== "plain" && <Background gap={24} size={1.3}
        color="color-mix(in srgb, var(--text) 16%, transparent)"
        variant={board.background === "grid" ? BackgroundVariant.Lines : BackgroundVariant.Dots} />}
      <Drawing pen={tool === "pen"} strokes={board.strokes} add={s => change(b => ({ ...b, strokes: [...b.strokes, s] }))} />
      {tool === "group" && <FrameTool create={finishGroup} />}
      <Zoom />
      {tool !== "pen" && <small className="board-gestures">{tool === "group"
        ? "Drag around cards to group · Esc to cancel" : "Drag to select · Space + drag to pan"}</small>}
    </ReactFlow>
    {!board.nodes.length && !board.strokes.length && !tool && <div className="board-empty">
      <svg width="176" height="70" viewBox="0 0 176 70" fill="none" stroke="currentColor">
        <path d="M37 35C75 35 65 12 104 12M37 35C75 35 65 58 124 58" strokeDasharray="4 4" />
        <rect x="1" y="21" width="36" height="28" rx="6" /><rect x="104" y="1" width="46" height="22" rx="6" />
        <rect x="124" y="47" width="51" height="22" rx="6" /><circle cx="37" cy="35" r="3" fill="currentColor" />
      </svg>
      <h2>Double-click to start a note</h2>
      <span>Right-click for more · Drag between dots to connect</span>
    </div>}
  </div>;
}
