import { usePages } from "../layout/PageSettings";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { Icon } from "../Icon";
import { bytes } from "../system/format";
import { DiskRing } from "./DiskRing";

const groupColors = {
  Windows: "#ff7853",
  Browsers: "#63baff",
  Developer: "#ae96ff",
  System: "#f2b34e",
};
type Group = keyof typeof groupColors;
type CleanItem = {
  id: string;
  group: Group;
  name: string;
  note: string;
  on: boolean;
  admin: boolean;
  bytes: number;
  skipped: number;
  unreadable: boolean;
  running: boolean;
  locations: string[];
};
type Preview = { token: string; items: CleanItem[] };
type Outcome = { id: string; freed: number; skipped: number };
type Result = { freed: number; skipped: number; items: Outcome[] };
type CleanupRun = { selected: CleanItem[]; pending: CleanItem[]; outcomes: Outcome[] };

const selectionKey = "glance.cleanSelection";
const refreshAfter = 2 * 60 * 1000;

function storedSelection(): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(selectionKey) ?? "{}");
    if (saved && typeof saved === "object") {
      return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === "boolean"));
    }
  } catch {
    return {};
  }
  return {};
}

function canClean(item: CleanItem) {
  return !item.running && item.bytes > 0;
}

function CleanSummary({ selected, result, run, busy, onMeasure, onClean }: {
  selected: CleanItem[];
  result: Result | null;
  run: CleanupRun | null;
  busy: "measure" | "clean" | null;
  onMeasure: () => void;
  onClean: () => void;
}) {
  const groups = (Object.keys(groupColors) as Group[]).map(name => ({
    name,
    bytes: (run?.selected ?? selected).reduce((sum, item) => item.group === name
      ? sum + Math.max(0, item.bytes - (run?.outcomes.find(outcome => outcome.id === item.id)?.freed ?? 0))
      : sum, 0),
  }));
  const total = selected.reduce((sum, item) => sum + item.bytes, 0);
  const freed = run?.outcomes.reduce((sum, item) => sum + item.freed, 0) ?? 0;
  const bursts = run?.outcomes.flatMap(outcome => {
    const item = run.pending.find(item => item.id === outcome.id);
    return item && outcome.freed ? [{ id: item.id, color: groupColors[item.group] }] : [];
  }) ?? [];
  if (result?.freed) bursts.push({ id: "finished", color: "var(--success)" });

  return (
    <section className="panel clean-summary" aria-label="Cleanup summary">
      <DiskRing slices={groups.map(group => ({ color: groupColors[group.name], value: group.bytes }))}
        whole={run?.selected.reduce((sum, item) => sum + item.bytes, 0)} value={run ? freed : total}
        format={bytes} caption={run ? "freed" : busy === "measure" ? "measuring…" : "can be freed"}
        busy={busy !== null} inward={busy === "measure"} bursts={bursts} success={!!run} />
      <div className="clean-summary-details">
        {groups.some(group => group.bytes > 0) && <ul aria-label="Selected space by group">
          {groups.filter(group => group.bytes > 0).map(group => <li key={group.name}>
            <span><i style={{ backgroundColor: groupColors[group.name] }} />{group.name}</span>
            <strong>{bytes(group.bytes)}</strong>
          </li>)}
        </ul>}
        {busy && <p className="details" role="status">{busy === "measure" ? "Measuring…" : "Cleaning…"}</p>}
        {result && result.skipped > 0 && <p className="details" role="status">
          {result.skipped.toLocaleString()} {result.skipped === 1 ? "entry was" : "entries were"} left in place.
        </p>}
      </div>
      <div className="clean-actions">
        <button type="button" className="action" disabled={busy !== null}
          aria-label="Measure again" title="Measure again" onClick={onMeasure}><Icon name="refresh" /></button>
        <button type="button" className="clean-primary" disabled={busy !== null || !total} onClick={onClean}>
          <Icon name="clean" />Clean
        </button>
      </div>
    </section>
  );
}

function CleanConfirmation({ items, onClose, onConfirm }: {
  items: CleanItem[];
  onClose: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="clean-dialog" aria-labelledby="clean-confirm-title" onClose={onClose}>
      <h2 id="clean-confirm-title">Confirm cleanup</h2>
      <p>The measured files in these categories will be permanently deleted.</p>
      <ul>{items.map(item => <li key={item.id}><span>{item.name}</span><strong>{bytes(item.bytes)}</strong></li>)}</ul>
      <form method="dialog" className="clean-actions">
        <button type="submit" className="action" autoFocus>Cancel</button>
        <button type="button" className="clean-primary" onClick={onConfirm}>Clean</button>
      </form>
    </dialog>
  );
}

