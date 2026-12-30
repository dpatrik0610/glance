export const generalKey = "glance.general";

export function loadGeneral() {
  try {
    return parseGeneral(localStorage.getItem(generalKey));
  } catch {
    return parseGeneral(null);
  }
}

export const refreshRange = { min: 250, max: 5000, step: 250 };
export const opacityRange = { min: 10, max: 100, step: 1 };
export const percentRange = { min: 0, max: 100, step: 1 };

function setting(value: unknown, { min, max, step }: typeof refreshRange, fallback: number) {
  return typeof value === "number" && value >= min && value <= max && value % step === 0 ? value : fallback;
}

export function parseGeneral(raw: string | null) {
  let prefs;
  try {
    prefs = JSON.parse(raw ?? "{}") ?? {};
  } catch {
    prefs = {};
  }
  return {
    blur: prefs.blur !== false,
    compactTabs: prefs.compactTabs === true,
    keepHistory: prefs.keepHistory !== false,
    slimMaximized: prefs.slimMaximized !== false,
    songAlerts: prefs.songAlerts === true,
    islandWidth: prefs.islandWidth === 400 ? 400 : prefs.islandWidth === 520 ? 520 : 440,
    refreshMs: setting(prefs.refreshMs, refreshRange, 1000),
    opacity: setting(prefs.opacity, opacityRange, 78),
    islandOpacity: setting(prefs.islandOpacity, opacityRange, 93),
    islandTheme: typeof prefs.islandTheme === "string" ? prefs.islandTheme : "",
    overtone: prefs.overtone === true,
    hideFullscreen: prefs.hideFullscreen !== false,
    glow: setting(prefs.glow, percentRange, 60),
    terminalTransparency: setting(prefs.terminalTransparency, percentRange, 0),
    alwaysOnTop: prefs.alwaysOnTop === true,
    fahrenheit: prefs.fahrenheit === true,
  };
}
