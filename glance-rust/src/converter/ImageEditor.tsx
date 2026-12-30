import { Loader } from "../components/Loader";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { copyWithFeedback } from "../components/CopyFeedback";
import { bytes } from "../system/format";
import { Export, type EditorProps } from "./Export";

type Crop = [number, number, number, number];
type Preview = { url: string; width: number; height: number; size: number };
const formats = ["jpg", "png", "webp", "bmp", "gif", "ico", "tiff", "tga"];

function point(e: PointerEvent<HTMLDivElement>) {
  const box = e.currentTarget.getBoundingClientRect();
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return [clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height)];
}

function CropView({ preview, after, crop, ratio, onCrop }: { preview: Preview; after: boolean; ratio?: number[]; crop?: Crop; onCrop?: (crop: Crop) => void }) {
  const origin = useRef<number[]>(undefined);
  const [drag, draw] = useState<Crop>();
  let rect = drag ?? crop;
  if (ratio) {
    const [x, y, right, bottom] = rect ?? [0, 0, 1, 1];
    const r = ratio[0] * preview.height / (ratio[1] * preview.width);
    const dx = Math.max(0, right - x - (bottom - y) * r) / 2;
    const dy = Math.max(0, bottom - y - (right - x) / r) / 2;
    rect = [x + dx, y + dy, right - dx, bottom - dy];
  }
  function region(e: PointerEvent<HTMLDivElement>): Crop {
    const [x, y] = point(e);
    const [left, top] = origin.current!;
    return [Math.min(left, x), Math.min(top, y), Math.max(left, x), Math.max(top, y)];
  }
  return <div className="crop-view" data-edit={!!onCrop}
    onPointerDown={e => {
      if (!onCrop || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      origin.current = point(e);
    }}
    onPointerMove={e => { if (origin.current) draw(region(e)); }}
    onPointerUp={e => {
      if (!origin.current) return;
      const next = region(e);
      if (next[2] > next[0] && next[3] > next[1]) onCrop?.(next);
      origin.current = undefined;
      draw(undefined);
    }}
    onPointerCancel={() => { origin.current = undefined; draw(undefined); }}>
    <img alt={after ? "After conversion" : "Before conversion"} draggable={false} src={preview.url} />
    {rect && <span style={{ left: rect[0]*100+"%", top: rect[1]*100+"%", width: (rect[2]-rect[0])*100+"%", height: (rect[3]-rect[1])*100+"%" }} />}
  </div>;
}

function usePreview(id: string, index: number, settings: string, queue: React.RefObject<Promise<void>>) {
  const [preview, show] = useState<Preview>();
  const [error, fail] = useState("");
  const [loading, load] = useState(true);
  useEffect(() => {
    let stale = false, url = "";
    show(undefined);
    if (!settings) return;
    load(true);
    fail("");
    const timer = window.setTimeout(() => {
      queue.current = queue.current.then(async () => {
        if (stale) return;
        try {
          const data = await invoke<ArrayBuffer>("converter_preview", { id, index, options: JSON.parse(settings), copy: false });
          if (stale) return;
          const header = new DataView(data);
          url = URL.createObjectURL(new Blob([new Uint8Array(data, 12)], { type: "image/png" }));
          show({ url, width: header.getUint32(0, true), height: header.getUint32(4, true), size: header.getUint32(8, true) });
        } catch (e) {
          if (!stale) { fail(String(e)); show(undefined); }
        } finally { if (!stale) load(false); }
      });
    }, settings === "null" ? 0 : 320);
    return () => { stale = true; clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [id, index, settings, queue]);

  return { preview, loading: !!settings && loading, error };
}

export function ImageEditor({ selection, busy, setBusy }: EditorProps) {
  const { files, id } = selection;
  const [index, select] = useState(0);
  const [format, setFormat] = useState("jpg");
  const [quality, setQuality] = useState(90);
  const [crop, setCrop] = useState<Crop>();
  const [after, compare] = useState(false);
  const [copyError, fail] = useState("");
  const [aspect, setAspect] = useState("");
  const [rotation, rotate] = useState(0);
  const [horizontal, flipX] = useState(false);
  const [vertical, flipY] = useState(false);
  const [grayscale, gray] = useState(false);
  const ratio = aspect ? aspect.split(":").map(Number) : undefined;
  const [locked, lock] = useState(true);
  const [size, resize] = useState(["", ""]);
  const queue = useRef(Promise.resolve());
  const options = { format, quality, crop, ratio, rotation, horizontal, vertical, grayscale,
    width: size[0] ? Number(size[0]) : null, height: size[1] ? Number(size[1]) : null };
  const invalid = size.some(s => s && (!Number.isInteger(+s) || +s < 1 || +s > 65535));

  const original = usePreview(id, index, "null", queue);
  const output = usePreview(id, index, invalid ? "" : JSON.stringify(options), queue);
  const { preview, loading } = after ? output : original;
  const error = copyError || original.error || (!invalid && output.error);

  async function copy() {
    fail("");
    setBusy(true);
    const ok = await copyWithFeedback(async () => {
      const data = await invoke<ArrayBuffer>("converter_preview", { id, index, options, copy: true });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([data], { type: "image/png" }) })]);
    });
    if (!ok) fail("Could not copy this image.");
    setBusy(false);
  }

  return <div className="convert-work">
    <section>
      <div className="convert-stage" aria-busy={loading}>
        {preview && <CropView preview={preview} after={after} ratio={after ? undefined : ratio} crop={after ? undefined : crop} onCrop={after || busy ? undefined : setCrop} />}
        {loading && <small><Loader label="Rendering…" /></small>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="preview-switch" role="group" aria-label="Compare image">
        <button disabled={busy} aria-pressed={!after} onClick={() => compare(false)}>Before</button>
        <button aria-pressed={after} disabled={busy || invalid} onClick={() => compare(true)}>After</button>
      </div>
      <small className="preview-info">{preview && !loading && <>{preview.width} × {preview.height} · {bytes(preview.size || files[index].size)}</>}</small>
      {files.length > 1 && <select aria-label="Preview image" value={index} disabled={busy} onChange={e => select(+e.target.value)}>
        {files.map((file, i) => <option key={i} value={i}>{i+1} · {file.name}</option>)}
      </select>}
    </section>
    <aside>
      <fieldset disabled={busy}>
        <label>Save as<select value={format} onChange={e => setFormat(e.target.value)}>
          {formats.map(f => <option key={f} value={f}>{f === "webp" ? "WebP · lossless" : f.toUpperCase()}</option>)}
        </select></label>
        {format === "jpg" && <label>Quality · {quality}%<input type="range" min="1" max="100" value={quality} onChange={e => setQuality(+e.target.value)} /></label>}
        {(/\.gif$/i.test(files[index].name) || format === "gif") && <small>Only the first frame is exported.</small>}
        {format === "ico" && <small>Icons fit within 256 × 256 px.</small>}
        <div className="convert-bar"><b>Crop</b><button disabled={!crop && !aspect} onClick={() => { setCrop(undefined); setAspect(""); }}>Reset</button></div>
        <select aria-label="Crop aspect ratio" value={aspect} onChange={e => setAspect(e.target.value)}>
          <option value="">Free crop</option>
          {["1:1", "4:3", "3:2", "16:9", "3:4", "2:3", "4:5", "9:16"].map(r => <option key={r}>{r}</option>)}
        </select>
        <small>{crop || aspect ? "Selection applies to " + (files.length > 1 ? "all images." : "the output.") : "Drag on the original to crop."}</small>
        <div className="convert-pair">
          <button onClick={() => rotate((rotation + 90) % 360)}>Rotate · {rotation}°</button>
          <button aria-pressed={grayscale} onClick={() => gray(!grayscale)}>Grayscale</button>
          <button aria-pressed={horizontal} onClick={() => flipX(!horizontal)}>Flip horizontal</button>
          <button aria-pressed={vertical} onClick={() => flipY(!vertical)}>Flip vertical</button>
        </div>
        <b>Resize · px</b>
        <div className="convert-pair">{["Width", "Height"].map((label, i) =>
          <input type="number" key={label} aria-label={label} min="1" max="65535" placeholder={label} value={size[i]} onChange={e =>
            resize(size.map((s, j) => i === j ? e.target.value : locked ? "" : s))} />)}</div>
        <label className="convert-lock"><input type="checkbox" checked={locked} onChange={e => {
          lock(e.target.checked);
          if (e.target.checked && size[0]) resize([size[0], ""]);
        }} />Keep proportions</label>
        {invalid && <small role="alert">Use whole pixels from 1 to 65,535.</small>}
        <button disabled={!preview || loading || invalid} onClick={copy}>Copy image</button>
      </fieldset>
      <Export selection={selection} busy={busy} setBusy={setBusy} options={options}
        predicted={invalid || output.error || loading ? null : output.preview?.size}
        disabled={invalid || loading || ((!preview || !!output.error) && files.length === 1)} />
    </aside>
  </div>;
}
