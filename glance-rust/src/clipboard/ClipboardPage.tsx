import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Icon } from "../Icon";
import { useContextMenu } from "../components/ContextMenu";
import { copyWithFeedback } from "../components/CopyFeedback";
import { Dialog } from "../components/Dialog";
import { Page } from "../layout/Page";
import "./clipboard.css";

interface Clip {
  id: number;
  time: number;
  text: string;
  thumbnail: string | null;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

function read(id: number) {
  return invoke<ArrayBuffer>("clipboard_read", { id });
}

function copy(clip: Clip) {
  return copyWithFeedback(async () => {
    const data = await read(clip.id);
    if (clip.thumbnail) {
      const blob = new Blob([data], { type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    } else {
      await navigator.clipboard.writeText(new TextDecoder("utf-8", { ignoreBOM: true }).decode(data));
    }
  });
}

function Preview({ clip, close }: { clip: Clip; close: () => void }) {
  const [content, setContent] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const reader = new FileReader();
    reader.onload = () => setContent(String(reader.result));
    reader.onerror = () => setFailed(true);
    read(clip.id).then(data => {
      if (!active) return;
      if (clip.thumbnail) reader.readAsDataURL(new Blob([data], { type: "image/png" }));
      else setContent(new TextDecoder().decode(data));
    }).catch(() => setFailed(true));
    return () => { active = false; reader.abort(); };
  }, [clip]);
  return <Dialog label="Clipboard" title={clip.thumbnail ? clip.text : "Text preview"} onClose={close}>
    <div className="clip-preview">{failed ? "This item is no longer available." : !content ? "Loading…" :
      clip.thumbnail ? <img src={content} alt={clip.text} /> : content}</div>
  </Dialog>;
}

export default function ClipboardPage() {
  const [mode, setMode] = useState<number>();
  const [clips, setClips] = useState<Clip[]>([]);
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Clip>();
  const [clear, setClear] = useState(false);
  const menu = useContextMenu<Clip>();
  const target = menu.target;

  useEffect(() => {
    invoke<number>("clipboard_mode").then(setMode, () => setError("Couldn’t load recording settings."));
    const refresh = () => setRevision(n => n + 1);
    const listener = listen("clipboard-changed", refresh, { target: "main" });
    listener.then(refresh, () => setError("Live clipboard updates unavailable."));
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      void listener.then(stop => stop(), () => {});
    };
  }, []);

  useEffect(() => {
    if (document.hidden) return;
    let active = true;
    const timer = window.setTimeout(() => {
      invoke<Clip[]>("clipboard_list", { query }).then(items => {
        if (active) setClips(items);
      }, () => { if (active) setError("Couldn’t load clipboard history."); });
    }, query ? 120 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [query, revision]);

  async function change(next: number) {
    setError("");
    try { setMode(await invoke<number>("clipboard_mode", { mode: next })); }
    catch { setError("Couldn’t change clipboard recording. Try again."); }
  }

  async function remove(id?: number) {
    setError("");
    try { await invoke("clipboard_remove", { id, all: id === undefined }); }
    catch { setError("Couldn’t remove clipboard items."); }
  }

  return <Page title="Clipboard">
    <section className="clip-page page-settings">
      <header>
        <h2>History</h2>
        <label><input type="checkbox" role="switch" checked={!!mode} disabled={mode === undefined}
          onChange={event => change(event.target.checked ? 1 : 0)} />Record</label>
        <label><input type="checkbox" role="switch" checked={mode === 2} disabled={!mode}
          onChange={event => change(event.target.checked ? 2 : 1)} />Images</label>
      </header>
      <p className="details">Records copies from all apps, even in the tray. Up to 100 items stay in memory until Glance exits.</p>
      <div className="clip-tools">
        <label><Icon name="search" /><input type="search" aria-label="Search clipboard" placeholder="Search clipboard"
          value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button className="action" disabled={!clips.length && !query} onClick={() => setClear(true)}>Clear all</button>
      </div>
      {error && <p className="danger" role="alert">{error}</p>}
      {!clips.length && mode !== undefined && <div className="clip-empty">
        <Icon name="clipboard" />
        {query ? "No matching items" : mode ? "Your next copy will appear here" : "Turn on Record to start clipboard history"}
      </div>}
      {clips.map(clip => <div className="clip-row" key={clip.id} onContextMenu={event => menu.show(event, clip)}>
        <button className="clip-copy" title="Copy to clipboard" onClick={() => copy(clip)}>
          {clip.thumbnail ? <img src={clip.thumbnail} alt="" /> : <Icon name="copy" />}
          <span dir="auto">{clip.text}</span>
          <time dateTime={new Date(clip.time).toISOString()}>{clock.format(clip.time)}</time>
        </button>
        <button onClick={() => setPreview(clip)} title="Preview" aria-label="Preview"><Icon name="inspect" /></button>
        <button onClick={() => remove(clip.id)} title="Remove" aria-label="Remove"><Icon name="close" /></button>
      </div>)}
      {target && menu.render("Clipboard item", <>
        <button onClick={() => copy(target)}><Icon name="copy" />Copy</button>
        <button onClick={() => setPreview(target)}><Icon name="inspect" />Preview</button>
        <button onClick={() => remove(target.id)}><Icon name="trash" />Remove</button>
      </>)}
      {preview && <Preview clip={preview} close={() => setPreview(undefined)} />}
      {clear && <Dialog label="Clipboard" title="Clear all history?" action="Clear all"
        onClose={() => setClear(false)} onConfirm={() => { setClear(false); void remove(); }}>
        All items in Glance will be removed, including those outside your search. The Windows clipboard stays unchanged.
      </Dialog>}
    </section>
  </Page>;
}
