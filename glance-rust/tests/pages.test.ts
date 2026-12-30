import { expect, test } from "bun:test";
import { pageAccess, pages, parsePreferences, toolPages } from "../src/layout/pages";

test("Compare stays in Tools while either tab is enabled", () => {
  const compare = toolPages.find(page => page.id === "compare")!;
  const prefs = parsePreferences('{"off":["compare-files"]}');
  expect(pageAccess(prefs).available(compare)).toBe(true);
  prefs.off.push("compare-folders");
  expect(pageAccess(prefs).available(compare)).toBe(false);
});

test("hidden pages stay searchable and Settings is always reachable", () => {
  const prefs = parsePreferences('{"hidden":["network","settings","unknown"],"off":["system","disk","notes","clipboard","weather","maps","music","timer","color","cli","git","docker","cloudflare","ports","money","json","compare","password"]}');
  const access = pageAccess(prefs);
  expect(pages.filter(access.available).map(page => page.id)).toEqual(["network", "settings"]);
  expect(pages.filter(access.inSidebar).map(page => page.id)).toEqual(["settings"]);
  expect(access.home).toBe("settings");
  expect(access.enabled("disk-scan")).toBe(false);
});

test("restoring a parent retains tab preferences and skips empty System", () => {
  const prefs = parsePreferences('{"off":["system","system-live","startup"]}');
  expect(pageAccess(prefs).enabled("system-history")).toBe(false);
  prefs.off = prefs.off.filter(id => id !== "system");
  expect(pageAccess(prefs).enabled("system-history")).toBe(true);
  expect(pageAccess(prefs).enabled("startup")).toBe(false);
  prefs.off.push("system-history");
  expect(pageAccess(prefs).home).toBe("analysis");
});

test("invalid saved settings fall back to defaults", () => {
  for (const raw of [null, "{", '{"off":"system","hidden":[null,3]}']) {
    expect(parsePreferences(raw)).toEqual({ off: [], hidden: [] });
  }
});

test("Password stays available with only Hash enabled", () => {
  const password = toolPages.find(page => page.id === "password")!;
  const prefs = parsePreferences('{"off":["password-generator"]}');
  expect(pageAccess(prefs).available(password)).toBe(true);
  prefs.off.push("password-hash");
  expect(pageAccess(prefs).available(password)).toBe(false);
});
