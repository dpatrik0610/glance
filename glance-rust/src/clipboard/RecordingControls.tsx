import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export function useRecording() {
  const [mode, setMode] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    invoke<number>("clipboard_mode").then(value => {
      if (active) { setMode(value); setError(""); }
    }, () => { if (active) setError("Couldn’t load recording settings."); });
    return () => { active = false; };
  }, []);

  async function change(next: number) {
    setBusy(true);
    setError("");
    try { setMode(await invoke<number>("clipboard_mode", { mode: next })); }
    catch { setError("Couldn’t change clipboard recording. Try again."); }
    finally { setBusy(false); }
  }

  return { mode, busy, error, change };
}

export function RecordingControls({ recording, settings = false }: {
  recording: ReturnType<typeof useRecording>;
  settings?: boolean;
}) {
  const { mode, busy, error, change } = recording;
  return <>
    <label className={settings ? "general-row" : undefined}>
      {settings && <span>Clipboard history<small className="details">Record copies from all apps, even in the tray. Up to 100 items stay in memory until exit.</small></span>}
      <input type="checkbox" role="switch" checked={!!mode} disabled={busy || mode === undefined}
        onChange={event => change(event.target.checked ? 1 : 0)} />
      {!settings && "Record"}
    </label>
    <label className={settings ? "general-row" : undefined}>
      {settings && <span>Include images</span>}
      <input type="checkbox" role="switch" checked={mode === 2} disabled={busy || !mode}
        onChange={event => change(event.target.checked ? 2 : 1)} />
      {!settings && "Images"}
    </label>
    {error && <span role="alert" className="danger">{error}</span>}
  </>;
}
