import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Icon } from "../Icon";
import { bytes } from "../system/format";
import { DropCard } from "./DropCard";

type WebView = EventTarget & {
  postMessageWithAdditionalObjects(message: unknown, files: File[]): void;
};

function sendFolders(files: File[]) {
  const view = (window as Window & { chrome?: { webview?: WebView } }).chrome?.webview;
  const fallback = "Folder drop unavailable. Click the card to choose a folder.";
  if (!view?.postMessageWithAdditionalObjects) throw new Error(fallback);
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      view.removeEventListener("message", ready);
      reject(new Error(fallback));
    }, 3000);
    const ready = (event: Event) => {
      if ((event as MessageEvent).data !== "compare-drop-ready") return;
      window.clearTimeout(timer);
      view.removeEventListener("message", ready);
      resolve();
    };
    view.addEventListener("message", ready);
    view.postMessageWithAdditionalObjects({ type: "compare-folders" }, files);
  });
}

type Entry = { path: string; size: number; modified: number | null };
type Pair = { files: [Entry | null, Entry | null]; kind: "Only left" | "Only right" | "Different" | "Unreadable" };
type Report = { same: number; rows: Pair[] };
const pageSize = 100;
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

function summary({ rows, same }: Report) {
  if (!rows.length) return "All " + same.toLocaleString() + " files match";
  const counts = { "Only left": 0, "Only right": 0, Different: 0, Unreadable: 0 };
  for (const row of rows) counts[row.kind]++;
  return Object.entries(counts).filter(([, count]) => count)
    .map(([kind, count]) => count.toLocaleString() + " " + kind.toLowerCase())
    .concat(same.toLocaleString() + " same").join(" · ");
}

async function readFile(file: Entry, side: number) {
  const data = await invoke<ArrayBuffer>("compare_read", { side, relative: file.path });
  return new File([data], file.path);
}

export function FolderCompare({ onDiff }: { onDiff?: (files: [File, File]) => void }) {
  const [paths, setPaths] = useState(["", ""]);
  const [report, setReport] = useState<Report>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"scan" | "action">();
  const [offset, setOffset] = useState(0);

  async function run(action: () => Promise<void>) {
    setBusy("action");
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(undefined);
    }
  }

  async function scan() {
    setBusy("scan");
    setReport(undefined);
    setOffset(0);
    setMessage("");
    const next = await invoke<Report>("compare_folders");
    setReport(next);
    setMessage(summary(next));
  }

  async function pick(side: number, files?: File[]) {
    if (files) await sendFolders(files);
    const picked = await invoke<string[]>("compare_pick", { side, dropped: !!files });
    if (!picked.length) return;
    const next = [...paths];
    next.splice(picked.length === 2 ? 0 : side, picked.length, ...picked);
    setPaths(next);
    if (next.every(Boolean)) await scan();
  }

  async function clear() {
    await invoke("compare_clear", { reset: true });
    setPaths(["", ""]);
    setMessage("");
    setReport(undefined);
  }

  return (
    <section className="compare-page">
      <div className="compare-pickers folder-pickers">
        {paths.map((path, side) => (
          <DropCard key={side} side={side ? "Right" : "Left"} kind="folder" disabled={!!busy} value={path}
            onPick={() => run(() => pick(side))} onDrop={files => run(() => pick(side, files))} />
        ))}
      </div>
      <section className="compare-output" aria-label="Folder comparison results">
      <div className="compare-status">
        <span role="status">{busy === "scan" ? "Comparing…" : message || (!error && "Folder differences will appear here.")}</span>
        {busy === "scan" ? <button onClick={() => invoke("compare_clear", { reset: false }).catch(e => setError(String(e)))}>Cancel</button>
          : <>
            {paths.every(Boolean) && <button disabled={!!busy} onClick={() => run(scan)}><Icon name="refresh" />Compare again</button>}
            {paths.some(Boolean) && <button disabled={!!busy} onClick={() => run(clear)}>Clear</button>}
          </>}
      </div>
      {error && <span className="danger" role="alert">{error}</span>}
      {report && report.rows.length > 0 && <>
        <div className="folder-results" key={offset}>
          <table className="system-table">
            <thead><tr><th>Relative path</th><th>Status</th><th>Left</th><th>Right</th><th>Actions</th></tr></thead>
            <tbody>{report.rows.slice(offset, offset + pageSize).map(({ files, kind }) => {
              const [left, right] = files;
              const path = (left ?? right)!.path;
              return <tr key={path}>
                <th scope="row">{path}</th>
                <td data-kind={kind}>{kind}</td>
                {files.map((file, side) => <td key={side}>{file ? <>{bytes(file.size)}
                  {file.modified !== null && <small>{date.format(file.modified * 1000)}</small>}</> : "—"}</td>)}
                <td>
                  {onDiff && kind === "Different" && left && right && <button disabled={!!busy}
                    title="Compare files" aria-label={"Compare " + path}
                    onClick={() => run(async () => onDiff(await Promise.all([readFile(left, 0), readFile(right, 1)])))}>
                    <Icon name="compare" />
                  </button>}
                  <button disabled={!!busy} title="Show in Explorer" aria-label={"Show in Explorer " + path}
                    onClick={() => run(() => invoke("compare_reveal", { side: left ? 0 : 1, relative: path }))}>
                    <Icon name="folder" />
                  </button>
                </td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        {report.rows.length > pageSize && <div className="compare-status">
          <span>{offset + 1}–{Math.min(offset + pageSize, report.rows.length)} of {report.rows.length}</span>
          <button disabled={!offset} onClick={() => setOffset(offset - pageSize)}>Previous</button>
          <button disabled={offset + pageSize >= report.rows.length} onClick={() => setOffset(offset + pageSize)}>Next</button>
        </div>}
      </>}
      </section>
    </section>
  );
}
