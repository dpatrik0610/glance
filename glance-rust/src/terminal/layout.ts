import type { TerminalRequest } from "./useExplorer";
import type { PageTab } from "../layout/Page";
import type { TabAppearance } from "./TabSettings";
import type { ShellProfile } from "./TerminalPane";

export const layoutKey = "glance.cli.layout";
export const shellLimit = 8;
const profiles = { powerShell: "PowerShell", commandPrompt: "Command Prompt" } satisfies Record<ShellProfile, string>;

export interface SessionTab extends PageTab<string>, TabAppearance {
  profile: ShellProfile;
  directory: string;
  panes: { id: string; directory?: string; command?: TerminalRequest["command"]; scriptId?: string }[];
  active: number;
  stacked: boolean;
  ratio: number;
}

export function session(number: number, profile: ShellProfile, directory: string, command?: TerminalRequest["command"], scriptId?: string): SessionTab {
  const id = "cli-session-" + number;
  return {
    id, profile, directory, label: `${profiles[profile]} ${number}`, icon: "terminal",
    panes: [{ id, command, scriptId }], active: 0, stacked: false, ratio: 50,
  };
}

export function isLocalFolder(path: unknown): path is string {
  return typeof path === "string" && /^[a-z]:\\/i.test(path) && !/[\x00-\x1f"<>|?*]/.test(path);
}

export function serializeLayout(tabs: SessionTab[], selected: string) {
  return JSON.stringify({
    selected: tabs.findIndex(tab => tab.id === selected),
    tabs: tabs.map(({ profile, directory, name, color, panes, active, stacked, ratio }) =>
      ({ profile, directory, name, color, split: panes.length === 2, active, stacked, ratio,
        folders: panes.map(pane => pane.directory) })),
  });
}

export function parseLayout(raw: string | null) {
  const tabs: SessionTab[] = [];
  let selected = 0;
  try {
    const data = JSON.parse(raw ?? "null");
    let remaining = shellLimit;
    if (Array.isArray(data?.tabs)) {
      for (const item of data.tabs.slice(0, shellLimit)) {
        if (!remaining) break;
        if ((item?.profile !== "powerShell" && item?.profile !== "commandPrompt")
          || typeof item.directory !== "string" || item.directory.includes("\0")) continue;
        const tab = session(tabs.length + 1, item.profile, item.directory);
        remaining--;
        if (typeof item.name === "string" && item.name.trim()) tab.name = item.name.slice(0, 64);
        if (typeof item.color === "string" && /^#[a-f0-9]{6}$/i.test(item.color)) tab.color = item.color;
        if (item.split === true && remaining) {
          tab.panes.push({ id: tab.id + "-split" });
          tab.active = item.active === 1 ? 1 : 0;
          tab.stacked = item.stacked === true;
          if (Number.isInteger(item.ratio) && item.ratio >= 20 && item.ratio <= 80) tab.ratio = item.ratio;
          remaining--;
        }
        tab.panes.forEach((pane, index) => {
          const folder = item.folders?.[index];
          if (isLocalFolder(folder)) pane.directory = folder;
        });
        tabs.push(tab);
      }
      if (Number.isInteger(data.selected)) selected = data.selected;
    }
  } catch {
    // Ignore damaged layouts.
  }
  return { tabs, selected: (tabs[selected] ?? tabs[0])?.id ?? "" };
}
