import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type ReactNode } from "react";
import { usePages } from "../layout/PageSettings";

interface Shortcut {
  shortcut: string;
  disabled: boolean;
  error: string | null;
}

interface Registration {
  startup: boolean;
  explorer: boolean;
}

function RegistrationSettings() {
  const cli = usePages().enabled("cli");
  const [registration, setRegistration] = useState<Registration>();
  const [saving, setSaving] = useState(false);
  const [registrationError, setRegistrationError] = useState("");

  useEffect(() => {
    let active = true;
    void invoke<Registration>("registration_status").then(status => {
      if (!active) return;
      setRegistration(status);
      setRegistrationError("");
    }).catch(error => { if (active) setRegistrationError(String(error)); });
    return () => { active = false; };
  }, []);

  async function register(kind: keyof Registration, enabled: boolean) {
    setSaving(true);
    try {
      setRegistration(await invoke<Registration>("registration_set", { kind, enabled }));
      setRegistrationError("");
    } catch (error) {
      setRegistrationError(String(error));
    } finally {
      setSaving(false);
    }
  }

  return <>
    <label className="general-row">
      <span>Start with Windows<span className="details">Open Glance in the tray when you sign in</span></span>
      <input type="checkbox" role="switch" aria-label="Start with Windows" checked={registration?.startup ?? false}
        disabled={!registration || saving} onChange={event => void register("startup", event.target.checked)} />
    </label>
    <label className="general-row">
      <span>Open CLI from Explorer<span className="details">{cli ? "Add Open CLI to folder and drive menus" :
        "Enable CLI in Pages to open folders"}</span></span>
      <input type="checkbox" role="switch" aria-label="Open CLI from Explorer" checked={registration?.explorer ?? false}
        disabled={!registration || saving || (!cli && !registration.explorer)}
        onChange={event => void register("explorer", event.target.checked)} />
    </label>
    {registrationError && <p role="alert" className="danger">{registrationError}</p>}
  </>;
}

function CaptureShortcut({ disabled }: { disabled: boolean }) {
  const { preferences, save, captureError } = usePages();
  const [draft, setDraft] = useState(preferences.capture ?? "");
  const [saving, setSaving] = useState(false);
  return <>
    <form className="general-row shortcut-row" onSubmit={async event => {
      event.preventDefault();
      if (disabled || saving) return;
      setSaving(true);
      await save({ ...preferences, capture: draft.trim() }, true);
      setSaving(false);
    }}>
      <label htmlFor="capture-shortcut">Quick capture shortcut
        <span className="details">{disabled ? "Disabled with --no-hotkey" :
          preferences.capture && !captureError ? "Active · " + preferences.capture + " · Clear to disable" : "Save a new note from anywhere"}</span>
      </label>
      <input id="capture-shortcut" autoComplete="off" disabled={disabled || saving} spellCheck={false}
        maxLength={48} value={draft} placeholder="Win+Shift+N" onChange={event => setDraft(event.target.value)} />
      <button className="action" disabled={disabled || saving}>Apply</button>
    </form>
    {captureError && <p role="alert" className="danger">{captureError}</p>}
  </>;
}

export function WindowsSettings({ children }: { children: ReactNode }) {
  const { enabled } = usePages();
  const [bar, setBar] = useState<boolean>();
  const [barError, setBarError] = useState("");
  const [changingBar, setChangingBar] = useState(false);
  const [shortcut, setShortcut] = useState<Shortcut>();
  const [draft, setDraft] = useState("");
  const [applying, setApplying] = useState(false);
  const [shortcutError, setShortcutError] = useState("");

  useEffect(() => {
    let active = true;
    void invoke<boolean>("top_bar").then(value => {
      if (active) setBar(value);
    }).catch(error => { if (active) setBarError(String(error)); });
    void invoke<Shortcut>("shortcut_status").then(status => {
      if (!active) return;
      setShortcut(status);
      setDraft(status.shortcut);
      setShortcutError(status.error ?? "");
    }).catch(error => { if (active) setShortcutError(String(error)); });
    return () => { active = false; };
  }, []);

  async function changeBar(enabled: boolean) {
    setChangingBar(true);
    try {
      setBar(await invoke<boolean>("top_bar", { enabled }));
      setBarError("");
    } catch (error) {
      setBarError(String(error));
    } finally {
      setChangingBar(false);
    }
  }

  async function applyShortcut() {
    setApplying(true);
    try {
      const status = await invoke<Shortcut>("shortcut_set", { shortcut: draft.trim() });
      setShortcut(status);
      setDraft(status.shortcut);
      setShortcutError(status.error ?? "");
    } catch (error) {
      setShortcutError(String(error));
    } finally {
      setApplying(false);
    }
  }

  const locked = !shortcut || shortcut.disabled || applying;
  return (
    <>
    <section id="settings-windows" className="page-settings" tabIndex={-1}>
      <h2>Windows</h2>
      <form className="general-row shortcut-row" onSubmit={event => {
        event.preventDefault();
        if (!locked && draft.trim()) void applyShortcut();
      }}>
        <label htmlFor="shortcut">Show / hide shortcut
          <span className="details">{shortcut?.disabled ? "Disabled with --no-hotkey" :
            shortcut && !shortcut.error ? "Active · " + shortcut.shortcut : "Enter a combination like Win+Shift+G"}</span>
        </label>
        <input id="shortcut" value={draft} disabled={locked} spellCheck={false} autoComplete="off"
          placeholder="Win+Shift+G" maxLength={48} onChange={event => setDraft(event.target.value)} />
        <button className="action" disabled={locked || !draft.trim()}>Apply</button>
      </form>
      {shortcutError && <p role="alert" className="danger">{shortcutError}</p>}
      {enabled("notes") && <CaptureShortcut disabled={locked} />}
      <RegistrationSettings />
    </section>
    <section id="settings-island" className="page-settings" tabIndex={-1}>
      <h2>Top bar</h2>
      <label className="general-row">
        <span>Top bar<span className="details">Turn off to close the island and stop its monitoring</span></span>
        <input type="checkbox" role="switch" aria-label="Top bar" checked={bar ?? false}
          disabled={bar === undefined || changingBar} onChange={event => void changeBar(event.target.checked)} />
      </label>
      {barError && <p role="alert" className="danger">{barError}</p>}
      {children}
    </section>
    </>
  );
}
