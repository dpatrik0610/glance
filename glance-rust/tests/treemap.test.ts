import { expect, test } from "bun:test";
import { treemap } from "../src/disk/treemap";

test("scan tiles fill the map without overlap and represent each item's byte share", () => {
  const entries = [70, 18, 8, 3, 1, 0].map(bytes => ({ bytes }));
  const tiles = treemap(entries);
  expect(tiles).toHaveLength(5);
  for (const [i, tile] of tiles.entries()) {
    const { left, top, width, height } = tile;
    expect(tile.index).toBe(i);
    expect(width * height).toBeCloseTo(entries[i].bytes * 100);
    expect(left + width).toBeLessThanOrEqual(100);
    expect(top + height).toBeLessThanOrEqual(100);
    for (const other of tiles.slice(0, i)) {
      expect(left >= other.left + other.width || top >= other.top + other.height).toBe(true);
    }
  }
});

test("empty folders and zero-byte files produce no tiles", () => {
  expect(treemap([])).toEqual([]);
  expect(treemap([{ bytes: 0 }])).toEqual([]);
});
