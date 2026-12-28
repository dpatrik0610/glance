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
