import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Icon } from "../Icon";
import { bytes } from "../system/format";
import { DiskRing } from "./DiskRing";
import { treemap } from "./treemap";
import "./scan.css";

type Progress = { files: number; bytes: number; source?: "Glance" | "WinDirStat" };
type Entry = { id: number | null; name: string; bytes: number; kind: "folder" | "file" | "small" };
type Folder = Progress & {
  id: number;
  path: string;
  parentId: number | null;
  skipped: number;
  kinds: { kind: string; bytes: number }[];
  offset: number;
  total: number;
  entries: Entry[];
  previews?: { index: number; sizes: number[] }[];
};

const colors: Record<string, string> = {
  Video: "#ff5c8a", Images: "#3da9ff", Audio: "#2cc7c7",
  "Archives and disk images": "#f2b33d", "Apps and libraries": "#ff6a3d",
  Documents: "#4cc38a", "Databases and logs": "#9b7bff", "Small files": "#9ca0ab", Other: "#8a8f98",
};
const hues = ["#ff6a3d", "#3da9ff", "#4cc38a", "#f2b33d", "#9b7bff", "#2cc7c7", "#ff5c8a", "#8a8f98"];
const pageSize = 200;
const seconds = (value: number) => value.toFixed(0) + " s";
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function Breakdown({ folder }: { folder: Folder }) {
  return (
    <div className="scan-breakdown">
      <div className="scan-bar" aria-hidden="true">
        {folder.kinds.map(part => <span key={part.kind} style={{ flex: part.bytes, background: colors[part.kind] }}
          title={`${part.kind} · ${(100 * part.bytes / folder.bytes).toFixed(1)}%`} />)}
      </div>
      {folder.kinds.map(part => (
        <span key={part.kind}>
          <i style={{ background: colors[part.kind] }} />{part.kind} <strong>{bytes(part.bytes)}</strong>
        </span>
      ))}
    </div>
  );
}

