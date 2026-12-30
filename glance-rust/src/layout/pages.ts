export const monitorPages = [
  { id: "system", label: "System", icon: "monitor" },
  { id: "analysis", label: "Analysis", icon: "inspect" },
  { id: "startup", label: "Startup", icon: "startup" },
  { id: "network", label: "Network", icon: "network" },
  { id: "disk", label: "Disk", icon: "disk" },
] as const;

export const todayPage = { id: "today", label: "Today", icon: "today" } as const;
export const lifePages = [
  { id: "money", label: "Money", icon: "money" },
  { id: "weather", label: "Weather", icon: "weather" },
] as const;
export const musicPages = [
  { id: "music", label: "Now Playing", icon: "music" },
  { id: "overtone", label: "Overtone", icon: "waveform" },
] as const;
export const googlePages = [
  { id: "calendar", label: "Calendar", icon: "calendar" },
  { id: "maps", label: "Maps", icon: "maps" },
] as const;
export const moneyTabs = [
  { id: "money-budget", label: "Budget", icon: "money" },
  { id: "money-bills", label: "Bills", icon: "receipt" },
  { id: "money-exchange", label: "Exchange", icon: "exchange" },
  { id: "money-stocks", label: "Stocks", icon: "stocks" },
] as const;
export type MoneyTab = typeof moneyTabs[number]["id"];
export const toolPages = [
  { id: "notes", label: "Notes", icon: "notes" },
  { id: "board", label: "Board", icon: "board" },
  { id: "tasks", label: "Tasks", icon: "check" },
  { id: "clipboard", label: "Clipboard", icon: "clipboard" },
  { id: "timer", label: "Timer", icon: "timer" },
  { id: "color", label: "Color", icon: "palette" },
  { id: "compare", label: "Compare", icon: "compare" },
  { id: "password", label: "Password", icon: "key" },
] as const;
export const developerPages = [
  { id: "cli", label: "CLI", icon: "terminal" },
  { id: "git", label: "Git", icon: "git" },
  { id: "docker", label: "Docker", icon: "docker" },
  { id: "cloudflare", label: "Cloudflare", icon: "cloudflare" },
  { id: "ports", label: "Ports", icon: "ports" },
  { id: "json", label: "JSON", icon: "code" },
] as const;
export const settingsPage = { id: "settings", label: "Settings", icon: "settings" } as const;
export const pages = [...monitorPages, todayPage, ...lifePages, ...musicPages, ...googlePages, ...toolPages, ...developerPages, settingsPage] as const;

export type MonitorPage = Exclude<typeof monitorPages[number]["id"], "analysis" | "startup">;
export type NavigationPage = typeof pages[number];
export type PageId = NavigationPage["id"];

export const systemTabs = [
  { id: "system-live", label: "Live", icon: "monitor" },
  { id: "system-history", label: "History", icon: "history" },
] as const;
export const diskTabs = [
  { id: "disk-clean", label: "Clean", icon: "clean" },
  { id: "disk-scan", label: "Scan", icon: "search" },
] as const;

export const compareTabs = [
  { id: "compare-files", label: "Files", icon: "copy" },
  { id: "compare-folders", label: "Folders", icon: "folder" },
  { id: "compare-duplicates", label: "Duplicates", icon: "copy" },
] as const;
export const passwordTabs = [
  { id: "password-generator", label: "Generator", icon: "key" },
  { id: "password-hash", label: "Hash", icon: "code" },
] as const;
const [system, ...otherMonitors] = monitorPages;
export const features = [system, ...systemTabs, ...otherMonitors, ...diskTabs, todayPage, ...lifePages, ...moneyTabs, ...musicPages, ...googlePages, ...toolPages.flatMap(page =>
  [page, ...(page.id === "compare" ? compareTabs : page.id === "password" ? passwordTabs : [])]
), ...developerPages];
export type FeatureId = typeof features[number]["id"];
export const parent: Partial<Record<FeatureId, FeatureId>> = {
  tasks: "notes",
  "system-live": "system", "system-history": "system", analysis: "system", startup: "system",
  "money-budget": "money", "money-bills": "money", "money-exchange": "money", "money-stocks": "money",
  "disk-clean": "disk", "disk-scan": "disk",
  "password-generator": "password", "password-hash": "password",
  "compare-files": "compare", "compare-folders": "compare", "compare-duplicates": "compare",
};

export interface Preferences {
  startup?: PageId;
  capture?: string;
  off: FeatureId[];
  hidden: PageId[];
}

export function parsePreferences(raw: string | null): Preferences {
  let data;
  try {
    data = JSON.parse(raw ?? "null");
  } catch {
    data = null;
  }
  return {
    capture: typeof data?.capture === "string" && data.capture.length <= 48 ? data.capture : undefined,
    startup: pages.find(page => page.id === data?.startup)?.id,
    off: features.map(f => f.id).filter(id => Array.isArray(data?.off) && data.off.includes(id)),
    hidden: pages.map(p => p.id).filter(id => id !== "settings" && Array.isArray(data?.hidden) && data.hidden.includes(id)),
  };
}

export function pageAccess({ off, hidden, startup }: Preferences) {
  function enabled(id: FeatureId) {
    const owner = parent[id];
    return !off.includes(id) && (!owner || !off.includes(owner));
  }
  function available({ id }: Pick<NavigationPage, "id">) {
    if (id === "settings") return true;
    if (id === "system") return systemTabs.some(tab => enabled(tab.id));
    if (id === "money") return moneyTabs.some(tab => enabled(tab.id));
    if (id === "password") return passwordTabs.some(tab => enabled(tab.id));
    if (id === "compare") return compareTabs.some(tab => enabled(tab.id));
    return enabled(id);
  }
  const inSidebar = (page: NavigationPage) => available(page) && !hidden.includes(page.id);
  const preferred = pages.find(page => page.id === startup && inSidebar(page));
  return { enabled, available, inSidebar, home: preferred?.id ?? pages.find(inSidebar)?.id ?? "settings" };
}
