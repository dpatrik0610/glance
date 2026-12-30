import type { Rect } from "@xyflow/react";
import { card, type Card } from "./model";

function bounds(n: Card): Rect {
  return { ...n.position, width: n.width ?? n.measured?.width ?? 0, height: n.height ?? n.measured?.height ?? 0 };
}

export function groupFrame(rect: Rect, nodes: Card[]) {
  let { x, y } = rect;
  let right = x + rect.width, bottom = y + rect.height;
  for (const n of nodes) {
    if (n.data.kind === "group") continue;
    const r = bounds(n);
    if (r.x >= rect.x + rect.width || r.y >= rect.y + rect.height ||
        r.x + r.width <= rect.x || r.y + r.height <= rect.y) continue;
    x = Math.min(x, r.x - 16);
    y = Math.min(y, r.y - 36);
    right = Math.max(right, r.x + r.width + 16);
    bottom = Math.max(bottom, r.y + r.height + 16);
  }
  return { ...card("group", { x, y }, { title: "Group" }),
    width: Math.max(150, right - x), height: Math.max(80, bottom - y) };
}

export function groupDrag(nodes: Card[], dragged: Card[]) {
  const frames = dragged.filter(n => n.data.kind === "group").map(bounds);
  if (!frames.length) return;
  const moving = new Set(dragged.map(n => n.id));
  const carried = new Set<string>();
  for (const n of nodes) {
    if (moving.has(n.id) || n.draggable === false) continue;
    const r = bounds(n);
    if (frames.some(f => f.x <= r.x && f.y <= r.y && f.x + f.width >= r.x + r.width &&
      f.y + f.height >= r.y + r.height)) carried.add(n.id);
  }
  return { anchor: dragged[0].id, carried };
}

export function carryGroup(before: Card[], after: Card[], drag: NonNullable<ReturnType<typeof groupDrag>>) {
  const from = before.find(n => n.id === drag.anchor)?.position;
  const to = after.find(n => n.id === drag.anchor)?.position;
  if (!from || !to) return after;
  return after.map(n => drag.carried.has(n.id) ? { ...n, position: {
    x: n.position.x + (to.x - from.x), y: n.position.y + (to.y - from.y),
  } } : n);
}
