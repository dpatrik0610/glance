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
import { RoutineEditor, type Step } from "./RoutineEditor";
import "./scripts.css";

interface Script {
  id: string;
  name: string;
  code: string;
  language: Language;
  database: string | null;
  directories: string[];
  steps: Step[] | null;
  schedule: Schedule;
}

interface Library {
  spotifyAvailable: boolean;
  entries: { script: Script; runs: number; last: number | null }[];
  reports: Record<string, { started: number; result: string | null; warning: boolean }>;
}

function blank(routine = false): Script {
  return { id: crypto.randomUUID(), name: "", code: "", language: "ps1", database: null, directories: [], steps: routine ? [] : null, schedule: { kind: "manual" } };
}

export default function ScriptsPage({ openTerminal }: { openTerminal?: OpenTerminal }) {
  const [library, setLibrary] = useState<Library>();
  const [draft, setDraft] = useState<Script>();
  const [pending, setPending] = useState<Script | "delete">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [query, setQuery] = useState("");
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    const data = await invoke<Library>("scripts_list");
    if (request !== version.current) return;
    setLibrary(data);
    setDraft(current => current ?? data.entries[0]?.script ?? blank(true));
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
  const routine = draft.steps !== null;
  const dirty = saved ? draft.language !== saved.language || draft.database !== saved.database || draft.name !== saved.name
    || draft.code !== saved.code || draft.steps?.length !== saved.steps?.length
    || draft.steps?.some(({ kind, target, command, scriptId }, i) => {
      const other = saved.steps?.[i];
      return kind !== other?.kind || target !== other.target || command !== other.command || scriptId !== other.scriptId;
    })
    || JSON.stringify(draft.directories) !== JSON.stringify(saved.directories)
    || Object.entries(draft.schedule).some(([key, value]) => Reflect.get(saved.schedule, key) !== value)
    : !!(draft.name || draft.code || draft.database || draft.steps?.length || draft.directories.length || draft.schedule.kind !== "manual");
  const ready = !!saved && !dirty && !busy && !running;
  const valid = draft.steps ? draft.steps.length > 0 && draft.steps.every(step =>
    step.target.trim() && (step.command === undefined || step.command.trim()) && step.scriptId !== "") : !!draft.code.trim();
  const canSave = dirty && !busy && !running && !!draft.name.trim() && valid;
  const filtered = entries.filter(({ script }) => script.name.toLowerCase().includes(query.trim().toLowerCase()));

  async function pick(folder: boolean, multiple: boolean) {
    setError("");
    try {
      return await invoke<string[]>("scripts_pick", { folder, multiple });
    } catch (e) {
      setError(String(e));
      return [];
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
        <div className="script-create">
          <button type="button" disabled={!!busy} onClick={() => select(blank(true))}><Icon name="plus" /> New routine</button>
          <button type="button" disabled={!!busy} onClick={() => select(blank())}><Icon name="plus" /> New script</button>
        </div>
        <select className="script-compact" aria-label="Saved scripts and routines" value={saved?.id ?? ""} disabled={!!busy}
          onChange={event => {
            const item = entries.find(({ script }) => script.id === event.target.value);
            if (item) select(item.script);
          }}>
          {!saved && <option value="" disabled>{routine ? "New routine" : "New script"}</option>}
          {entries.map(({ script, runs }) => <option key={script.id} value={script.id}>
            {script.name}{script.steps ? "" : "." + script.language} · {describe(script.schedule, runs)}
          </option>)}
        </select>
        <label className="script-search"><Icon name="search" /><input type="search" placeholder="Search library" aria-label="Search library"
          value={query} onChange={event => setQuery(event.target.value)} /></label>
        {!filtered.length && <small>{entries.length ? "No matches" : "Saved items appear here."}</small>}
        {[true, false].map(group => {
          const items = filtered.filter(({ script }) => (script.steps !== null) === group);
          return items.length > 0 && <section key={String(group)}>
            <h2>{group ? "Routines" : "Scripts"} <small>{items.length}</small></h2>
            {items.map(({ script, runs }) => <button key={script.id} disabled={!!busy}
              aria-current={script.id === draft.id} onClick={() => { if (script.id !== draft.id) select(script); }}>
              <Icon name={group ? "repeat" : "terminal"} />
              <span>{script.name}{!group && "." + script.language}
                <small>{reports[script.id]?.result === null ? "Running…" : reports[script.id]?.warning
                  ? <span className="danger">Run had errors</span> : describe(script.schedule, runs)}</small>
              </span>
            </button>)}
          </section>;
        })}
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
            <Icon name={routine ? "repeat" : "terminal"} />
            <input aria-label={routine ? "Routine name" : "Script name"} placeholder={routine ? "Name your routine" : "Untitled script"} required maxLength={80} value={draft.name}
              onChange={event => {
                const name = event.target.value;
                const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
                if (!routine && name.includes(".") && Object.keys(languages).includes(ext)) {
                  setDraft({ ...draft, name: name.slice(0, -ext.length - 1), language: ext as Language,
                    database: ext === "sql" ? draft.database : null });
                } else setDraft({ ...draft, name });
              }} />
          </label>
          {saved && <button type="button" disabled={!!busy || running} aria-label={routine ? "Delete routine" : "Delete script"} title="Delete"
            onClick={() => setPending("delete")}><Icon name="trash" /></button>}
          <button type="submit" className={dirty ? "primary" : ""} title="Save (Ctrl+S)" disabled={!canSave}>
            {dirty && draft.schedule.kind !== "manual" ? "Save & schedule" : saved && !dirty ? "Saved" : "Save"}
          </button>
          {!routine && <button type="button" disabled={!ready || !openTerminal} title={openTerminal ? "Run in a new CLI tab" : "Enable CLI in Settings"}
            onClick={() => {
              for (const directory of draft.directories.length ? draft.directories : [""]) {
                openTerminal?.({ directory, scriptId: draft.id, name: draft.name });
              }
            }}>
            <Icon name="terminal" /> Run in CLI
          </button>}
          <button type="button" className={ready ? "primary" : ""} disabled={!ready}
            onClick={() => void perform("run", draft)}><Icon name="play" /> {routine ? "Run routine" : "Run in background"}</button>
        </div>
        {error && <p className="danger" role="alert">{error}</p>}
        <ScheduleFields value={draft.schedule} change={schedule => setDraft({ ...draft, schedule })} />
        {draft.steps ? <RoutineEditor steps={draft.steps} spotifyAvailable={library.spotifyAvailable} scripts={entries.map(e => e.script).filter(s => !s.steps)}
          change={steps => setDraft({ ...draft, steps })} pick={pick} cli={!!openTerminal} /> : <>
          <div className="script-row script-folders">
            <select aria-label="Script language" value={draft.language}
              onChange={event => setDraft({ ...draft, language: event.target.value as Language, database: null })}>
              {Object.entries(languages).map(([ext, { label }]) =>
                <option key={ext} value={ext}>.{ext} · {label}</option>)}
            </select>
            <button type="button" onClick={async () => {
              const paths = await pick(true, true);
              if (paths.length) setDraft({ ...draft, directories: [...new Set([...draft.directories, ...paths])] });
            }}><Icon name="folder" /> Add folders</button>
            <small>{draft.directories.length ? "Runs once per folder" : "Runs in your home folder"}</small>
            {draft.directories.map(path => <button type="button" key={path} title={"Remove " + path} aria-label={"Remove " + path}
              onClick={() => setDraft({ ...draft, directories: draft.directories.filter(dir => dir !== path) })}>
              <span>{path}</span><Icon name="close" /></button>)}
          </div>
          {draft.language === "sql" && <div className="script-row script-db">
            <button type="button" onClick={async () => {
              const [database] = await pick(false, false);
              if (database) setDraft({ ...draft, database });
            }}>Choose database</button>
            <span title={draft.database ?? undefined}>{draft.database ?? "In memory · discarded after each run"}</span>
            {draft.database && <button type="button" onClick={() => setDraft({ ...draft, database: null })}>Use memory</button>}
          </div>}
          <ScriptEditor key={draft.id} language={draft.language} code={draft.code} onChange={code => setDraft({ ...draft, code })} />
        </>}
        {report && !running && <div className="script-result">
          <small>Background run · {new Date(report.started * 1000).toLocaleString()}</small>
          <pre className={report.warning ? "danger" : undefined} role={report.warning ? "alert" : undefined}>{report.result}</pre>
        </div>}
        <div className="script-meta" role="status">
          {draft.steps ? <span>{draft.steps.length} {draft.steps.length === 1 ? "step" : "steps"}</span> : <span>{languages[draft.language].label} · {draft.code.split("\n").length} {draft.code.includes("\n") ? "lines" : "line"}</span>}
          {busy || running ? <Loader label={busy || "Running…"} /> : dirty ? <span>Unsaved changes · Ctrl+S</span>
            : entry?.last ? <span>Last scheduled run · {new Date(entry.last * 1000).toLocaleString()}</span> : null}
        </div>
      </form>
      {pending && <Dialog label="Scripts" title={pending === "delete" ? "Delete " + saved?.name + (routine ? "" : "." + saved?.language) + "?" : "Discard unsaved changes?"}
        action={pending === "delete" ? "Delete" : "Discard"} onClose={() => setPending(undefined)}
        onConfirm={() => {
          setPending(undefined);
          if (pending === "delete") void perform("delete", draft);
          else setDraft(pending);
        }}>
        {pending === "delete" ? "The saved item and its schedule will be removed." : "Your edits will be lost."}
      </Dialog>}
    </div>
  </Page>;
}
