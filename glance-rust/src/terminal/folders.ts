export const folderStorageKey = "glance.cli.folders.v1";

export function restoreFolders(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const saved: unknown = JSON.parse(raw);
    if (!Array.isArray(saved)) return [];
    return [...new Set(saved.filter((path): path is string => typeof path === "string")
      .map(path => path.trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

export function loadFolders() {
  try {
    return restoreFolders(localStorage.getItem(folderStorageKey));
  } catch {
    return [];
  }
}
