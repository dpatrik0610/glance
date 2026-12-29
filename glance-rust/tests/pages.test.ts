import { expect, test } from "bun:test";
import { pageAccess, pages, parsePreferences } from "../src/layout/pages";

test("hidden pages stay searchable and Settings is always reachable", () => {
  const prefs = parsePreferences('{"hidden":["network","settings","unknown"],"off":["system","disk","cli"]}');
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
