import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { folderStorageKey, loadFolders } from "./folders";
import type { ScrollEdge, ShellProfile } from "./TerminalPane";

export function TerminalMenu({ visible, profile, onProfile, onOpen, full, onScrollTo }: {
  visible: boolean;
  profile: ShellProfile;
  onProfile: (profile: ShellProfile) => void;
  onOpen: (directory: string) => void;
  full: boolean;
  onScrollTo?: (edge: ScrollEdge) => void;
}) {
  const [folders, setFolders] = useState(loadFolders);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const addFolder = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!visible) menu.current?.hidePopover();
  }, [visible]);

  useEffect(() => {
    if (!adding && menu.current?.matches(":popover-open")) addFolder.current?.focus();
  }, [adding]);

  function save(paths: string[]) {
    localStorage.setItem(folderStorageKey, JSON.stringify(paths));
    setFolders(paths);
    setError("");
  }

  async function add() {
    const path = draft.trim();
    if (!path || saving) return;
    setSaving(true);
    setError("");
    try {
      await invoke("terminal_validate_directory", { directory: path });
      const current = loadFolders();
      if (current.includes(path)) {
        setError("This folder is already saved.");
        return;
      }
      save([...current, path]);
      setDraft("");
      setAdding(false);
    } catch (reason) {
      setError(typeof reason === "string" ? reason : "Could not save your terminal folders.");
    } finally {
      setSaving(false);
    }
  }

  function remove(path: string) {
    try {
      save(loadFolders().filter(folder => folder !== path));
      addFolder.current?.focus();
    } catch {
      setError("Could not update your terminal folders.");
    }
  }

  function open(path: string) {
    onOpen(path);
    menu.current?.hidePopover();
  }

  function scrollTo(edge: ScrollEdge) {
    menu.current?.hidePopover();
    onScrollTo?.(edge);
  }

  return (
    <>
      <button type="button" className="cli-menu-toggle" popoverTarget="cli-options"
        aria-label="Terminal menu" title="Terminal menu"><Icon name="menu" /></button>
      <div id="cli-options" ref={menu} className="cli-menu" popover="auto" aria-label="Terminal options">
        <label className="cli-menu-shell">
          Shell
          <select value={profile} onChange={event => onProfile(event.target.value as ShellProfile)}>
            <option value="powerShell">PowerShell</option>
            <option value="commandPrompt">Command Prompt</option>
          </select>
        </label>
        <ul className="cli-folders" aria-label="Starting folders">
          <li><button type="button" disabled={full} onClick={() => open("")}>
            <Icon name="folder" /><span>Home</span>
          </button></li>
          {folders.map(path => (
            <li key={path}>
              <button type="button" disabled={full} title={path} onClick={() => open(path)}>
                <Icon name="folder" /><span>{path}</span>
              </button>
              <button type="button" className="cli-remove-folder" aria-label={`Remove saved folder ${path}`}
                title="Remove saved folder" onClick={() => remove(path)}><Icon name="close" /></button>
            </li>
          ))}
        </ul>
        {adding ? (
          <form className="cli-folder-form" onSubmit={event => { event.preventDefault(); void add(); }}>
            <input aria-label="Folder path" placeholder="C:\Projects" value={draft} autoFocus autoComplete="off"
              spellCheck={false} readOnly={saving} onChange={event => setDraft(event.target.value)} />
            <button type="submit" className="action" disabled={saving || !draft.trim()}>Save</button>
            <button type="button" aria-label="Cancel adding folder" title="Cancel"
              onClick={() => { setAdding(false); setError(""); }}
              disabled={saving}><Icon name="close" /></button>
          </form>
        ) : (
          <button type="button" ref={addFolder} className="cli-add-folder"
            onClick={() => { setAdding(true); setError(""); }}><Icon name="plus" /> Add folder</button>
        )}
        {error && <p className="cli-menu-error danger" role="alert">{error}</p>}
        {onScrollTo && (
          <div className="cli-output-actions">
            <button type="button" className="cli-previous" aria-keyshortcuts="Control+Shift+Home"
              onClick={() => scrollTo("oldest")}><Icon name="chevron" /> Oldest output</button>
            <button type="button" className="cli-next" aria-keyshortcuts="Control+Shift+End"
              onClick={() => scrollTo("latest")}><Icon name="chevron" /> Latest output</button>
          </div>
        )}
      </div>
    </>
  );
}
