import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { Loader } from "../components/Loader";
import { Page } from "../layout/Page";
import { LyricsView } from "./LyricsView";
import { clock, type Action, type Player } from "./player";
import { usePlayers } from "./usePlayers";
import { usePlaybackTime } from "./usePlaybackTime";
import "./music.css";

function Record() {
  return <div className="song-record" aria-hidden="true"><Icon name="music" /></div>;
}

function Range({ label, max, value, disabled, commit, preview }: {
  label: string; max: number; value: number; disabled?: boolean;
  commit: (value: number) => void; preview?: (value?: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  const current = draft ?? value;
  function reset() { setDraft(undefined); preview?.(undefined); }
  return <input type="range" min={0} max={max} step={preview ? 1 : 0.01} aria-label={label}
    aria-valuetext={preview ? clock(current) : Math.round(current * 100) + "%"} disabled={disabled}
    value={current} style={{ backgroundSize: (100 * current / max) + "% 100%" }}
    onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
    onInput={event => {
      const n = event.currentTarget.valueAsNumber;
      if (event.currentTarget.matches(":active")) { setDraft(n); preview?.(n); }
      else commit(n);
    }}
    onPointerUp={event => { if (draft !== undefined) commit(event.currentTarget.valueAsNumber); reset(); }}
    onPointerCancel={reset} onBlur={reset} />;
}

function Deck({ player: p, control }: { player: Player; control: (action: Action) => void }) {
  const [lyrics, showLyrics] = useState(false);
  const [preview, setPreview] = useState<number>();
  const [broken, setBroken] = useState<string>();
  const previousVolume = useRef(0.5);
  const track = JSON.stringify([p.title, p.artist, p.album]);
  const time = usePlaybackTime(p, lyrics, preview);
  useEffect(() => { setPreview(undefined); }, [track]);

  function seek(at: number) { control({ seek: Math.max(0, Math.min(at, p.duration)) }); }
  const play = p.playing ? "Pause" : "Play";
  const repeat = ["Repeat off", "Repeat one", "Repeat all"][p.repeat ?? 0];
  return <div className="song-deck">
    <div className="song-sleeve">
      {lyrics ? <LyricsView key={track} player={p} time={time} seek={seek} />
        : p.cover && broken !== p.cover ? <img key={track} src={p.cover} alt="" onError={() => setBroken(p.cover!)} />
        : <Record />}
    </div>
    <div className="song-info">
      <div className="song-title" key={track} aria-live="polite">
        <h2 title={p.title}>{p.title || p.source}</h2>
        {p.artist && <p>{p.artist}</p>}
        {p.album && p.album !== p.title && <small>{p.album}</small>}
      </div>
      {p.duration > 0 && <div className="song-progress" title={!p.seek ? p.source + " doesn’t allow seeking" : undefined}>
        <Range key={track} label="Playback position" value={time} max={p.duration} disabled={!p.seek} preview={setPreview} commit={seek} />
        <div><span>{clock(time)}</span><span>{clock(p.duration)}</span></div>
      </div>}
      <div className="song-controls">
        {p.shuffle !== null && <button title="Shuffle" aria-label="Shuffle" aria-pressed={p.shuffle} onClick={() => control("shuffle")}><Icon name="shuffle" /></button>}
        <button title="Previous track" aria-label="Previous track" disabled={!p.previous} onClick={() => control("previous")}><Icon name="previous" /></button>
        {p.seek && p.duration > 0 && <button title="Back 10 seconds" aria-label="Back 10 seconds" onClick={() => seek(time - 10)}>−10</button>}
        <button className="song-play" title={play} aria-label={play} disabled={!p.toggle} onClick={() => control(p.playing ? "pause" : "play")}><Icon name={p.playing ? "pause" : "play"} /></button>
        {p.seek && p.duration > 0 && <button title="Forward 10 seconds" aria-label="Forward 10 seconds" onClick={() => seek(time + 10)}>+10</button>}
        <button title="Next track" aria-label="Next track" disabled={!p.next} onClick={() => control("next")}><Icon name="next" /></button>
        {p.repeat !== null && <button title={repeat} aria-label={repeat} aria-pressed={!!p.repeat} onClick={() => control("repeat")}><Icon name="repeat" />{p.repeat === 1 && <sup>1</sup>}</button>}
      </div>
      <div className="song-options">
        {p.volume !== null && <div title={"Volume for all of " + p.source}>
          <button aria-label={(p.volume ? "Mute " : "Unmute ") + p.source} onClick={() => {
            if (p.volume) previousVolume.current = p.volume;
            control({ volume: p.volume ? 0 : previousVolume.current });
          }}><Icon name={p.volume ? "volume" : "muted"} /></button>
          <Range label={p.source + " volume"} value={p.volume} max={1} commit={volume => control({ volume })} />
          <small>{p.source}</small>
        </div>}
        <button className="song-lyrics-toggle" aria-pressed={lyrics} title="Look up title and artist on LRCLIB" onClick={() => showLyrics(!lyrics)}>
          <Icon name="notes" />Lyrics
        </button>
      </div>
    </div>
  </div>;
}

export default function MusicPage() {
  const { player, players, pick, loading, control, error, retry } = usePlayers();
  return <Page title="Now Playing">
    <div className="music">
      {error && <p role="alert">{error} <button className="action" onClick={retry}>Reconnect</button></p>}
      {loading ? <Loader label="Connecting to Windows…" /> : player ? <>
        <div className="song-sources" role="group" aria-label="Media sources">
          {players.map(p => <button key={p.id} title={p.title} onClick={() => pick(p.id)} aria-pressed={p.id === player.id}>
            <Icon name={p.playing ? "play" : "pause"} />{p.source}
            {players.some(other => other !== p && other.source === p.source) && <span>{p.title || p.id}</span>}
          </button>)}
        </div>
        <Deck key={player.id} player={player} control={control} />
      </> : !error && <div className="song-empty">
        <Record /><h2>Nothing playing</h2><p>Play something in Spotify, your browser, or another Windows player.</p>
      </div>}
    </div>
  </Page>;
}
