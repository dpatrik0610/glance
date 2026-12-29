import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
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

export function WindowsSettings() {
  const { enabled } = usePages();
  const cli = enabled("cli");
  const [shortcut, setShortcut] = useState<Shortcut>();
  const [draft, setDraft] = useState("");
  const [registration, setRegistration] = useState<Registration>();
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [shortcutError, setShortcutError] = useState("");
  const [registrationError, setRegistrationError] = useState("");

  useEffect(() => {
    let active = true;
    void invoke<Shortcut>("shortcut_status").then(status => {
      if (!active) return;
      setShortcut(status);
      setDraft(status.shortcut);
      setShortcutError(status.error ?? "");
    }).catch(error => { if (active) setShortcutError(String(error)); });
    void invoke<Registration>("registration_status").then(status => {
      if (!active) return;
      setRegistration(status);
      setRegistrationError("");
    }).catch(error => { if (active) setRegistrationError(String(error)); });
    return () => { active = false; };
  }, []);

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

  const locked = !shortcut || shortcut.disabled || applying;
  return (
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
      <label className="general-row">
        <span>Start with Windows<span className="details">Open in the tray when you sign in</span></span>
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
    </section>
  );
}
