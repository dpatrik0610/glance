import { isTauri } from "@tauri-apps/api/core";
import { usePages } from "../layout/PageSettings";
import { NotificationSettings } from "./NotificationSettings";
import { WindowsSettings } from "./WindowsSettings";
import type { Theme } from "../themes/theme";
import { RecordingControls, useRecording } from "../clipboard/RecordingControls";
import { WeatherSettings } from "./WeatherSettings";
import { Effect, getCurrentWindow } from "@tauri-apps/api/window";
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { generalKey, loadGeneral, opacityRange, percentRange, refreshRange } from "./general";

type Preferences = ReturnType<typeof loadGeneral>;

function usePreferences() {
  const [prefs, setPrefs] = useState(loadGeneral);
  const [saveError, setSaveError] = useState(false);
  const [windowError, setWindowError] = useState(false);
  const [blurError, setBlurError] = useState(false);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty("--window-opacity", prefs.opacity + "%");
    style.setProperty("--glow", String(prefs.glow / 100));
    style.setProperty("--terminal-transparency", prefs.terminalTransparency + "%");
  }, [prefs.opacity, prefs.glow, prefs.terminalTransparency]);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("compact-tabs", prefs.compactTabs);
  }, [prefs.compactTabs]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const window = getCurrentWindow();
    const apply = prefs.blur ? window.setEffects({ effects: [Effect.Acrylic] }) : window.clearEffects();
    void apply.then(() => { if (active) setBlurError(false); }, () => { if (active) setBlurError(true); });
    return () => { active = false; };
  }, [prefs.blur]);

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
      localStorage.setItem(generalKey, JSON.stringify(next));
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }

  return { ...prefs, save, saveError, windowError, blurError, pending };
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

export function OvertoneSwitch() {
  const { overtone, save } = useGeneral();
  const available = usePages().enabled("overtone");
  return <label className="general-row">
    <span>Enable Overtone<span className="details">{available
      ? "Replace the top bar while Spotify plays. Synced lyrics use track details sent to LRCLIB."
      : "Turn on Overtone in Features & sidebar first."}</span></span>
    <input type="checkbox" role="switch" aria-label="Enable Overtone" disabled={!available}
      checked={available && overtone} onChange={event => save({ overtone: event.target.checked })} />
  </label>;
}

function ClipboardSettings() {
  const recording = useRecording();
  return <section id="settings-clipboard" className="page-settings" tabIndex={-1}>
    <h2>Clipboard</h2>
    <RecordingControls recording={recording} settings />
  </section>;
}

export function GeneralSettings({ themes }: { themes: Theme[] }) {
  const settings = useGeneral();
  const { enabled, preferences, save: savePages } = usePages();
  const { save, pending, windowError, saveError } = settings;

  function toggle(id: "compactTabs" | "blur" | "slimMaximized" | "keepHistory" | "songAlerts" | "hideFullscreen" | "fahrenheit",
    label: string, detail?: string) {
    return <label className="general-row">
      <span>{label}{detail && <small className="details">{detail}</small>}</span>
      <input type="checkbox" role="switch" aria-label={label} checked={settings[id]}
        onChange={event => save({ [id]: event.target.checked })} />
    </label>;
  }

  function slider(id: "refreshMs" | "opacity" | "islandOpacity" | "glow" | "terminalTransparency", label: string, range: typeof refreshRange) {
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
      {isTauri() && <WindowsSettings>
        {toggle("slimMaximized", "Slim over maximized windows", "Hover over the strip to reveal the island.")}
        {toggle("hideFullscreen", "Hide in fullscreen")}
        <label className="general-row">Top bar size
          <select value={settings.islandWidth} onChange={event => save({ islandWidth: Number(event.target.value) })}>
            <option value="400">Small</option>
            <option value="440">Medium</option>
            <option value="520">Large</option>
          </select>
        </label>
        <label className="general-row">Top bar theme
          <select value={themes.some(t => t.name === settings.islandTheme) ? settings.islandTheme : ""}
            onChange={event => save({ islandTheme: event.target.value })}>
            <option value="">Follow Glance</option>
            {themes.map(t => <option key={t.name}>{t.name}</option>)}
          </select>
        </label>
        {slider("islandOpacity", "Top bar opacity", opacityRange)}
      </WindowsSettings>}
      {isTauri() && <NotificationSettings fahrenheit={settings.fahrenheit} />}
      <section id="settings-monitoring" className="page-settings" tabIndex={-1}>
        <h2>Monitoring</h2>
        {slider("refreshMs", "Refresh rate", refreshRange)}
        {toggle("fahrenheit", "Show sensor temperatures in Fahrenheit")}
        {(enabled("system-history") || enabled("analysis")) &&
          toggle("keepHistory", "Save usage history", "Save one sample per minute locally for up to 30 days, including while Glance runs in the tray. Turning this off keeps existing samples.")}
      </section>
      <section id="settings-window" className="page-settings" tabIndex={-1}>
        <h2>Window</h2>
        {slider("opacity", "Window opacity", opacityRange)}
        {slider("glow", "Color glow", percentRange)}
        {isTauri() && toggle("blur", "Blur background", "Frost the glass behind the main window.")}
        {settings.blurError && <p role="alert" className="danger">Windows couldn’t apply the background effect.</p>}
        {toggle("compactTabs", "Compact tabs", "Show page tabs as icons. Terminal tabs keep their names.")}
        <label className="general-row">
          Always on top
          <input type="checkbox" role="switch" checked={settings.alwaysOnTop} disabled={pending}
            onChange={event => save({ alwaysOnTop: event.target.checked })} />
        </label>
        {windowError && <p role="alert" className="danger">Windows could not apply the always-on-top preference.</p>}
      </section>
      {enabled("weather") && <WeatherSettings />}
      {isTauri() && (enabled("music") || enabled("overtone")) && <section id="settings-media" className="page-settings" tabIndex={-1}>
        <h2>Music</h2>
        {enabled("music") && toggle("songAlerts", "Song change alerts", "Show new tracks briefly on the top bar while it’s enabled.")}
        <OvertoneSwitch />
      </section>}
      {isTauri() && enabled("clipboard") && <ClipboardSettings />}
      {enabled("cli") && <section id="settings-terminal" className="page-settings" tabIndex={-1}>
        <h2>Terminal</h2>
        <label className="general-row">
          <span>Restore tabs and split panes<small className="details">Start fresh shells in their original folders when CLI opens. Glance won’t replay commands or save output.</small></span>
          <input type="checkbox" role="switch" checked={!!preferences.restoreCli}
            onChange={event => savePages({ ...preferences, restoreCli: event.target.checked })} />
        </label>
        {slider("terminalTransparency", "Background transparency", percentRange)}
      </section>}
      {saveError && <p role="alert" className="danger">Changes apply only to this window. Settings could not be saved.</p>}
    </>
  );
}
