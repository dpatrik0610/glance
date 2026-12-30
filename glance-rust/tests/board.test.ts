import { expect, test } from "bun:test";
import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { canvasFile, decodeBoard, encodeBoard, pack, readBoard } from "../src/board/files";
import { card, matches, remove, tags } from "../src/board/model";
import { carryGroup, groupDrag, groupFrame } from "../src/board/groups";
import { pointSlots } from "../src/board/points";

test("card sides add pairs as wires arrive and retain used points when resized", () => {
  expect(pointSlots(258, [])).toEqual([1]);
  expect(pointSlots(258, [0, -1])).toEqual([1, 2, 3]);
  expect(pointSlots(78, [0, -1, 4])).toEqual([1, 4]);
});

test("frames include partial hits, carry only enclosed unlocked cards and avoid double movement", () => {
  const note = (x: number) => ({ ...card("note", { x, y: 30 }), measured: { height: 85 } });
  const first = note(10), second = note(310), locked = { ...note(100), draggable: false };
  const outside = note(560);
  const nodes = [first, second, locked, outside];
  const frame = groupFrame({ x: 200, y: 60, width: 120, height: 35 }, nodes);
  expect(frame.position).toEqual({ x: -6, y: -6 });
  expect(frame.width).toBe(590);
  const before = [frame, ...nodes];
  const drag = groupDrag(before, [frame, first])!;
  const after = before.map(n => n === frame || n === first
    ? { ...n, position: { x: n.position.x + 12, y: n.position.y - 5 } } : n);
  const moved = carryGroup(before, after, drag);
  expect(moved.map(n => n.position.x)).toEqual([6, 22, 322, 100, 560]);
  expect(moved[2].position.y).toBe(25);
  expect(groupDrag(before, [first])).toBeUndefined();
});

const legacy = {
  Id: "old", Name: "Research", Ink: "opaque", Background: "grid", X: 10, Y: -8, Zoom: 1.3,
  Layout: "kanban", Columns: ["Ideas", "Ready"],
  Items: [
    { Id: "a", Kind: "note", Text: "Example [#topic]", Column: "Ready", W: 220, H: 0, Locked: true },
    { Id: "b", Kind: "image", File: "pic.png", X: 400 },
    { Id: "c", Kind: "timer" },
  ],
  Edges: [{ From: "a", To: "b", Label: "see" }, { From: "b", To: "c" }],
};

test("tags are exact, case independent and combinable with free text", () => {
  const text = "Ship [#Rust] [#rust] [#UI-2]";
  expect(tags(text)).toEqual(["rust", "ui-2"]);
  expect(matches(text, "ship #rust [#ui-2]")).toBe(true);
  expect(matches(text, "#rus")).toBe(false);
});

test("old archive imports independently and round trips pictures and custom routes", async () => {
  const archive = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await archive.add("board.json", new TextReader(JSON.stringify(legacy)));
  await archive.add("pictures/pic.png", new TextReader("example"));
  const file = new File([await archive.close()], "old.glanceboard");
  const board = await readBoard(file);
  const second = await readBoard(file);
  expect(board.id).not.toBe(second.id);
  expect(board.nodes[0].id).not.toBe(second.nodes[0].id);
  expect(board.nodes).toHaveLength(2);
  expect(board.nodes[0]).toMatchObject({ width: 246, draggable: false, data: { column: "Ready" } });
  expect(board.edges).toHaveLength(1);
  expect(board.edges[0]).toMatchObject({ source: board.nodes[0].id, target: board.nodes[1].id, label: "see" });
  Object.assign(board.edges[0], { type: "step", sourceHandle: "top:-1", targetHandle: "bottom:2" });
  board.strokes.push({ color: "", points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] });
  const result = await readBoard(new File([await pack(board)], "new.glanceboard"));
  expect(result.edges[0]).toMatchObject({ type: "step", sourceHandle: "top:-1", targetHandle: "bottom:2" });
  expect(result.strokes).toEqual(board.strokes);
  expect(result.viewport).toEqual(board.viewport);
  expect(encodeBoard(result).Items[0].W).toBe(220);
  expect(result.ink).toBe(legacy.Ink);
  expect(await result.nodes[1].data.picture?.text()).toBe("example");
  expect(() => canvasFile(result)).toThrow();
  expect(remove(result, new Set([result.nodes[1].id]), new Set()).edges).toHaveLength(0);
});

test("invalid archives and duplicate IDs are rejected", async () => {
  await expect(readBoard(new File(["broken"], "bad.glanceboard"))).rejects.toThrow();
  expect(() => decodeBoard({ Items: [legacy.Items[0], legacy.Items[0]] })).toThrow();
  expect(() => decodeBoard({ Items: [{ Id: "a", Kind: "unknown" }] })).toThrow();
});

test("JSON Canvas imports text, links and attachment points", async () => {
  const data = { nodes: [{ id: "1", type: "text", text: "Hello" }, { id: "2", type: "link", url: "https://example.org" }],
    edges: [{ fromNode: "1", toNode: "2", fromSide: "bottom", toSide: "top" }] };
  const board = decodeBoard(data, undefined, "Map");
  board.edges[0].targetHandle = "top:1";
  const result = await readBoard(new File([canvasFile(board)], "Map.canvas"));
  expect(result.name).toBe("Map");
  expect(result.edges[0].sourceHandle).toBe("bottom");
  expect(result.edges[0].targetHandle).toBe("top:1");
  expect(result.nodes[1].data.text).toBe("https://example.org");
});