function CleanRow({ item, selected, disabled, result, onToggle, onReveal, onClean }: {
  item: CleanItem;
  selected: boolean;
  disabled: boolean;
  result?: Result["items"][number];
  onToggle: () => void;
  onReveal: (index: number) => void;
  onClean: () => void;
}) {
  const [showLocations, setShowLocations] = useState(false);
  const note = item.running ? "Close the browser to clean this item."
    : result?.freed ? `Freed ${bytes(result.freed)}` : item.note;
  const size = item.unreadable ? item.bytes ? `${bytes(item.bytes)}+` : "Access restricted" : bytes(item.bytes);

  return (
    <li className="clean-item">
      <div className="clean-row">
        <label>
          <input type="checkbox" checked={selected} disabled={disabled} onChange={onToggle} />
          <span><strong>{item.name}</strong><small className="details">{note}</small></span>
        </label>
        <span className="clean-size" title={item.unreadable ? "Some files could not be measured" : undefined}>{size}</span>
        <button type="button" title="Show in Explorer" aria-label={`Show ${item.name} in Explorer`}
          disabled={disabled || item.locations.length === 0} className="clean-row-action"
          aria-expanded={item.locations.length > 1 ? showLocations : undefined}
          onClick={() => item.locations.length === 1 ? onReveal(0) : setShowLocations(value => !value)}>
          <Icon name="folder" />
        </button>
        <button type="button" title="Clean only this" aria-label={`Clean only ${item.name}`}
          disabled={disabled || !canClean(item)} className="clean-row-action" onClick={onClean}>
          <Icon name="trash" />
        </button>
      </div>
      {showLocations && item.locations.length > 1 && <ul className="clean-locations">
        {item.locations.map((location, index) => <li key={location}>
          <button type="button" disabled={disabled} onClick={() => onReveal(index)} title={location}>
            <Icon name="folder" /><span>{location}</span>
          </button>
        </li>)}
      </ul>}
    </li>
  );
}

export function CleanTab() {
  const { setCleanBusy } = usePages();
  const [selection, setSelection] = useState(storedSelection);
  const [preview, setPreview] = useState<Preview>();
  const [result, setResult] = useState<Result | null>(null);
  const [run, setRun] = useState<CleanupRun | null>(null);
  const [pending, setPending] = useState<CleanItem[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"measure" | "clean" | null>(null);
  const operation = useRef(false);
  const measuredAt = useRef(0);
  const desktop = isTauri();
  const items = preview?.items ?? [];
  const isSelected = (item: CleanItem) => selection[item.id] ?? item.on;
  const selected = items.filter(item => canClean(item) && isSelected(item));

  async function measure() {
    if (operation.current) return;
    operation.current = true;
    setCleanBusy(true);
    setBusy("measure");
    setResult(null);
    setRun(null);
    setError("");
    try {
      setPreview(await invoke<Preview>("clean_preview"));
      measuredAt.current = Date.now();
    } catch (reason) {
      setPreview(undefined);
      setError(String(reason));
    } finally {
      operation.current = false;
      setCleanBusy(false);
      setBusy(null);
    }
  }

  const measureWhenStale = useEffectEvent(() => {
    if (desktop && Date.now() - measuredAt.current > refreshAfter) void measure();
  });
  useEffect(() => { measureWhenStale(); }, []);

  function toggle(item: CleanItem) {
    const next = { ...selection, [item.id]: !isSelected(item) };
    setSelection(next);
    setResult(null);
    setRun(null);
    try {
      localStorage.setItem(selectionKey, JSON.stringify(next));
    } catch {
      // The current selection still applies.
    }
  }

  async function reveal(item: CleanItem, index: number) {
    if (!preview) return;
    setError("");
    try {
      await invoke("clean_reveal", { token: preview.token, id: item.id, index });
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function clean() {
    if (!preview || !pending.length || operation.current) return;
    operation.current = true;
    setCleanBusy(true);
    const ids = pending.map(item => item.id);
    setPending([]);
    setBusy("clean");
    setError("");
    setResult(null);
    setRun({ selected: [...selected.filter(item => !ids.includes(item.id)), ...pending], pending, outcomes: [] });
    const onProgress = new Channel<Outcome>(outcome => {
      setRun(current => current && { ...current, outcomes: [...current.outcomes, outcome] });
    });
    try {
      const completed = await invoke<Result>("clean_selected", { token: preview.token, ids, confirmed: true, onProgress });
      setRun(current => current && { ...current, outcomes: completed.items });
      setResult(completed);
    } catch (reason) {
      setError(String(reason));
      setRun(null);
    } finally {
      onProgress.onmessage = () => {};
    }
    try {
      setPreview(await invoke<Preview>("clean_preview"));
      measuredAt.current = Date.now();
    } catch (reason) {
      setPreview(undefined);
      setError(previous => previous || String(reason));
    } finally {
      operation.current = false;
      setCleanBusy(false);
      setBusy(null);
    }
  }

  if (!desktop) return <p className="details">Open the desktop app to measure and clean files.</p>;
  return (
    <div className="clean-content">
      <CleanSummary selected={selected} result={result} run={run} busy={busy}
        onMeasure={() => void measure()} onClean={() => setPending(selected)} />
      {error && <p className="danger" role="alert">{error}</p>}
      {items.some(item => item.running) && <p className="details">Open browsers are left out of the selected total.</p>}
      {(Object.keys(groupColors) as Group[]).map(group => {
        const rows = items.filter(item => item.group === group);
        if (!rows.length) return null;
        return (
          <section className="clean-group" key={group} aria-labelledby={`clean-group-${group}`}>
            <h2 id={`clean-group-${group}`}><i style={{ backgroundColor: groupColors[group] }} />{group}</h2>
            {group === "System" && <p className="details">Some locations may require administrator access.</p>}
            <ul>{rows.map(item => <CleanRow key={item.id} item={item} selected={isSelected(item)} disabled={busy !== null}
              result={run?.outcomes.find(entry => entry.id === item.id)} onToggle={() => toggle(item)}
              onReveal={index => void reveal(item, index)} onClean={() => setPending([item])} />)}</ul>
          </section>
        );
      })}
      {preview && !items.length && <p className="details">No cleanup locations found.</p>}
      {pending.length > 0 && <CleanConfirmation items={pending}
        onClose={() => setPending([])} onConfirm={() => void clean()} />}
    </div>
  );
}
