import type { Edge, Node, Viewport, XYPosition } from "@xyflow/react";

export const colors = ["", "#ff8086", "#ffa068", "#f7d367", "#63dca4", "#63c9f8", "#bd99ff"];
export const routes = { default: "Curve", step: "Square", smoothstep: "Rounded", straight: "Straight" };
export type Route = keyof typeof routes;
export const metrics = ["CPU", "GPU", "RAM", "Download", "Upload"];
export const kinds = ["note", "image", "link", "stat", "group", "embed"] as const;
export type Kind = typeof kinds[number];
export type Card = Node<{
  kind: Kind;
  title: string;
  text: string;
  color: string;
  column: string;
  picture?: Blob;
  extension?: string;
}, "card">;
export type Wire = Edge & { type: Route; label: string };
export type Stroke = { points: XYPosition[]; color: string };
export interface Board {
  id: string;
  name: string;
  nodes: Card[];
  edges: Wire[];
  layout: "canvas" | "kanban";
  columns: string[];
  viewport: Viewport;
  background: "dots" | "grid" | "plain";
  ink: string;
  strokes: Stroke[];
  route: Route;
}

export const uid = () => crypto.randomUUID().replace(/-/g, "");
export function newBoard(name = "Board"): Board {
  return { id: uid(), name, nodes: [], edges: [], layout: "canvas", columns: ["To do", "Doing", "Done"],
    viewport: { x: 40, y: 40, zoom: 1 }, background: "dots", ink: "", strokes: [], route: "default" };
}

export function card(kind: Kind, position: XYPosition, data: Partial<Card["data"]> = {}): Card {
  return { id: uid(), position, type: "card", width: kind === "group" ? 460 : 258,
    ...(kind === "group" && { height: 300, zIndex: -1 }),
    data: { kind, title: "", text: kind === "stat" ? "CPU" : "", column: "", color: "", ...data } };
}

export function wire(source: string, target: string, type: Route): Wire {
  return { id: uid(), source, target, type, label: "", sourceHandle: "right", targetHandle: "left",
    markerEnd: { type: "arrowclosed", width: 18, height: 18 } };
}

export const tagPattern = /\[#([^\s\[\]#]+)\]/gu;
export function tags(text: string) {
  return [...new Set(Array.from(text.matchAll(tagPattern), m => m[1].toLowerCase()))];
}

export function matches(text: string, query: string) {
  const lower = text.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word => {
    const tag = /^\[?#([^\[\]#]+)\]?$/.exec(word);
    return tag ? tags(lower).includes(tag[1]) : lower.includes(word);
  });
}

export function remove(board: Board, nodes: Set<string>, edges: Set<string>): Board {
  return { ...board, nodes: board.nodes.filter(n => !nodes.has(n.id)),
    edges: board.edges.filter(e => !edges.has(e.id) && !nodes.has(e.source) && !nodes.has(e.target)) };
}

export function tint(color: string) {
  return colors[Number(color)] || (/^#[\da-f]{6}$/i.test(color) ? color : "var(--accent)");
}
