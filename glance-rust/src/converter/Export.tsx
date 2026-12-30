import { Loader } from "../components/Loader";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { bytes } from "../system/format";
import type { Selection } from "./ConverterPage";

export interface EditorProps {
  selection: Selection;
  setBusy: (busy: boolean) => void;
  busy: boolean;
}

interface Report { saved: number; bytes: number; folder: string; errors: string[]; cancelled: boolean }

export function Export({ selection, busy, setBusy, options, predicted, disabled, media = false }: EditorProps & {
  options: { format: string };
  predicted?: number | null;
  disabled: boolean;
  media?: boolean;
}) {
  const { id, files } = selection;
  const [name, rename] = useState(files[0].name.replace(/\.[^.]+$/, ""));
  const [progress, update] = useState<number>();
  const [report, finish] = useState<Report>();
  const [error, fail] = useState("");
  const batch = files.length > 1;
  const running = progress !== undefined;
  async function save() {
    const channel = new Channel<number>();
    channel.onmessage = update;
    update(0);
    setBusy(true);
    finish(undefined);
    fail("");
    try {
      const result = await invoke<Report | null>("converter_save", {
        id, name, export: media ? { media: options } : { image: options }, progress: channel,
      });
      if (result) finish(result);
    } catch (e) { fail(String(e)); }
    finally { update(undefined); setBusy(false); }
  }
  return <div className="convert-export">
    {!batch && <label>File name<div><input value={name} disabled={busy} onChange={e => rename(e.target.value)} />
      <small>.{options.format === "hevc" ? "mp4" : options.format}</small></div></label>}
    {predicted === undefined ? <Loader label="Calculating size…" /> :
      <small role="status">{batch ? "Selected image" : media ? "Estimated size" : "Output size"} · <b>{bytes(predicted)}</b></small>}
    {busy && <Loader label={running ? "Exporting…" : "Working…"} />}
    {running ? <div><progress aria-label="Export progress" max="100" value={progress} /><button onClick={() => void invoke("converter_cancel").catch(e => fail(String(e)))}>Cancel</button></div> :
      <button className="primary convert-save" disabled={busy || disabled || (!batch && !name.trim())} onClick={save}>
        {batch ? "Export " + files.length + " images…" : "Export to folder…"}</button>}
    {error && <p role="alert">{error}</p>}
    {report && <div role="status">
      <small>{report.cancelled && "Cancelled · "}Saved {report.saved} of {files.length} · {bytes(report.bytes)}<br />{report.folder}</small>
      {report.errors.length > 0 && <details><summary>{report.errors.length} failed</summary>{report.errors.map((e, i) => <p key={i}>{e}</p>)}</details>}
    </div>}
  </div>;
}