function RecycleConfirmation({ folder, index, onClose, onRecycle }: {
  folder: Folder;
  index: number;
  onClose: () => void;
  onRecycle: (confirmedPath: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const entry = folder.entries[index];
  const fullPath = folder.path.replace(/\\$/, "") + "\\" + entry.name;
  useEffect(() => { ref.current?.showModal(); }, []);

  return (
    <dialog ref={ref} className="scan-dialog" aria-labelledby="scan-action" onCancel={onClose}>
      <h2 id="scan-action">Move this {entry.kind} to the Recycle Bin?</h2>
      <p dir="ltr">{fullPath}</p>
      <p className="details">{bytes(entry.bytes)}</p>
      <div>
        <button className="action" autoFocus onClick={onClose}>Cancel</button>
        <button className="danger" onClick={() => onRecycle(fullPath)}>Move to Recycle Bin</button>
      </div>
    </dialog>
  );
}

function Results({ folder, busy, onFolder, onReveal, onRecycle }: {
  folder: Folder;
  busy: boolean;
  onFolder: (id: number, offset?: number) => void;
  onReveal: (index: number) => void;
  onRecycle: (index: number, confirmedPath: string, vanish: () => Promise<void>) => void;
}) {
  const [selected, setSelected] = useState<number>();
  const [menuIndex, setMenuIndex] = useState<number>();
  const entryMenu = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<number>();
  const [aspect, setAspect] = useState(1);
  const map = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const { entries, offset, total, parentId, path } = folder;
  const end = offset + entries.length;
  const tiles = useMemo(() => treemap(entries, aspect), [entries, aspect]);
  const nestedTiles = useMemo(() => new Map(folder.previews?.flatMap(preview => {
    const tile = tiles.find(tile => tile.index === preview.index);
    if (!tile) return [];
    return [[preview.index, treemap(preview.sizes.map(bytes => ({ bytes })),
      Math.max(.02, aspect * tile.width / tile.height))] as const];
  })), [folder.previews, tiles, aspect]);
  const tilesByFolder = useMemo(() => new Map(tiles.flatMap(tile => {
    const id = entries[tile.index].id;
    return id === null ? [] : [[id, tile] as const];
  })), [entries, tiles]);
  const previous = useRef<{ id: number; parentId: number | null; tiles: typeof tilesByFolder }>(undefined);
  useLayoutEffect(() => {
    const menu = entryMenu.current;
    return () => menu?.hidePopover();
  }, [folder.id, offset]);

  useLayoutEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setAspect(width / height);
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [tiles.length > 0]);

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { id: folder.id, parentId, tiles: tilesByFolder };
    const node = map.current;
    if (!node || !old || reducedMotion()) return;
    const into = parentId === old.id ? old.tiles.get(folder.id) : undefined;
    const out = old.parentId === folder.id ? tilesByFolder.get(old.id) : undefined;
    if (!into && !out) return;
    const tile = into ?? out!;
    if (tile.width < 2 || tile.height < 2) return;
    node.dataset.zoom = "true";
    const transform = into
      ? `translate(${tile.left}%, ${tile.top}%) scale(${tile.width / 100}, ${tile.height / 100})`
      : `translate(${-tile.left * 100 / tile.width}%, ${-tile.top * 100 / tile.height}%) scale(${100 / tile.width}, ${100 / tile.height})`;
    const animation = node.animate([{ transform, opacity: .4 }, { transform: "none", opacity: 1 }],
      { duration: 420, easing: "cubic-bezier(.16, 1, .3, 1)" });
    return () => animation.cancel();
  }, [folder.id, parentId, tilesByFolder]);

  async function vanish(index: number) {
    const tile = map.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    if (!tile || reducedMotion()) return;
    tile.dataset.vanishing = "true";
    await tile.animate([{ background: "#ff5a5a", scale: 1 }, { background: "#ff5a5a", scale: .1, opacity: 0 }],
      { duration: 400, fill: "forwards", easing: "ease-in" }).finished.catch(() => {});
  }

  function open(index: number) {
    const entry = entries[index];
    if (entry.kind === "folder" && entry.id !== null) {
      setHovered(undefined);
      onFolder(entry.id);
    }
    else if (entry.kind === "file") onReveal(offset + index);
  }

  function showActions(trigger: HTMLElement, index: number, point?: { clientX: number; clientY: number }) {
    const menu = entryMenu.current;
    if (!menu || busy || entries[index].kind === "small") return;
    if (!point && menuIndex === index && menu.matches(":popover-open")) {
      menu.hidePopover();
      return;
    }
    menu.hidePopover();
    trigger.focus({ preventScroll: true });
    menu.showPopover({ source: trigger });
    const anchor = trigger.getBoundingClientRect();
    const atPointer = point && (point.clientX !== 0 || point.clientY !== 0);
    const x = atPointer ? point.clientX : anchor.right - menu.offsetWidth;
    const y = atPointer ? point.clientY : anchor.bottom + 4;
    const above = anchor.top - menu.offsetHeight - 4;
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(!atPointer && y + menu.offsetHeight > innerHeight ? above : y,
      innerHeight - menu.offsetHeight - 4))}px`;
    setMenuIndex(index);
    menu.querySelector("button")?.focus({ preventScroll: true });
  }

  return (
    <>
      <div className="scan-results">
        <section className="panel scan-list-panel">
          <div className="scan-toolbar">
            <button className="scan-up" disabled={busy || parentId === null} aria-label="Up one folder"
              onClick={() => {
                if (parentId === null) return;
                setHovered(undefined);
                onFolder(parentId);
              }}><Icon name="chevron" /></button>
            <strong className="scan-path" title={path}>{path}</strong>
          </div>
          {!total && <p className="details">No readable items in this folder.</p>}
          <div className="scan-list" key={folder.id + "-" + offset}>
            {entries.map((entry, index) => (
              <div className="scan-row" key={index} onContextMenu={event => {
                if (busy || entry.kind === "small") return;
                event.preventDefault();
                const trigger = event.currentTarget.querySelector<HTMLButtonElement>(".scan-item-actions");
                if (trigger) showActions(trigger, index, event);
              }}>
                <button className="scan-entry" disabled={busy || entry.kind === "small"} onClick={() => open(index)}
                  title={entry.kind === "file" ? entry.name + " · Show in Explorer" : entry.name}>
                  {entry.kind === "folder" && <Icon name="folder" />}
                  <span className="scan-path">{entry.name}</span>
                  <strong>{bytes(entry.bytes)}</strong>
                  <i style={{ width: 100 * entry.bytes / Math.max(1, entries[0].bytes) + "%" }} />
                </button>
                {entry.kind !== "small" && (
                  <button type="button" className="scan-item-actions" disabled={busy} aria-label={`Actions for ${entry.name}`}
                    aria-controls="scan-entry-actions" aria-expanded={menuIndex === index}
                    title="File actions" onClick={event => showActions(event.currentTarget, index)}>•••</button>
                )}
              </div>
            ))}
          </div>
        </section>
        {tiles.length > 0 && (
          <section className="panel scan-map-panel">
            <div ref={frame} className="scan-map-frame" onPointerLeave={() => setHovered(undefined)}>
              <div ref={map} key={folder.id + "-" + offset} className="scan-map" role="group" aria-label="Size of listed items">
              {tiles.map(({ index, left, top, width, height }) => {
                const entry = entries[index];
                const preview = nestedTiles.get(index);
                return (
                  <button key={index + "-" + entry.name} data-index={index} data-dim={hovered !== undefined && hovered !== index}
                    disabled={busy || entry.kind === "small"} tabIndex={-1}
                    title={`${entry.name} · ${bytes(entry.bytes)}`}
                    onClick={() => open(index)}
                    onPointerEnter={() => setHovered(index)}
                    onContextMenu={event => {
                      event.preventDefault();
                      showActions(event.currentTarget, index, event);
                    }}
                    style={{ left: left + "%", top: top + "%", width: width + "%", height: height + "%",
                      "--tile-color": hues[index % hues.length], "--tile-delay": Math.min(index * 28, 450) + "ms" } as CSSProperties}>
                    {preview && <span className="scan-subtiles" aria-hidden="true">
                      {preview.map(({ index, left, top, width, height }) => <i key={index}
                          style={{ left: left + "%", top: top + "%", width: width + "%", height: height + "%",
                            opacity: [1, .79, .64, .5][index % 4] }} />)}
                    </span>}
                    <span className="scan-tile-name">{entry.name}</span>
                  </button>
                );
              })}
              </div>
            </div>
            <p className="details scan-hover">{hovered === undefined || !entries[hovered] ? "\u00a0"
              : `${entries[hovered].name} · ${bytes(entries[hovered].bytes)}`}</p>
          </section>
        )}
      </div>
      {total > entries.length && (
        <div className="process-pages">
          <button className="action" disabled={busy || !offset}
            onClick={() => onFolder(folder.id, Math.max(0, offset - pageSize))}>Previous</button>
          <span className="details">Showing {offset + 1}–{end} of {total.toLocaleString()} items</span>
          <button className="action" disabled={busy || end >= total}
            onClick={() => onFolder(folder.id, end)}>Next</button>
        </div>
      )}
      <div id="scan-entry-actions" className="scan-entry-actions" ref={entryMenu} popover="auto"
        role="group" aria-label="File actions" onToggle={event => {
          if (!event.currentTarget.matches(":popover-open")) setMenuIndex(undefined);
        }}>
        <button type="button" onClick={() => {
          if (menuIndex === undefined || busy) return;
          entryMenu.current?.hidePopover();
          onReveal(offset + menuIndex);
        }}><Icon name="folder" />Show in Explorer</button>
        <button type="button" className="danger" onClick={() => {
          if (menuIndex === undefined || busy) return;
          entryMenu.current?.hidePopover();
          setSelected(menuIndex);
        }}><Icon name="trash" />Move to Recycle Bin</button>
      </div>
      {selected !== undefined && (
        <RecycleConfirmation folder={folder} index={selected} onClose={() => setSelected(undefined)}
          onRecycle={path => {
            setSelected(undefined);
            setHovered(undefined);
            onRecycle(offset + selected, path, () => vanish(selected));
          }} />
      )}
    </>
  );
}

export function ScanTab({ path, onPick, onBusyChange, capacity = 0, free = 0 }: {
  path: string;
  onPick: (path: string) => void;
  onBusyChange: (busy: boolean) => void;
  capacity?: number;
  free?: number;
}) {
  const [folder, setFolder] = useState<Folder>();
  const [progress, setProgress] = useState<Progress>();
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [elapsed, setElapsed] = useState("");
  const [fastAvailable, setFastAvailable] = useState(false);
  const [fastScan, setFastScan] = useState(false);
  const [age, setAge] = useState(0);
  const startedAt = useRef(0);
  const desktop = isTauri();
  const scanning = progress !== undefined;
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void invoke<boolean>("disk_scan_fast_available").then(value => {
      if (active) setFastAvailable(value);
    }).catch(() => {});
    return () => { active = false; };
  }, [desktop]);
  useEffect(() => {
    if (!scanning) return;
    const timer = window.setInterval(() => setAge((performance.now() - startedAt.current) / 1000), 250);
    return () => window.clearInterval(timer);
  }, [scanning]);

  if (!desktop) return <p className="details">Open the desktop app to scan a drive or folder.</p>;

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    onBusyChange(true);
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }

  async function scan(fast: boolean) {
    setFolder(undefined);
    setFastScan(fast);
    setAge(0);
    setProgress({ files: 0, bytes: 0 });
    const onProgress = new Channel<Progress>(setProgress);
    startedAt.current = performance.now();
    try {
      setFolder(await invoke<Folder>("disk_scan_start", { path, onProgress, fast }));
      setElapsed(((performance.now() - startedAt.current) / 1000).toFixed(1));
    } finally {
      onProgress.onmessage = () => {};
      setProgress(undefined);
      setCancelling(false);
    }
  }

  async function cancel() {
    setCancelling(true);
    try {
      await invoke("disk_scan_cancel");
    } catch (reason) {
      setError(String(reason));
      setCancelling(false);
    }
  }

  return (
    <section className="scan" aria-label="Disk usage">
      <div className="panel scan-controls">
        <div className="scan-toolbar">
        <span className="scan-path" title={path}>
          {folder ? `${folder.source ?? "Glance"} scanned ${path} in ${elapsed} s`
            : path || "Choose a drive above or browse for a folder."}
        </span>
        <button className="action" disabled={busy} onClick={() => run(async () => {
          const picked = await invoke<string | null>("disk_scan_pick");
          if (picked) onPick(picked);
        })}><Icon name="folder" />Browse folder</button>
        {fastAvailable && <button className="action" disabled={busy || !path}
          title="Run WinDirStat as administrator to scan NTFS faster" onClick={() => run(() => scan(true))}>Fast scan</button>}
        {progress ? <button className="action" disabled={cancelling} onClick={cancel}>Cancel</button> :
          <button className="scan-start" disabled={busy || !path} onClick={() => run(() => scan(false))}>Scan</button>}
        </div>
        {folder && <div className="scan-breakdown-panel">
          <p className="details">{bytes(folder.bytes)} · {folder.files.toLocaleString()} files
            {folder.skipped > 0 && ` · ${folder.skipped.toLocaleString()} skipped`}</p>
          {folder.bytes > 0 && <Breakdown key={folder.id} folder={folder} />}
        </div>}
      </div>
      {error && <p className={error === "Scan cancelled." ? "details" : "danger"} role="alert">{error}</p>}
      {!folder && <div className="scan-idle">
        <DiskRing slices={progress
          ? [{ color: "var(--accent)", value: /^[A-Z]:\\?$/i.test(path) && capacity ? progress.bytes : 0 }]
          : [{ color: "var(--accent)", value: capacity - free }]}
          whole={progress ? capacity - free : capacity}
          value={progress ? progress.files ? progress.bytes : age : free}
          format={progress && !progress.files ? seconds : bytes}
          caption={progress ? progress.files ? `${progress.files.toLocaleString()} files` : fastScan ? "fast scan" : "scanning…"
            : capacity ? `free of ${bytes(capacity)}` : "disk scan"}
          busy={scanning} inward={scanning && !cancelling} />
        <p className="details" role="status">{cancelling ? "Cancelling…"
          : progress ? fastScan ? "Scanning with WinDirStat as administrator…" : progress.source === "WinDirStat" ? "Scanning with WinDirStat…" : "Scanning…"
            : "Pick a drive or a folder, then scan it."}</p>
      </div>}
      {folder && <Results folder={folder} busy={busy}
        onFolder={(id, offset = 0) => run(async () => setFolder(await invoke<Folder>("disk_scan_folder", { id, offset })))}
        onReveal={index => run(() => invoke("disk_scan_reveal", { id: folder.id, index }))}
        onRecycle={(index, confirmedPath, vanish) => run(async () => {
          const next = await invoke<Folder>("disk_scan_recycle", { id: folder.id, index, confirmedPath });
          await vanish();
          setFolder(next);
        })} />}
    </section>
  );
}
