import { invoke, isTauri } from "@tauri-apps/api/core";
import { createContext, useContext, useState } from "react";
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

export function usePageSettings() {
  const [preferences, setPreferences] = useState(load);
  const [error, setError] = useState(false);
  const [cacheError, setCacheError] = useState(false);
  const [clipboardError, setClipboardError] = useState(false);
  const [cliOpen, setCliOpen] = useState(false);
  const [cleanBusy, setCleanBusy] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);

  async function save(next: Preferences) {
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

  return { ...pageAccess(preferences), preferences, save, error, cacheError, clipboardError,
    cliOpen, setCliOpen, cleanBusy, setCleanBusy, scanBusy, setScanBusy };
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
  const { preferences, save, enabled, available, cacheError, clipboardError, cliOpen, cleanBusy, scanBusy, error } = usePages();
  const { off, hidden } = preferences;
  const locks: Partial<Record<FeatureId, string>> = {};
  if (cliOpen) locks.cli = "Close terminal tabs before turning off CLI.";
  if (cleanBusy) locks.disk = locks["disk-clean"] = "Wait for cleanup to finish.";
  if (scanBusy) locks.disk = locks["disk-scan"] = "Finish or cancel the scan first.";

  return (
    <section id="settings-pages" className="page-settings" tabIndex={-1}>
      <h2>Pages</h2>
      {clipboardError && <p role="alert" className="danger">Couldn’t stop clipboard recording. Try again.</p>}
      <p className="details">Turn off features you don’t use. Hidden pages still open with Ctrl+K.</p>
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
