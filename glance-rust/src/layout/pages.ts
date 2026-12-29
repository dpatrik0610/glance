export const monitorPages = [
  { id: "system", label: "System", icon: "monitor" },
  { id: "analysis", label: "Analysis", icon: "inspect" },
  { id: "startup", label: "Startup", icon: "startup" },
  { id: "network", label: "Network", icon: "network" },
  { id: "disk", label: "Disk", icon: "disk" },
] as const;

export const developerPages = [{ id: "cli", label: "CLI", icon: "terminal" }] as const;
export const settingsPage = { id: "settings", label: "Settings", icon: "settings" } as const;
export const pages = [...monitorPages, ...developerPages, settingsPage] as const;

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

const [system, ...otherMonitors] = monitorPages;
export const features = [system, ...systemTabs, ...otherMonitors, ...diskTabs, ...developerPages];
export type FeatureId = typeof features[number]["id"];
export const parent: Partial<Record<FeatureId, FeatureId>> = {
  "system-live": "system", "system-history": "system", analysis: "system", startup: "system",
  "disk-clean": "disk", "disk-scan": "disk",
};

export interface Preferences {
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
    off: features.map(f => f.id).filter(id => Array.isArray(data?.off) && data.off.includes(id)),
    hidden: pages.map(p => p.id).filter(id => id !== "settings" && Array.isArray(data?.hidden) && data.hidden.includes(id)),
  };
}

export function pageAccess({ off, hidden }: Preferences) {
  function enabled(id: FeatureId) {
    const owner = parent[id];
    return !off.includes(id) && (!owner || !off.includes(owner));
  }
  function available({ id }: NavigationPage) {
    if (id === "settings") return true;
    if (id === "system") return systemTabs.some(tab => enabled(tab.id));
    return enabled(id);
  }
  const inSidebar = (page: NavigationPage) => available(page) && !hidden.includes(page.id);
  return { enabled, available, inSidebar, home: pages.find(inSidebar)?.id ?? "settings" };
}
