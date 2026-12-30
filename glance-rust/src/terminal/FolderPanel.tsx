import { copyText } from "../components/CopyFeedback";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { useContextMenu } from "../components/ContextMenu";
import { Icon } from "../Icon";
import { folderStorageKey, loadFolders } from "./folders";

export function FolderPanel({ open, full, onOpen, onClose }: {
  open: boolean;
  full: boolean;
  onOpen: (directory: string) => void;
  onClose: () => void;
}) {
  const menu = useContextMenu<string>();
  const path = menu.target;
  const [folders, setFolders] = useState(loadFolders);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const addFolder = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open && !adding) addFolder.current?.focus();
  }, [open, adding]);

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

  return (
    <aside id="cli-folder-panel" className="cli-folder-panel" hidden={!open} aria-label="Quick folders">
      <header>
        <h2>Folders</h2>
        <button type="button" ref={addFolder} aria-label="Add folder" title="Add folder"
          onClick={() => { setAdding(true); setError(""); }} disabled={adding}><Icon name="plus" /></button>
        <button type="button" aria-label="Close folders" title="Close folders" onClick={onClose}><Icon name="close" /></button>
      </header>
      {adding && (
        <form className="cli-folder-form" onSubmit={event => { event.preventDefault(); void add(); }}>
          <input aria-label="Folder path" placeholder="C:\Projects" value={draft} autoFocus autoComplete="off"
            spellCheck={false} readOnly={saving} onChange={event => setDraft(event.target.value)} />
          <button type="submit" className="action" disabled={saving || !draft.trim()}>Save</button>
          <button type="button" aria-label="Cancel adding folder" title="Cancel"
            onClick={() => { setAdding(false); setError(""); }}
            disabled={saving}><Icon name="close" /></button>
        </form>
      )}
      {error && <p className="cli-menu-error danger" role="alert">{error}</p>}
      <ul className="cli-folders" aria-label="Starting folders">
        <li onContextMenu={event => menu.show(event, "")}><button type="button" disabled={full} onClick={() => onOpen("")}>
          <Icon name="folder" /><span>Home</span>
        </button></li>
        {folders.map(path => (
          <li key={path} onContextMenu={event => menu.show(event, path)}>
            <button type="button" disabled={full} title={path} onClick={() => onOpen(path)}>
              <Icon name="folder" /><span>{path}</span>
            </button>
            <button type="button" className="cli-remove-folder" aria-label={`Remove saved folder ${path}`}
              title="Remove saved folder" onClick={() => remove(path)}><Icon name="close" /></button>
          </li>
        ))}
      </ul>
      {open && path !== undefined && menu.render("Folder actions", <>
        <button disabled={full} onClick={() => onOpen(path)}><Icon name="terminal" />Open terminal here</button>
        {path ? <>
          <button onClick={() => copyText(path)}>
            <Icon name="copy" />Copy path</button>
          <hr />
          <button className="danger" onClick={() => remove(path)}><Icon name="close" />Remove saved folder</button>
        </> : <button disabled={adding} onClick={() => { setAdding(true); setError(""); }}><Icon name="plus" />Add folder</button>}
      </>)}
    </aside>
  );
}
