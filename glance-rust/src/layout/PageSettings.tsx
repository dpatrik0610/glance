import { invoke, isTauri } from "@tauri-apps/api/core";
import { createContext, useContext, useEffect, useState } from "react";
import { Icon } from "../Icon";
import { features, pageAccess, pages, parent, parsePreferences, type FeatureId, type Preferences } from "./pages";

const key = "glance.pages";

function load() {
  try {
    return parsePreferences(localStorage.getItem(key));
  } catch {
    return parsePreferences(null);
  }
}

export function loadPageAccess() {
  return pageAccess(load());
}

export function usePageSettings() {
  const [preferences, setPreferences] = useState(load);
  const [error, setError] = useState(false);
  const [cacheError, setCacheError] = useState(false);
  const [captureError, setCaptureError] = useState("");
  const [clipboardError, setClipboardError] = useState(false);
  const [scriptsError, setScriptsError] = useState("");
  const [cliOpen, setCliOpen] = useState(false);
  const [cleanBusy, setCleanBusy] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    void invoke("capture_shortcut", { shortcut: preferences.off.includes("notes") ? "" : preferences.capture ?? "" })
      .catch(error => setCaptureError(String(error)));
  }, []);

  async function save(next: Preferences, applyCapture = false) {
    if (isTauri() && (applyCapture || next.off.includes("notes") !== preferences.off.includes("notes"))) {
      try {
        await invoke("capture_shortcut", { shortcut: next.off.includes("notes") ? "" : next.capture ?? "" });
        setCaptureError("");
      } catch (error) {
        setCaptureError(String(error));
        if (applyCapture || next.off.includes("notes")) return;
      }
    }
    if (isTauri() && !preferences.off.includes("scripts") && next.off.includes("scripts")) {
      try {
        if (await invoke<boolean>("scripts_active")) {
          setScriptsError("Set scheduled scripts to Manual and wait for background runs to finish before turning off Scripts.");
          return;
        }
        setScriptsError("");
      } catch (reason) {
        setScriptsError(String(reason));
        return;
      }
    }
    if (isTauri() && !preferences.off.includes("clipboard") && next.off.includes("clipboard")) {
      try {
        await invoke("clipboard_mode", { mode: 0 });
        setClipboardError(false);
      } catch {
        setClipboardError(true);
        return;
      }
    }
    if (isTauri() && pageAccess(preferences).enabled("disk-scan") && !pageAccess(next).enabled("disk-scan")) {
      void invoke("disk_scan_clear").then(() => setCacheError(false), () => setCacheError(true));
    }
    setPreferences(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setError(false);
    } catch {
      setError(true);
    }
  }

  return { ...pageAccess(preferences), preferences, save, error, captureError, cacheError, clipboardError,
    scriptsError, cliOpen, setCliOpen, cleanBusy, setCleanBusy, scanBusy, setScanBusy };
}

export const PageSettingsContext = createContext<ReturnType<typeof usePageSettings> | null>(null);

export function usePages() {
  const settings = useContext(PageSettingsContext);
  if (!settings) throw new Error("Missing page settings");
  return settings;
}

function toggle<T>(values: T[], id: T) {
  return values.includes(id) ? values.filter(value => value !== id) : [...values, id];
}

export function PageSettings() {
  const { preferences, save, enabled, available, captureError, cacheError, clipboardError, scriptsError, cliOpen, cleanBusy, scanBusy, error } = usePages();
  const { off, hidden } = preferences;
  const locks: Partial<Record<FeatureId, string>> = {};
  if (cliOpen) locks.cli = "Close terminal tabs before turning off CLI.";
  if (cleanBusy) locks.disk = locks["disk-clean"] = "Wait for cleanup to finish.";
  if (scanBusy) locks.disk = locks["disk-scan"] = "Finish or cancel the scan first.";

  return (
    <section id="settings-pages" className="page-settings" tabIndex={-1}>
      <h2>Pages</h2>
      <label className="general-row">Reopen last page on startup
        <input type="checkbox" role="switch" checked={!!preferences.restorePage}
          onChange={event => save({ ...preferences, restorePage: event.target.checked })} />
      </label>
      <label className="general-row">{preferences.restorePage ? "Fallback page" : "Startup page"}
        <select value={preferences.startup ?? ""} onChange={event => save({ ...preferences,
          startup: pages.find(page => page.id === event.target.value)?.id })}>
          <option value="">Automatic</option>
          {pages.map(page => <option key={page.id} value={page.id}
            disabled={!available(page) || hidden.includes(page.id)}>{page.label}</option>)}
        </select>
      </label>
      {captureError && <p role="alert" className="danger">Quick capture · {captureError}</p>}
      {scriptsError && <p role="alert" className="danger">{scriptsError}</p>}
      {clipboardError && <p role="alert" className="danger">Couldn’t stop clipboard recording. Try again.</p>}
      <p className="details">Turn off features you don’t use. Hidden pages still open with Ctrl+K. If your startup page is unavailable, Glance opens the first available page.</p>
      {cacheError && <p role="alert" className="danger">The scan cache could not be released. Restart Glance to clear it.</p>}
      {error && <p role="alert" className="danger">Changes apply only to this window. Settings could not be saved.</p>}
      <div className="feature-row details"><span>Feature</span><span>Sidebar</span><span>Enabled</span></div>
      {features.map(({ id, label, icon }) => {
        const owner = parent[id];
        const inactive = owner && !enabled(owner);
        const page = pages.find(page => page.id === id);
        return (
          <div className="feature-row" key={id} data-child={!!owner} data-inactive={!!inactive}>
            <div><Icon name={icon} />{label}{locks[id] && <small className="details">{locks[id]}</small>}</div>
            {page && <button aria-pressed={!hidden.includes(page.id)} aria-label={label + " in sidebar"}
              disabled={!available(page)} onClick={() => save({ ...preferences, hidden: toggle(hidden, page.id) })}>
              {!available(page) ? "Off" : hidden.includes(page.id) ? "Hidden" : "Shown"}
            </button>}
            <input type="checkbox" role="switch" aria-label={label} disabled={inactive || !!locks[id]}
              checked={enabled(id)} onChange={() => save({ ...preferences, off: toggle(off, id) })} />
          </div>
        );
      })}
    </section>
  );
}
