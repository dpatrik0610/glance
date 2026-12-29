import { isTauri } from "@tauri-apps/api/core";
import { WindowsSettings } from "./WindowsSettings";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { opacityRange, parseGeneral, percentRange, refreshRange } from "./general";

const key = "glance.general";
type Preferences = ReturnType<typeof parseGeneral>;

function load() {
  try {
    return parseGeneral(localStorage.getItem(key));
  } catch {
    return parseGeneral(null);
  }
}

function usePreferences() {
  const [prefs, setPrefs] = useState(load);
  const [saveError, setSaveError] = useState(false);
  const [windowError, setWindowError] = useState(false);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty("--window-opacity", prefs.opacity + "%");
    style.setProperty("--glow", String(prefs.glow / 100));
    style.setProperty("--terminal-transparency", prefs.terminalTransparency + "%");
  }, [prefs.opacity, prefs.glow, prefs.terminalTransparency]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    setPending(true);
    void getCurrentWindow().setAlwaysOnTop(prefs.alwaysOnTop).then(
      () => { if (active) setWindowError(false); },
      () => { if (active) setWindowError(true); },
    ).finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [prefs.alwaysOnTop]);

  function save(changes: Partial<Preferences>) {
    const next = { ...prefs, ...changes };
    setPrefs(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }

  return { ...prefs, save, saveError, windowError, pending };
}

const GeneralContext = createContext<ReturnType<typeof usePreferences> | null>(null);

export function GeneralProvider({ children }: { children: ReactNode }) {
  const settings = usePreferences();
  return <GeneralContext value={settings}>{children}</GeneralContext>;
}

export function useGeneral() {
  const settings = useContext(GeneralContext);
  if (!settings) throw new Error("Missing general settings");
  return settings;
}

export function GeneralSettings() {
  const settings = useGeneral();
  const { save, pending, windowError, saveError } = settings;

  function slider(id: "refreshMs" | "opacity" | "glow" | "terminalTransparency", label: string, range: typeof refreshRange) {
    const value = settings[id];
    const text = value + (id === "refreshMs" ? " ms" : "%");
    return (
      <label className="general-row">
        {label}
        <input type="range" aria-label={label} aria-valuetext={text} {...range} value={value}
          onChange={event => save({ [id]: event.target.valueAsNumber })} />
        <span>{text}</span>
      </label>
    );
  }

  return (
    <>
      {isTauri() && <WindowsSettings />}
      <section id="settings-monitoring" className="page-settings" tabIndex={-1}>
        <h2>Monitoring</h2>
        {slider("refreshMs", "Refresh rate", refreshRange)}
        <label className="general-row">
          Show temperatures in Fahrenheit
          <input type="checkbox" role="switch" checked={settings.fahrenheit}
            onChange={event => save({ fahrenheit: event.target.checked })} />
        </label>
      </section>
      <section id="settings-window" className="page-settings" tabIndex={-1}>
        <h2>Window</h2>
        {slider("opacity", "Window opacity", opacityRange)}
        {slider("glow", "Color glow", percentRange)}
        <label className="general-row">
          Always on top
          <input type="checkbox" role="switch" checked={settings.alwaysOnTop} disabled={pending}
            onChange={event => save({ alwaysOnTop: event.target.checked })} />
        </label>
        {windowError && <p role="alert" className="danger">Windows could not apply the always-on-top preference.</p>}
      </section>
      <section id="settings-terminal" className="page-settings" tabIndex={-1}>
        <h2>Terminal</h2>
        {slider("terminalTransparency", "Background transparency", percentRange)}
      </section>
      {saveError && <p role="alert" className="danger">Changes apply only to this window. Settings could not be saved.</p>}
    </>
  );
}
