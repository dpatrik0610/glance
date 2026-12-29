import { expect, test } from "bun:test";
import { dialFraction, formatMbps } from "../src/network/speed";

test("the speed needle interpolates between dial marks and stops at both ends", () => {
  expect(dialFraction(-2)).toBe(0);
  expect(dialFraction(100)).toBe(0.5);
  expect(dialFraction(175)).toBe(4.5 / 8);
  expect(dialFraction(10000)).toBe(1);
  expect(formatMbps(0)).toBe("0.0");
  expect(formatMbps(234.5)).toBe("235");
});
