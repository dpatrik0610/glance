import { useState } from "react";
import { Icon } from "../Icon";
import { Page, TabPanel, type PageTab } from "../layout/Page";
import { isBuiltIn, type Theme } from "./theme";
import type { useThemes } from "./useThemes";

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

const settingsTabs = [
  { id: "settings-appearance", label: "Appearance", icon: "palette" },
  { id: "settings-custom", label: "Custom themes", icon: "code" },
] as const satisfies readonly PageTab<string>[];

export function Appearance({ themes, active, selectTheme, importTheme, removeTheme }: ReturnType<typeof useThemes>) {
  const [tab, setTab] = useState<typeof settingsTabs[number]["id"]>("settings-appearance");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [paletteError, setPaletteError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [savedTheme, setSavedTheme] = useState<string | null>(null);

  return (
    <Page title="Settings" tabs={settingsTabs} selected={tab} onSelect={setTab}>
      <TabPanel id="settings-appearance" active={tab === "settings-appearance"}>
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
      </TabPanel>
      <TabPanel id="settings-custom" active={tab === "settings-custom"}>
        <form className="panel editor" onSubmit={event => {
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
          <h2><label htmlFor="theme">Add a theme</label></h2>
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
      </TabPanel>
    </Page>
  );
}
