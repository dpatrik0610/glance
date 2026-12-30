import { expect, test } from "bun:test";
import { swipe } from "../src/island/swipe";
import { resist } from "../src/motion/resistance";

test("drag resistance increases with distance and bounds travel in both directions", () => {
  expect(resist(0, 80)).toBe(0);
  expect(resist(-40, 80)).toBe(-resist(40, 80));
  expect(resist(80, 80)).toBeGreaterThan(resist(40, 80));
  expect(resist(80, 80)).toBeLessThan(2 * resist(40, 80));
  expect(resist(1000, 80)).toBeLessThan(80);
});

test("island drags use the dominant direction and ignore click jitter", () => {
  expect(swipe(12, -9)).toBeUndefined();
  expect(swipe(20, -8)).toBe("right");
  expect(swipe(-35, 18)).toBe("left");
  expect(swipe(7, -18)).toBe("up");
  expect(swipe(-15, 20)).toBe("down");
});
