import { Loader } from "../components/Loader";
import { useEffect, useEffectEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Editor } from "./Editor";
import { colors, type Change } from "./model";
import { useNotes } from "./store";
import "./notes.css";

const current = getCurrentWindow();

export default function Sticky() {
  const { notes: [note], update, failed, retrySave, status, reload } = useNotes(current.label.slice("sticky-".length));
  const change = useEffectEvent((patch: Change) => {
    if (note) update(note, patch);
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function remember() {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const scale = await current.scaleFactor();
        const pos = (await current.outerPosition()).toLogical(scale);
        const size = (await current.innerSize()).toLogical(scale);
        change({ Left: pos.x, Top: pos.y, Width: size.width, Height: size.height });
      }, 200);
    }
    const listeners = [current.onMoved(remember), current.onResized(remember),
      current.onCloseRequested(event => {
        event.preventDefault();
        change({ Sticky: false });
      })];
    return () => {
      clearTimeout(timer);
      for (const listener of listeners) void listener.then(stop => stop());
    };
  }, []);

  if (!note) return status === "loading" ? <Loader label="Loading note…" /> : <button className="sticky" onClick={reload}>Reload note</button>;
  const [tint, accent] = colors[note.Color];
  return <main className="sticky" style={{
    backgroundColor: `color-mix(in srgb, ${tint} ${note.Opacity * 100}%, transparent)`,
    "--accent": accent,
  } as React.CSSProperties}>
    {failed && <button onClick={retrySave}>Unsaved changes. Retry</button>}
    <Editor sticky note={note} change={patch => update(note, patch)} />
  </main>;
}
