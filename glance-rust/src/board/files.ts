import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, type FileEntry } from "@zip.js/zip.js/index-native.js";
import { card, kinds, newBoard, routes, wire, type Board, type Card, type Route } from "./model";
import { attachment, splitAttachment } from "./points";

const MB = 1024 * 1024;
const types: Record<string, string> = { png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", gif:"image/gif",
  webp:"image/webp", bmp:"image/bmp", avif:"image/avif", svg:"image/svg+xml" };
const str = (v: unknown) => typeof v === "string" ? v : "";
const num = (v: unknown, fallback = 0) => typeof v === "number" && Number.isFinite(v) ? v : fallback;
const side = (v: unknown, fallback: string) => ["left","right","top","bottom"].includes(str(v)) ? str(v) : fallback;
const route = (v: unknown) => Object.keys(routes).includes(str(v)) ? v as Route : "default";
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("Invalid board data.");
  return v as Record<string, unknown>;
}
function list(v: unknown, max = 10000) {
  if (!Array.isArray(v) || v.length > max) throw Error("Missing or oversized board collection.");
  return v.map(record);
}

export function picture(file: Blob, name: string) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (!Object.keys(types).includes(extension) || file.size > 32 * MB) throw Error("Choose a supported picture up to 32 MB.");
  return { extension, picture: file.slice(0, file.size, types[extension]) };
}

export function decodeBoard(value: unknown, files = new Map<string, Blob>(), canvasName?: string) {
  const raw = record(value);
  const canvas = canvasName !== undefined;
  const board = newBoard(canvasName || str(raw.Name) || "Board");
  if (!canvas) {
    board.ink = str(raw.Ink);
    board.strokes = list(raw.Strokes ?? []).map(s => ({ color: str(s.color),
      points: list(s.points, 100000).map(p => ({ x: num(p.x), y: num(p.y) })) }));
    board.route = route(raw.Route);
    board.layout = raw.Layout === "kanban" ? "kanban" : "canvas";
    if (raw.Background === "grid" || raw.Background === "plain") board.background = raw.Background;
    if (Array.isArray(raw.Columns)) {
      const cols = [...new Set(raw.Columns.map(str).filter(Boolean))];
      if (cols.length) board.columns = cols;
    }
    board.viewport = { x: num(raw.X, 40), y: num(raw.Y, 40), zoom: Math.min(4, Math.max(.1, num(raw.Zoom, 1))) };
  }
  const ids = new Map<string, Card>();
  for (const item of list(canvas ? raw.nodes : raw.Items)) {
    const key = str(canvas ? item.id : item.Id);
    if (!key || ids.has(key)) throw Error("Missing or repeated card ID.");
    if (!canvas && item.Kind === "timer") continue;
    const type = canvas ? item.type === "file" ? "link" : item.type === "text" ? "note" : item.type : item.Kind;
    const kind = kinds.find(k => k === type);
    if (!kind) throw Error("Unknown card type. The original file was left untouched.");
    const node = card(kind, { x: num(canvas ? item.x : item.X), y: num(canvas ? item.y : item.Y) }, {
      title: str(canvas ? item.label : item.Title), text: str(canvas ? item.text ?? item.url ?? item.file : item.Text),
      color: str(canvas ? item.color : item.Color), column: str(item.Column),
    });
    const file = str(item.File);
    const blob = files.get(file);
    if (kind === "image" && blob) Object.assign(node.data, picture(blob, file));
    node.width = Math.max(100, Math.min(20000, canvas ? num(item.width, 246) : num(item.W, 220) + 26));
    const height = num(canvas ? item.height : item.H);
    if (height > 0) node.height = Math.min(20000, Math.max(50, height));
    node.draggable = item.Locked !== true;
    ids.set(key, node);
    board.nodes.push(node);
  }
  for (const line of list((canvas ? raw.edges : raw.Edges) ?? [], 30000)) {
    const a = ids.get(str(canvas ? line.fromNode : line.From));
    const b = ids.get(str(canvas ? line.toNode : line.To));
    if (!a || !b) continue;
    const dx = b.position.x - a.position.x, dy = b.position.y - a.position.y;
    const [start, end] = Math.abs(dx) >= Math.abs(dy) ? dx >= 0 ? ["right","left"] : ["left","right"]
      : dy >= 0 ? ["bottom","top"] : ["top","bottom"];
    board.edges.push({ ...wire(a.id, b.id, route(line.Route)), label: str(canvas ? line.label : line.Label),
      sourceHandle: attachment(side(canvas ? line.fromSide : line.FromSide, start), canvas ? line.glanceFromSlot : line.FromSlot),
      targetHandle: attachment(side(canvas ? line.toSide : line.ToSide, end), canvas ? line.glanceToSlot : line.ToSlot) });
  }
  return board;
}

