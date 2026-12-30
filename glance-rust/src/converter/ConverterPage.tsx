import { Loader } from "../components/Loader";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { sendFiles } from "../components/sendFiles";
import { Icon } from "../Icon";
import { Page, TabPanel } from "../layout/Page";
import { usePages } from "../layout/PageSettings";
import { converterTabs } from "../layout/pages";
import { bytes } from "../system/format";
import { ImageEditor } from "./ImageEditor";
import { MediaEditor } from "./MediaEditor";
import "./converter.css";

export interface Selection { id: string; files: File[] }

export default function ConverterPage() {
  const { enabled, preferences } = usePages();
  const tabs = converterTabs.filter(tab => enabled(tab.id));
  const [selected, select] = useState(tabs.find(tab => tab.id === preferences.converterTab)?.id ?? tabs[0].id);
  return <Page title="Converter" tabs={tabs} selected={selected} onSelect={select}>
    {tabs.map(({ id }) => <ConverterTool key={id} id={id} visible={selected === id} />)}
  </Page>;
}

function ConverterTool({ id, visible }: { id: typeof converterTabs[number]["id"]; visible: boolean }) {
  const images = id === "images";
  const input = useRef<HTMLInputElement>(null);
  const [selection, select] = useState<Selection>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [over, hover] = useState(false);
  const active = useRef(true);
  const accept = images ? ".jpg,.jpeg,.png,.gif,.webp,.tga,.ico,.bmp,.tiff,.tif" :
    ".mp4,.mov,.wmv,.m4v,.mkv,.avi,.webm,.3gp,.mp3,.m4a,.aac,.wav,.flac,.wma,.ogg,.opus,.alac";

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (selection) void invoke("converter_close", { id: selection.id });
    };
  }, [selection]);

  async function open(files: File[], paste = false) {
    if (busy || !files.length) return;
    if (!images && files.length !== 1) return fail("Open one video or audio file at a time.");
    setBusy(true);
    fail("");
    try {
      if (paste && files[0].size > 64 * 1024 * 1024) throw new Error("Paste an image under 64 MiB.");
      if (!paste) await sendFiles(files);
      const id = await invoke<string>("converter_open", paste ? await files[0].arrayBuffer() : { media: !images });
      if (active.current) select({ id, files });
      else void invoke("converter_close", { id });
    } catch (e) { fail(String(e)); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!visible || !images || busy) return;
    function paste(event: ClipboardEvent) {
      const file = event.clipboardData?.files[0];
      if (file?.type.startsWith("image/")) {
        event.preventDefault();
        void open([file], true);
      }
    }
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });

  async function pasteImage() {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find(t => t.startsWith("image/"));
        if (type) return open([new File([await item.getType(type)], "Clipboard.png", { type })], true);
      }
      fail("Copy an image first.");
    } catch { fail("Press Ctrl+V to paste an image."); }
  }

  const files = selection?.files;
  return <TabPanel id={id} active={visible}>
    <div className="converter" data-over={over}
      onDragOver={e => { e.preventDefault(); if (!busy) hover(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover(false); }}
      onDrop={e => { e.preventDefault(); hover(false); void open(Array.from(e.dataTransfer.files)); }}>
      <input hidden ref={input} type="file" accept={accept} multiple={images} onChange={e => {
        void open(Array.from(e.target.files ?? []));
        e.target.value = "";
      }} />
      <header>
        <span title={files?.[0].name}>{files ? files.length > 1 ? files.length + " images" : files[0].name : images ? "Image converter" : "Audio & video converter"}</span>
        {files && <small>{bytes(files.reduce((sum, f) => sum + f.size, 0))}</small>}
        {images && <button disabled={busy} onClick={pasteImage} title="Ctrl+V"><Icon name="clipboard" />Paste image</button>}
        <button disabled={busy} onClick={() => input.current?.click()}><Icon name="folder" />Open…</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {!selection ? <button className="convert-drop" disabled={busy} onClick={() => input.current?.click()}>
        {!busy && <Icon name={images ? "images" : "film"} />}
        <strong>{busy ? <Loader label="Opening…" /> : images ? "Choose or drop images" : "Choose or drop a video or audio file"}</strong>
        <span>{images ? "JPG, PNG, WebP, GIF, BMP, TIFF, ICO, TGA" : "MP4, MOV, MKV, MP3, WAV, FLAC and more"}</span>
        <small>{images ? "Select multiple files for a batch or paste with Ctrl+V" : "Trim, resize or extract the audio track"}</small>
      </button> : images ? <ImageEditor key={selection.id} selection={selection} busy={busy} setBusy={setBusy} /> :
        <MediaEditor key={selection.id} selection={selection} busy={busy} setBusy={setBusy} />}
    </div>
  </TabPanel>;
}
