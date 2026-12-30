import { expect, test } from "bun:test";
import { builtIns, parseTheme, restoreThemes } from "../src/themes/theme";

const custom = { ...builtIns[0], name: "Ochre" };

test("every built-in palette can be copied, renamed and pasted", () => {
  for (const theme of builtIns) {
    const copy = { ...theme, name: `${theme.name} copy` };
    expect(parseTheme(JSON.stringify(copy), builtIns)).toEqual(copy);
  }
});

test("rejects malformed, oversized, duplicate or unsafe imports", () => {
  const colors = custom.colors;
  for (const json of [
    "{",
    " ".repeat(8192) + JSON.stringify(custom),
    JSON.stringify({ ...custom, name: " rust " }),
    JSON.stringify({ ...custom, name: "ochre" }),
    JSON.stringify({ ...custom, name: "\u202Eevil" }),
    JSON.stringify({ ...custom, colors: {} }),
    JSON.stringify({ ...custom, colors: { ...colors, bg: "url(https://example.org)" } }),
    JSON.stringify({ ...custom, colors: { ...colors, "--unknown": "#ffffff" } }),
    JSON.stringify({ ...custom, colors: { ...colors, text: colors.bg } }),
    JSON.stringify({ ...custom, colors: { ...colors, "on-accent": colors.accent } }),
    JSON.stringify({ ...custom, style: "display:none" }),
  ]) {
    expect(typeof parseTheme(json, [...builtIns, custom])).toBe("string");
  }
});

test("restores selection and skips invalid or duplicate stored themes", () => {
  const json = JSON.stringify({
    active: custom.name,
    custom: [null, { name: "Sienna", colors: {} }, custom, custom, builtIns[0]],
  });
  expect(restoreThemes(json)).toEqual({ themes: [...builtIns, custom], active: custom });
});

test("upgrading preserves a selected custom palette with a new built-in name", () => {
  const saved = [{ ...custom, name: "Iris" }, { ...custom, name: "Iris (custom)" }];
  const { active, themes } = restoreThemes(JSON.stringify({ active: "Iris", custom: saved }));
  expect(active).toEqual({ ...custom, name: "Iris (custom 2)" });
  expect(themes).toEqual([...builtIns, active, saved[1]]);
});

test("fresh or corrupt storage falls back to the default", () => {
  for (const json of [null, "{", '{"active":"missing","custom":[]}']) {
    expect(restoreThemes(json)).toEqual({ themes: builtIns, active: builtIns[0] });
  }
});
