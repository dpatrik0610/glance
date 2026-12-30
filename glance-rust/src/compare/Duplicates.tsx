import { Loader } from "../components/Loader";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useMemo, useState } from "react";
import { Dialog } from "../components/Dialog";
import { Icon } from "../Icon";
import { bytes } from "../system/format";
import { DropCard } from "./DropCard";
import { sendFiles } from "../components/sendFiles";

type Group = { size: number; files: { path: string; modified: number }[] };
type Report = { version: number; groups: Group[]; skipped: number; recycled: number; error: string | null };
type Action = { group?: number; file?: number };
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const pageSize = 100;

function display(path: string) {
  return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
}

function totals(groups: Group[]) {
  let count = 0, size = 0;
  for (const group of groups) {
    count += group.files.length - 1;
    size += group.size * (group.files.length - 1);
  }
  return { count, size };
}

export function Duplicates() {
  const [roots, setRoots] = useState<string[]>([]);
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState<"scan" | "recycle" | "action">();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<Action>();
  const [offset, setOffset] = useState(0);
  const summary = useMemo(() => totals(report?.groups ?? []), [report]);
  const length = summary.count + (report?.groups.length ?? 0);
  const selected = confirm?.group !== undefined ? report?.groups[confirm.group] : undefined;
  const victim = confirm?.file !== undefined ? selected?.files[confirm.file] : undefined;
  const target = selected ? totals([selected]) : summary;

  async function run(kind: NonNullable<typeof busy>, work: () => Promise<void>) {
    setBusy(kind);
    setError("");
    try {
      await work();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(undefined);
    }
  }

  function pick(files?: File[], remove?: number) {
    return run("action", async () => {
      if (files) await sendFiles(files, true);
      const next = await invoke<string[]>("duplicate_roots", { dropped: !!files, remove });
      if (next.length !== roots.length) {
        setRoots(next);
        setReport(undefined);
        setMessage("");
      }
    });
  }

  function scan() {
    return run("scan", async () => {
      setOffset(0);
      setReport(undefined);
      setMessage("Scanning folders…");
      const progress = new Channel<[number, number]>();
      progress.onmessage = ([done, total]) => setMessage(total
        ? "Checking " + done.toLocaleString() + " of " + total.toLocaleString() + " same-size files…"
        : done.toLocaleString() + " files found…");
      try {
        setReport(await invoke<Report>("duplicate_scan", { progress }));
      } finally {
        progress.onmessage = () => {};
        setMessage("");
      }
    });
  }

  function recycle() {
    setConfirm(undefined);
    return run("recycle", async () => {
      const next = await invoke<Report>("duplicate_recycle", { version: report!.version, ...confirm });
      setReport(next);
      setOffset(0);
      setError(next.error ?? "");
    });
  }

  let start = 0;
  return <section className="compare-page duplicates">
    <div className="duplicate-pickers">
      <DropCard multiple side="Include subfolders" kind="folder" disabled={!!busy}
        onPick={() => pick()} onDrop={files => pick(files)} />
      {!!roots.length && <div className="duplicate-roots">
        {roots.map((root, index) => <div key={root}>
          <span title={display(root)}>{display(root)}</span>
          <button disabled={!!busy} aria-label={"Remove " + display(root)} onClick={() => pick(undefined, index)}>
            <Icon name="close" />
          </button>
        </div>)}
      </div>}
    </div>
    <section className="compare-output" aria-label="Duplicate files">
      <div className="compare-status">
        <span role="status">{busy === "recycle" ? <Loader label="Checking and recycling copies…" /> : busy === "scan" ? <Loader label={message} /> : report ? <>
          {length ? report.groups.length.toLocaleString() + " sets · " + bytes(summary.size) + " reclaimable" : "No duplicates found"}
          {!!report.recycled && " · " + report.recycled + " recycled"}
          {!!report.skipped && " · " + report.skipped + " skipped"}
        </> : message || "Find identical files, even with different names."}</span>
        {busy === "scan" ? <button onClick={() => invoke("duplicate_cancel").catch(e => setError(String(e)))}>Cancel</button> : <>
          {!!length && <button disabled={!!busy} onClick={() => setConfirm({})}>Keep oldest in all</button>}
          <button className="primary" disabled={!!busy || !roots.length} onClick={scan}><Icon name="search" />Find duplicates</button>
        </>}
      </div>
      {error && <span className="danger" role="alert">{error}</span>}
      {!!length && report && <div className="folder-results" key={offset}>
        {report.groups.map(({ size, files }, group) => {
          const from = Math.max(0, offset - start);
          const end = offset + pageSize - start;
          start += files.length;
          if (end <= 0 || from >= files.length) return null;
          return <section key={group}>
            <header><strong>{files.length} × {bytes(size)}</strong>
              <span>{bytes(size * (files.length - 1))} reclaimable</span>
              <button disabled={!!busy} onClick={() => setConfirm({ group })}>Keep oldest</button>
            </header>
            {files.slice(from, end).map(({ path, modified }, index) => {
              const file = from + index;
              const name = display(path);
              return <div key={path} className="duplicate-file">
                <span title={name}>{name}<small>{!file && <b>Oldest · </b>}{date.format(modified)}</small></span>
                <button disabled={!!busy} title="Show in Explorer" aria-label={"Show in Explorer " + name}
                  onClick={() => run("action", () => invoke("duplicate_reveal", { version: report.version, group, file }))}>
                  <Icon name="folder" />
                </button>
                <button disabled={!!busy} title="Move to Recycle Bin" aria-label={"Recycle " + name}
                  onClick={() => setConfirm({ group, file })}><Icon name="trash" /></button>
              </div>;
            })}
          </section>;
        })}
      </div>}
      {length > pageSize && <div className="compare-status">
        <span>{offset + 1}–{Math.min(length, offset + pageSize)} of {length} files</span>
        <button disabled={!offset} onClick={() => setOffset(offset - pageSize)}>Previous</button>
        <button disabled={offset + pageSize >= length} onClick={() => setOffset(offset + pageSize)}>Next</button>
      </div>}
    </section>
    {confirm && <Dialog label="Duplicates" title={"Move " + (victim || target.count === 1 ? "one copy" : target.count.toLocaleString() + " copies") + " to the Recycle Bin?"}
      action="Recycle" onClose={() => setConfirm(undefined)} onConfirm={recycle}>
      {victim ? <span style={{ overflowWrap: "anywhere" }}>{display(victim.path)}</span>
        : "Keep the oldest file in " + (selected ? "this set" : "each set") + " and reclaim up to " + bytes(target.size) + "."}
      <p>Changed or missing files will be skipped.</p>
    </Dialog>}
  </section>;
}
