import { useEffect, useRef, useState } from "react";
import { Loader } from "../components/Loader";
import { lookup, type Lyrics } from "./lyrics";
import type { Player } from "./player";
import { useLyricsDrag } from "./useLyricsDrag";
import "./lyrics.css";

export function LyricsView({ player, time, seek }: { player: Player; time: number; seek: (time: number) => void }) {
  const { title, artist, album, duration } = player;
  const [result, setResult] = useState<Lyrics | null | "error">();
  const [attempt, retry] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const drag = useLyricsDrag(() => setFollow(false));

  useEffect(() => {
    if (!title || !artist) return;
    const controller = new AbortController();
    setResult(undefined);
    const timer = setTimeout(() => {
      lookup({ title, artist, album, duration }, controller.signal)
        .then(value => { if (!controller.signal.aborted) setResult(value); })
        .catch(() => { if (!controller.signal.aborted) setResult("error"); });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [title, artist, album, duration, attempt]);

  const lines = result && result !== "error" ? result.lines : [];
  let active = -1;
  while (active + 1 < lines.length && lines[active + 1].time <= time) active++;
  useEffect(() => {
    const box = list.current;
    const line = box?.firstElementChild?.children[active] as HTMLElement | undefined;
    if (follow && box && line) box.scrollTop = line.offsetTop + (line.offsetHeight - box.clientHeight) / 2;
  }, [active, follow, result]);

  if (!title || !artist) return <p><Loader label="Waiting for the track title and artist…" /></p>;
  if (result === undefined) return <Loader label="Finding lyrics…" />;
  if (result === "error") return <p>Couldn’t reach LRCLIB. <button className="action" onClick={() => retry(n => n + 1)}>Retry</button></p>;
  if (!result) return <p>No matching lyrics on LRCLIB.</p>;
  if (result.instrumental) return <p>Instrumental</p>;
  return <section className="song-lyrics" aria-label="Lyrics">
    <div ref={list} {...drag} className="song-lines" tabIndex={0} onWheel={() => setFollow(false)} onTouchStart={() => setFollow(false)}
      onKeyDown={event => { if (["PageUp", "PageDown", "ArrowUp", "ArrowDown"].includes(event.key)) setFollow(false); }}>
      <div className="song-content">
        {lines.length ? lines.map((line, i) => <button key={i} aria-current={i === active ? "true" : undefined}
          disabled={!player.seek || !duration} onClick={() => { seek(line.time); setFollow(true); }}>{line.text || "♪"}</button>)
          : <p>{result.plain}</p>}
      </div>
    </div>
    <footer>Lyrics from LRCLIB{!follow && !!lines.length && <button className="action" onClick={() => setFollow(true)}>Follow playback</button>}</footer>
  </section>;
}
