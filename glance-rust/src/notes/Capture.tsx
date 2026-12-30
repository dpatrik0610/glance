import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { GlanceMark } from "../components/GlanceMark";
import { useThemes } from "../themes/useThemes";
import { captureNote } from "./store";
import "./capture.css";

export default function Capture() {
  useThemes();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const close = () => getCurrentWindow().close();

  useEffect(() => {
    if (busy || error) return;
    window.addEventListener("blur", close);
    return () => window.removeEventListener("blur", close);
  }, [busy, error]);

  return <form className="quick-capture" onKeyDown={event => {
    if (!busy && event.key === "Escape") void close();
  }} onSubmit={async event => {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get("note") ?? "").trim();
    if (busy || !text) return;
    setBusy(true);
    try { await captureNote(text); }
    catch { setError(true); setBusy(false); return; }
    await close();
  }}>
    <GlanceMark />
    <input autoFocus readOnly={busy} name="note" aria-label="Quick capture" autoComplete="off" placeholder="Write a quick note…" />
    {error ? <small role="alert">Couldn’t save. Press Enter to retry or Esc to discard.</small>
      : <small>Enter to save in Notes · Esc to cancel</small>}
  </form>;
}
