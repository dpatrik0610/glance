import { isTauri } from "@tauri-apps/api/core";
import { GeneralSettings } from "./GeneralSettings";
import { PageSettings } from "../layout/PageSettings";
import { useState } from "react";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import { isBuiltIn, type Theme } from "../themes/theme";
import type { useThemes } from "../themes/useThemes";

function Preview({ colors }: Theme) {
  return (
    <div className="preview" aria-hidden="true" style={{ background: colors.bg }}>
      <div style={{ background: colors.surface, borderColor: colors.border }}>
        <i style={{ background: colors.text }} />
        <i style={{ background: colors.muted }} />
        <div className="bars">
          {[30, 55, 40, 65, 92, 75, 50, 70, 38, 48, 80, 60].map((height, i) =>
            <i key={i} style={{ background: colors.accent, height: height + "%" }} />)}
        </div>
      </div>
    </div>
  );
}

function SettingsOutline() {
  return (
    <nav className="settings-outline" aria-label="Settings groups">
      <strong><Icon name="settings" />General</strong>
      {isTauri() && <a href="#settings-windows">Windows</a>}
      <a href="#settings-monitoring">Monitoring</a>
      <a href="#settings-window">Window</a>
      <a href="#settings-terminal">Terminal</a>
      <strong><Icon name="palette" />Appearance</strong>
      <a href="#settings-colors">Color theme</a>
      <a href="#settings-custom">Custom themes</a>
      <strong><Icon name="sidebar" />Pages</strong>
      <a href="#settings-pages">Features &amp; sidebar</a>
    </nav>
  );
}

export function SettingsPage({ themes, active, selectTheme, importTheme, removeTheme }: ReturnType<typeof useThemes>) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [paletteError, setPaletteError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [savedTheme, setSavedTheme] = useState<string | null>(null);

  return (
    <Page title="Settings">
      <div className="settings-layout">
        <SettingsOutline />
        <div className="settings-groups">
          <GeneralSettings />
          <section id="settings-colors" tabIndex={-1}>
            <h2>Color theme</h2>
            <div className="palettes">
              {themes.map(theme => (
                <button key={theme.name} aria-pressed={theme === active} onClick={() => {
                  setConfirm(false);
                  setPaletteError(selectTheme(theme.name));
                }}>
                  <Preview {...theme} />
                  <span>{theme.name}{theme === active && <Icon name="check" />}</span>
                </button>
              ))}
            </div>
            {!isBuiltIn(active.name) && (
              <div className="actions">
                {confirm && <button onClick={() => setConfirm(false)}>Cancel</button>}
                <button className="danger" onClick={() => {
                  if (confirm) setPaletteError(removeTheme(active.name));
                  setConfirm(!confirm);
                }}>{confirm ? "Confirm removal" : "Remove " + active.name}</button>
              </div>
            )}
            {paletteError && <p role="alert" className="danger">{paletteError}</p>}
          </section>
          <section id="settings-custom" tabIndex={-1}>
            <form className="editor" onSubmit={event => {
              event.preventDefault();
              const message = importTheme(draft);
              setError(message);
              if (!message) {
                setDraft("");
                setConfirm(false);
                setPaletteError(null);
                setSavedTheme("Theme saved and applied.");
              }
            }}>
              <h2><label htmlFor="theme">Custom themes</label></h2>
              <p>Paste a JSON palette or edit a copy of the current theme. Give it a unique name and use six-digit hex colors.</p>
              <textarea id="theme" spellCheck={false} rows={6} placeholder="Paste theme JSON here" value={draft}
                onChange={event => { setDraft(event.target.value); setError(null); setSavedTheme(null); }} />
              {error && <p role="alert" className="danger">{error}</p>}
              {savedTheme && <p role="status">{savedTheme}</p>}
              <div className="actions">
                <button type="button" className="action" disabled={!!draft.trim()} onClick={() => {
                  setDraft(JSON.stringify({ ...active, name: "My theme" }, null, 2));
                  setError(null);
                  setSavedTheme(null);
                }}>Use current as template</button>
                <button className="primary" disabled={!draft.trim()}>Save and apply</button>
              </div>
            </form>
          </section>
          <PageSettings />
        </div>
      </div>
    </Page>
  );
}