const filename = (n: Card) => n.data.picture ? n.id + "." + n.data.extension : null;
export function encodeBoard(b: Board) {
  return { Id: b.id, Name: b.name, Ink: b.ink, Strokes: b.strokes, Background: b.background, Layout: b.layout,
    Columns: b.columns, X: b.viewport.x, Y: b.viewport.y, Zoom: b.viewport.zoom, Route: b.route,
    Items: b.nodes.map(n => ({ Id: n.id, Kind: n.data.kind, X: n.position.x, Y: n.position.y,
      W: (n.width ?? 246) - 26, H: n.height ?? 0, Title: n.data.title, Text: n.data.text, File: filename(n),
      Color: n.data.color, Locked: n.draggable === false, Column: n.data.column })),
    Edges: b.edges.map(e => ({ Id: e.id, From: e.source, To: e.target, Label: e.label,
      FromSide: splitAttachment(e.sourceHandle).side, FromSlot: splitAttachment(e.sourceHandle).slot,
      ToSide: splitAttachment(e.targetHandle).side, ToSlot: splitAttachment(e.targetHandle).slot, Route: e.type })) };
}

const options = { useWebWorkers: false };
export async function pack(b: Board) {
  const manifest = JSON.stringify(encodeBoard(b));
  if (new Blob([manifest]).size > 16 * MB || b.nodes.length > 10000 || b.edges.length > 30000 ||
    b.strokes.length > 10000 || b.strokes.some(s => s.points.length > 100000))
    throw Error("Board exceeds the import limits. Split it before exporting.");
  const zip = new ZipWriter(new BlobWriter("application/zip"), options);
  await zip.add("board.json", new TextReader(manifest));
  for (const n of b.nodes) if (n.data.picture)
    await zip.add("pictures/" + filename(n), new BlobReader(n.data.picture), { level: 0 });
  const result = await zip.close();
  if (result.size > 256 * MB) throw Error("Board files must be under 256 MB.");
  return result;
}

async function unpack(entry: FileEntry, limit: number) {
  if (entry.uncompressedSize > limit || entry.encrypted) throw Error("Board entry is too large or encrypted.");
  return entry.getData(new BlobWriter(), { checkSignature: true, onprogress(size) {
    if (size > limit) throw Error("Board entry is too large.");
  } });
}

export async function readBoard(file: File) {
  if (file.size > 256 * MB) throw Error("Board files must be under 256 MB.");
  if (/\.canvas$/i.test(file.name)) {
    if (file.size > 16 * MB) throw Error("Canvas is too large.");
    return decodeBoard(JSON.parse(await file.text()), undefined, file.name.slice(0, -7));
  }
  const reader = new ZipReader(new BlobReader(file), options);
  try {
    const entries = new Map<string, FileEntry>();
    for await (const entry of reader.getEntriesGenerator()) {
      if (entries.size > 10001 || entries.has(entry.filename)) throw Error("Invalid board archive.");
      if (!entry.directory) entries.set(entry.filename, entry);
    }
    const manifest = entries.get("board.json");
    if (!manifest) throw Error("This archive has no board.json.");
    const data = record(JSON.parse(await (await unpack(manifest, 16 * MB)).text()));
    const files = new Map<string, Blob>();
    let left = 256 * MB;
    for (const item of list(data.Items)) {
      const name = str(item.File);
      const entry = entries.get("pictures/" + name);
      if (!entry || files.has(name)) continue;
      const blob = await unpack(entry, Math.min(left, 32 * MB));
      files.set(name, blob);
      left -= blob.size;
    }
    return decodeBoard(data, files);
  } finally { await reader.close(); }
}

export function canvasFile(board: Board) {
  if (board.ink || board.strokes.length || board.nodes.some(n => ["image", "embed", "stat"].includes(n.data.kind)))
    throw Error("Use .glanceboard to preserve pictures, linked notes, live metrics and drawings.");
  const nodes = board.nodes.map(({ id, position, width, height, measured, data: d }) => ({
    id, x: Math.round(position.x), y: Math.round(position.y), width: Math.round(width ?? 246),
    height: Math.round(height ?? measured?.height ?? 140), color: d.color || undefined,
    ... (d.kind === "group" ? { type: "group", label: d.title }
      : d.kind === "link" ? /^https?:\/\//i.test(d.text) ? { type:"link", url:d.text } : { type:"file", file:d.text }
      : { type:"text", text: (d.title ? "# " + d.title + "\n\n" : "") + d.text }) }));
  const edges = board.edges.map(e => ({ id:e.id, fromNode:e.source, toNode:e.target, label:e.label,
    fromSide: splitAttachment(e.sourceHandle).side, glanceFromSlot: splitAttachment(e.sourceHandle).slot,
    toSide: splitAttachment(e.targetHandle).side, glanceToSlot: splitAttachment(e.targetHandle).slot, toEnd:"arrow" }));
  return new Blob([JSON.stringify({ nodes, edges }, null, 2)], { type:"application/json" });
}

export function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.download = name.replace(/[<>:"/\\|?*]/g, "_");
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
