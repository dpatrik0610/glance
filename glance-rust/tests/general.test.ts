import { expect, test } from "bun:test";
import { parseGeneral } from "../src/settings/general";

test("invalid settings fall back independently without enabling window pinning", () => {
  const defaults = parseGeneral(null);
  expect(parseGeneral("{")).toEqual(defaults);
  expect(parseGeneral('{"refreshMs":251,"opacity":0,"glow":0,"alwaysOnTop":"true","fahrenheit":true}'))
    .toEqual({ ...defaults, glow: 0, fahrenheit: true });
  for (const refreshMs of [250, 5000]) {
    const saved = { ...defaults, refreshMs, opacity: 10, glow: 100, terminalTransparency: 65, alwaysOnTop: true, hideFullscreen: false, islandOpacity: 84, islandTheme: "Mint" };
    expect(parseGeneral(JSON.stringify(saved))).toEqual(saved);
  }
});

test("Overtone requires an explicit opt-in", () => {
  expect(parseGeneral(null).overtone).toBe(false);
  expect(parseGeneral('{"overtone":"true"}').overtone).toBe(false);
  expect(parseGeneral('{"overtone":true}').overtone).toBe(true);
});

test("the island defaults to its own opacity and follows the app theme", () => {
  expect(parseGeneral('{"opacity":30,"islandOpacity":101,"islandTheme":42}')).toMatchObject({
    islandOpacity: 93, islandTheme: "", hideFullscreen: true,
  });
});

test("terminal background stays opaque for old or invalid preferences", () => {
  expect(parseGeneral("{}").terminalTransparency).toBe(0);
  expect(parseGeneral('{"terminalTransparency":101}').terminalTransparency).toBe(0);
  expect(parseGeneral('{"terminalTransparency":100}').terminalTransparency).toBe(100);
});
