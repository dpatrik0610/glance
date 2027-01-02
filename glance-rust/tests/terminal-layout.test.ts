import { expect, test } from "bun:test";
import { parseLayout, serializeLayout, session, shellLimit } from "../src/terminal/layout";

test("CLI restores the selected tab and pane without replaying commands", () => {
  const tab = session(2, "commandPrompt", "C:\\work", "private command");
  tab.panes.push({ id: "split", scriptId: "private-script" });
  Object.assign(tab, { active: 1, stacked: true, ratio: 35, name: "Build", color: "#123abc" });
  const raw = serializeLayout([session(1, "powerShell", ""), tab], tab.id);
  expect(raw).not.toContain("private command");
  expect(raw).not.toContain("private-script");
  const restored = parseLayout(raw);
  expect(restored.selected).toBe(restored.tabs[1]!.id);
  expect(restored.tabs[1]).toMatchObject({
    active: 1, stacked: true, ratio: 35, name: "Build", color: "#123abc", directory: "C:\\work", profile: "commandPrompt",
  });
  expect(restored.tabs[1]!.panes).toHaveLength(2);
});

test("routine commands stay out of restored CLI tabs", () => {
  const tab = session(1, "powerShell", "C:\\work", { powershell: "git status\nbun run dev" });
  const raw = serializeLayout([tab], tab.id);
  expect(raw).not.toContain("git status");
  expect(parseLayout(raw).tabs[0]!.panes[0]!.command).toBeUndefined();
});

test("each pane resumes in its own local folder after reordering tabs", () => {
  const tab = session(1, "powerShell", "C:\\original");
  tab.panes[0]!.directory = "D:\\my project";
  tab.panes.push({ id: "split", directory: "C:\\src;test" });
  const raw = serializeLayout([session(2, "commandPrompt", ""), tab], tab.id);
  expect(parseLayout(raw).tabs[1]!.panes.map(p => p.directory)).toEqual(["D:\\my project", "C:\\src;test"]);
});

test("older layouts and invalid folder reports keep the original directory", () => {
  for (const folders of [undefined, [".."], ["\\\\server\\share"], ["C:\\bad\0path"]]) {
    const tab = { profile: "commandPrompt", directory: "C:\\work", folders };
    const restored = parseLayout(JSON.stringify({ tabs: [tab] })).tabs[0]!;
    expect(restored.directory).toBe(tab.directory);
    expect(restored.panes[0]!.directory).toBeUndefined();
  }
});

test("CLI rejects invalid shells and bounds restored layouts by total panes", () => {
  expect(parseLayout("{").tabs).toEqual([]);
  const entry = { profile: "powerShell", directory: "", command: "ignored", split: true, ratio: 101 };
  const { tabs } = parseLayout(JSON.stringify({ tabs: [null, { ...entry, profile: "other" }, ...Array(10).fill(entry)] }));
  expect(tabs.flatMap(tab => tab.panes)).toHaveLength(shellLimit);
  expect(tabs[0]?.panes[0]?.command).toBeUndefined();
  expect(tabs[0]?.ratio).toBe(50);
});
