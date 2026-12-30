import { expect, test } from "bun:test";
import { musicPages, pageAccess, pages, parsePreferences, toolPages } from "../src/layout/pages";

test("Music pages can be hidden or disabled independently", () => {
  const access = pageAccess(parsePreferences('{"hidden":["music"],"off":["overtone"]}'));
  expect(musicPages.filter(access.inSidebar)).toEqual([]);
  expect(musicPages.filter(access.available).map(page => page.id)).toEqual(["music"]);
  expect(access.enabled("overtone")).toBe(false);
});

test("Converter combines legacy pages and keeps independent tab settings", () => {
  const page = toolPages.find(p => p.id === "converter")!;
  const prefs = parsePreferences('{"startup":"media","hidden":["images"],"off":["images"]}');
  expect(pageAccess(prefs).home).toBe("converter");
  expect(parsePreferences(JSON.stringify(prefs)).converterTab).toBe("media");
  expect(pageAccess(prefs).enabled("images")).toBe(false);
  expect(pageAccess(prefs).enabled("media")).toBe(true);
  expect(pageAccess({ ...prefs, off: ["converter"] }).enabled("media")).toBe(false);
  expect(pageAccess({ ...prefs, off: ["images", "media"] }).available(page)).toBe(false);
  expect(parsePreferences('{"hidden":["images","media"]}').hidden).toEqual(["converter"]);
});

test("Compare stays in Tools while any tab is enabled", () => {
  const compare = toolPages.find(page => page.id === "compare")!;
  const prefs = parsePreferences('{"off":["compare-files"]}');
  expect(pageAccess(prefs).available(compare)).toBe(true);
  prefs.off.push("compare-folders");
  expect(pageAccess(prefs).available(compare)).toBe(true);
  prefs.off.push("compare-duplicates");
  expect(pageAccess(prefs).available(compare)).toBe(false);
});

test("hidden pages stay searchable and Settings is always reachable", () => {
  const prefs = parsePreferences('{"hidden":["network","settings","unknown"],"off":["system","disk","today","notes","board","clipboard","weather","maps","calendar","music","overtone","timer","images","media","color","cli","scripts","git","docker","cloudflare","ports","money","json","compare","password"]}');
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
    expect(parsePreferences(raw)).toEqual({ off: [], hidden: [], restorePage: false, restoreCli: false });
  }
});

test("Password stays available with only Hash enabled", () => {
  const password = toolPages.find(page => page.id === "password")!;
  const prefs = parsePreferences('{"off":["password-generator"]}');
  expect(pageAccess(prefs).available(password)).toBe(true);
  prefs.off.push("password-hash");
  expect(pageAccess(prefs).available(password)).toBe(false);
});

test("startup page respects visibility and feature access", () => {
  const prefs = parsePreferences('{"startup":"today"}');
  expect(pageAccess(prefs).home).toBe("today");
  expect(pageAccess({ ...prefs, hidden: ["today"] }).home).toBe("system");
  expect(pageAccess({ ...prefs, off: ["today"] }).home).toBe("system");
  expect(pageAccess(parsePreferences('{"startup":"unknown"}')).home).toBe("system");
});

test("restoring the last page is opt-in and respects visibility and availability", () => {
  const prefs = parsePreferences('{"startup":"today","restorePage":true}');
  expect(pageAccess(prefs, "cli").home).toBe("cli");
  expect(pageAccess({ ...prefs, restorePage: false }, "cli").home).toBe("today");
  expect(pageAccess({ ...prefs, hidden: ["cli"] }, "cli").home).toBe("today");
  expect(pageAccess({ ...prefs, off: ["cli"] }, "cli").home).toBe("today");
  expect(pageAccess(prefs, "obsolete").home).toBe("today");
});
