import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "../components/Dialog";
import { Loader } from "../components/Loader";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import type { OpenTerminal } from "../terminal/useExplorer";
import { describe, ScheduleFields, type Schedule } from "./ScheduleFields";
import { ScriptEditor } from "./ScriptEditor";
import { languages, type Language } from "./languages";
import "./scripts.css";

interface Script {
  id: string;
  name: string;
  code: string;
  language: Language;
  database: string | null;
  schedule: Schedule;
}

interface Library {
  entries: { script: Script; runs: number; last: number | null }[];
  reports: Record<string, { started: number; result: string | null; warning: boolean }>;
}

function blank(): Script {
  return { id: crypto.randomUUID(), name: "", code: "", language: "ps1", database: null, schedule: { kind: "manual" } };
}

export default function ScriptsPage({ openTerminal }: { openTerminal?: OpenTerminal }) {
  const [library, setLibrary] = useState<Library>();
  const [draft, setDraft] = useState<Script>();
  const [pending, setPending] = useState<Script | "delete">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    const data = await invoke<Library>("scripts_list");
    if (request !== version.current) return;
    setLibrary(data);
    setDraft(current => current ?? data.entries[0]?.script ?? blank());
  }, []);

  useEffect(() => {
    const reload = () => void refresh().catch(e => setError(String(e)));
    const listener = listen("scripts-changed", reload);
    void listener.then(reload).catch(e => setError(String(e)));
    return () => { void listener.then(stop => stop()).catch(console.error); };
  }, [refresh]);

  if (!library || !draft) return <Page title="Scripts">
    {error ? <p className="danger" role="alert">{error}</p> : <Loader label="Loading scripts…" />}
  </Page>;

  const { entries, reports } = library;
  const entry = entries.find(item => item.script.id === draft.id);
  const saved = entry?.script;
  const report = reports[draft.id];
  const running = report?.result === null;
  const dirty = saved ? draft.language !== saved.language || draft.database !== saved.database || draft.name !== saved.name || draft.code !== saved.code
    || Object.entries(draft.schedule).some(([key, value]) => Reflect.get(saved.schedule, key) !== value)
    : !!(draft.name || draft.code || draft.database || draft.schedule.kind !== "manual");
  const ready = !!saved && !dirty && !busy;
  const canSave = dirty && !busy && !running && !!draft.name.trim() && !!draft.code.trim();

  async function pickDatabase() {
    setError("");
    try {
      const database = await invoke<string | null>("scripts_database");
      if (database) setDraft(current => current && current.id === draft?.id && current.language === "sql" ? { ...current, database } : current);
    } catch (e) {
      setError(String(e));
    }
  }

  function select(script: Script) {
    setError("");
    if (dirty) setPending(script);
    else setDraft(script);
  }

  async function perform(action: "save" | "delete" | "run", script: Script) {
    setBusy(action === "save" ? "Saving…" : action === "run" ? "Starting…" : "Deleting…");
    setError("");
    try {
      await invoke("scripts_" + action, action === "save" ? { script } : { id: script.id });
      if (action === "delete") setDraft(undefined);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }

  return <Page title="Scripts">
    <div className="scripts">
      <aside aria-label="Script library">
        <button type="button" className="script-new" disabled={!!busy} onClick={() => select(blank())}>
          <Icon name="plus" /> New script
        </button>
        {entries.map(({ script, runs }) => <button key={script.id} disabled={!!busy}
          aria-current={script.id === draft.id} onClick={() => { if (script.id !== draft.id) select(script); }}>
          <span>{script.name}.{script.language}</span>
          <small>{reports[script.id]?.result === null ? <Loader label="Running…" /> : reports[script.id]?.warning ? <span className="danger">Couldn’t start</span> : describe(script.schedule, runs)}</small>
        </button>)}
      </aside>
      <form className="script-work" onSubmit={event => {
        event.preventDefault();
        if (canSave) void perform("save", draft);
      }} onKeyDown={event => {
        if (event.ctrlKey && event.key.toLowerCase() === "s") {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}>
        <div className="script-row">
          <label className="script-name">
            <input aria-label="Script name" placeholder="Untitled" required maxLength={80} value={draft.name}
              onChange={event => {
                const name = event.target.value;
                const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
                if (name.includes(".") && Object.keys(languages).includes(ext)) {
                  setDraft({ ...draft, name: name.slice(0, -ext.length - 1), language: ext as Language,
                    database: ext === "sql" ? draft.database : null });
                } else setDraft({ ...draft, name });
              }} />
          </label>
          <select aria-label="Script language" value={draft.language}
            onChange={event => setDraft({ ...draft, language: event.target.value as Language, database: null })}>
            {Object.entries(languages).map(([ext, { label }]) =>
              <option key={ext} value={ext}>.{ext} · {label}</option>)}
          </select>
          {saved && <button type="button" disabled={!!busy || running} aria-label="Delete script" title="Delete script"
            onClick={() => setPending("delete")}><Icon name="trash" /></button>}
          <button type="submit" className={dirty ? "primary" : ""} title="Save (Ctrl+S)" disabled={!canSave}>
            {dirty && draft.schedule.kind !== "manual" ? "Save & schedule" : saved && !dirty ? "Saved" : "Save"}
          </button>
          <button type="button" disabled={!ready || !openTerminal} title={openTerminal ? "Run in a new CLI tab" : "Enable CLI in Settings"}
            onClick={() => openTerminal?.({ directory: "", scriptId: draft.id, name: draft.name })}>
            <Icon name="terminal" /> Run in CLI
          </button>
          <button type="button" className={ready ? "primary" : ""} disabled={!ready || running}
            onClick={() => void perform("run", draft)}><Icon name="play" /> Run in background</button>
        </div>
        {error && <p className="danger" role="alert">{error}</p>}
        {draft.language === "sql" && <div className="script-row script-db">
          <button type="button" onClick={pickDatabase}>Choose database</button>
          <span title={draft.database ?? undefined}>{draft.database ?? "In memory · discarded after each run"}</span>
          {draft.database && <button type="button" onClick={() => setDraft({ ...draft, database: null })}>Use memory</button>}
        </div>}
        <ScriptEditor key={draft.id} language={draft.language} code={draft.code} onChange={code => setDraft({ ...draft, code })} />
        {report && !running && <div className="script-result">
          <small>Background run · {new Date(report.started * 1000).toLocaleString()}</small>
          <pre className={report.warning ? "danger" : undefined} role={report.warning ? "alert" : undefined}>{report.result}</pre>
        </div>}
        <div className="script-meta" role="status">
          <span>{languages[draft.language].label} · {draft.code.split("\n").length} {draft.code.includes("\n") ? "lines" : "line"}</span>
          {busy || running ? <Loader label={busy || "Running…"} /> : dirty ? <span>Unsaved changes · Ctrl+S</span>
            : entry?.last ? <span>Last scheduled run · {new Date(entry.last * 1000).toLocaleString()}</span> : null}
        </div>
        <ScheduleFields value={draft.schedule} change={schedule => setDraft({ ...draft, schedule })} />
      </form>
      {pending && <Dialog label="Scripts" title={pending === "delete" ? "Delete " + saved?.name + "." + saved?.language + "?" : "Discard unsaved changes?"}
        action={pending === "delete" ? "Delete" : "Discard"} onClose={() => setPending(undefined)}
        onConfirm={() => {
          setPending(undefined);
          if (pending === "delete") void perform("delete", draft);
          else setDraft(pending);
        }}>
        {pending === "delete" ? "This removes the script and its schedule." : "Your edits will be lost."}
      </Dialog>}
    </div>
  </Page>;
}
