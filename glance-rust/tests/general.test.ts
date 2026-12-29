import { expect, test } from "bun:test";
import { parseGeneral } from "../src/settings/general";

test("invalid settings fall back independently without enabling window pinning", () => {
  const defaults = parseGeneral(null);
  expect(parseGeneral("{")).toEqual(defaults);
  expect(parseGeneral('{"refreshMs":251,"opacity":0,"glow":0,"alwaysOnTop":"true","fahrenheit":true}'))
    .toEqual({ ...defaults, glow: 0, fahrenheit: true });
  for (const refreshMs of [250, 5000]) {
    const saved = { refreshMs, opacity: 10, glow: 100, terminalTransparency: 65, alwaysOnTop: true, fahrenheit: false };
    expect(parseGeneral(JSON.stringify(saved))).toEqual(saved);
  }
});

test("terminal background stays opaque for old or invalid preferences", () => {
  expect(parseGeneral("{}").terminalTransparency).toBe(0);
  expect(parseGeneral('{"terminalTransparency":101}').terminalTransparency).toBe(0);
  expect(parseGeneral('{"terminalTransparency":100}').terminalTransparency).toBe(100);
});
