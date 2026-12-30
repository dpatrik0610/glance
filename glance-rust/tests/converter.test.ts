import { expect, test } from "bun:test";
import { parseTime, time } from "../src/converter/time";

test("trim times accept seconds and clock notation", () => {
  expect(parseTime("1:02:03.5")).toBe(3723.5);
  expect(parseTime("65.25")).toBe(65.25);
  for (const n of [0, 59.999, 60, 3612.1]) expect(parseTime(time(n))).toBeCloseTo(n, 3);
  for (const value of ["1:", "-2", "1:60", "1:2:3:4"]) expect(parseTime(value)).toBeNaN();
});
