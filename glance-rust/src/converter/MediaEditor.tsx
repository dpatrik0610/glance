import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Export, type EditorProps } from "./Export";
import { parseTime, time } from "./time";

interface Info { duration: number; audio: boolean; video: boolean; width: number; height: number; bitrate: number | null }
const video = ["mp4", "hevc", "wmv"];
const audio = ["mp3", "m4a", "wma", "flac", "wav"];

export function MediaEditor({ selection, busy, setBusy }: EditorProps) {
  const { id, files: [file] } = selection;
  const [format, choose] = useState("mp4");
  const [quality, setQuality] = useState("high");
  const [height, resize] = useState(0);
  const [info, describe] = useState<Info>();
  const [trim, setTrim] = useState(["", ""]);
  const [error, fail] = useState("");
  const [playable, canPlay] = useState(true);
  const player = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    const el = player.current!;
    el.src = url;
    return () => { el.pause(); URL.revokeObjectURL(url); };
  }, [file]);

  useEffect(() => {
    let stale = false;
    fail("");
    describe(prev => prev && { ...prev, bitrate: null });
    invoke<Info>("converter_probe", { id, options: { format, quality, height, start: 0 } }).then(next => {
      if (stale) return;
      if (next.duration <= 0) fail("Windows could not read this clip’s duration.");
      describe(next);
      if (!next.video && video.includes(format)) choose("mp3");
    }).catch(e => { if (!stale) fail(String(e)); });
    return () => { stale = true; };
  }, [id, format, quality, height]);

  const start = parseTime(trim[0] || "0");
  const end = trim[1] ? parseTime(trim[1]) : info?.duration ?? 0;
  const valid = !!info && start >= 0 && end <= info.duration + 0.001 && end > start;
  const movie = video.includes(format);
  const options = { format, quality, height, start, end: trim[1] ? end : null };
  function edit(i: number, value: string) { setTrim(trim.map((part, j) => i === j ? value : part)); }

  return <div className="convert-work">
    <section>
      <div className="convert-stage">
        <video ref={player} hidden={!playable} controls preload="metadata" onError={() => canPlay(false)}
          onTimeUpdate={({ currentTarget }) => {
            if (valid && trim[1] && currentTarget.currentTime >= end) currentTarget.pause();
          }}
          onPlay={({ currentTarget }) => {
            if (valid && (currentTarget.currentTime < start || currentTarget.currentTime >= end)) currentTarget.currentTime = start;
          }} />
        {!playable && <small>Playback unavailable. You can still enter trim times.</small>}
      </div>
      <div className="convert-bar">
        <b>Trim</b><small>{info && time(info.duration)}</small>
        <button disabled={busy} onClick={() => setTrim(["", ""])}>Reset</button>
      </div>
      <div className="convert-pair">
        {["Start", "End"].map((label, i) => <label key={label}>{label}
          <input disabled={busy} placeholder={time(i ? info?.duration ?? 0 : 0)} value={trim[i]} onChange={e => edit(i, e.target.value)} />
          <button disabled={!playable || busy} onClick={() => edit(i, time(player.current?.currentTime ?? 0))}>At playhead</button>
        </label>)}
      </div>
      {info && !valid && <p role="alert">Enter seconds or mm:ss within the clip. End must follow start.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
    <aside>
      <fieldset disabled={busy || !info}>
        <label>Save as<select value={format} onChange={e => choose(e.target.value)}>
          {info?.video !== false && <optgroup label="Video">{video.map(f => <option key={f} value={f}>{f === "hevc" ? "HEVC · MP4" : f.toUpperCase()}</option>)}</optgroup>}
          {info?.audio !== false && <optgroup label={info?.video ? "Extract audio" : "Audio"}>{audio.map(f => <option key={f} value={f}>{f.toUpperCase()}</option>)}</optgroup>}
        </select></label>
        {movie && <label>Resolution<select value={height} onChange={e => resize(+e.target.value)}>
          <option value="0">Original size</option>
          {[2160, 1440, 1080, 720, 480, 360].map(h => <option key={h} value={h}>Up to {h}p</option>)}
        </select></label>}
        {!["wav","flac"].includes(format) && <label>Quality<select value={quality} onChange={e => setQuality(e.target.value)}>
          <option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
        </select></label>}
        {valid && <small>{movie && info.width > 0 && info.width + " × " + info.height + " · "}{time(end-start)}</small>}
      </fieldset>
      <Export selection={selection} busy={busy} setBusy={setBusy} options={options} media
        predicted={error || (info && !valid) ? null : info?.bitrate ? info.bitrate * (end-start) / 8 : undefined}
        disabled={!!error || !valid} />
    </aside>
  </div>;
}
