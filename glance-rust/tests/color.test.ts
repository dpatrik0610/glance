import { expect, test } from "bun:test";
import { hexToHsv, hsvToHex } from "../src/components/color";

test("HSV matches the wheel positions and brightness", () => {
  expect(hsvToHex({ hue: 0, saturation: 1, value: 1 })).toBe("#ff0000");
  expect(hsvToHex({ hue: 90, saturation: 1, value: 1 })).toBe("#80ff00");
  expect(hsvToHex({ hue: 180, saturation: 0.5, value: 0.5 })).toBe("#408080");
  expect(hsvToHex({ hue: 270, saturation: 0, value: 0.5 })).toBe("#808080");
});

test("tab and theme colors round-trip without changing their hex values", () => {
  for (const hex of ["#000000", "#FFFFFF", "#808080", "#FF995E", "#7FD6A4", "#FF6EC7", "#A20BB5"]) {
    expect(hsvToHex(hexToHsv(hex))).toBe(hex.toLowerCase());
  }
});
