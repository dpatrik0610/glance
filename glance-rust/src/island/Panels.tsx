import { Loader } from "../components/Loader";
import { isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { LyricsButton } from "./LyricsButton";
import { Icon } from "../Icon";
import { ScreenPicker } from "../color/ScreenPicker";
import { ColorWheel } from "../components/ColorWheel";
import { hexToHsv, hsvToHex } from "../components/color";
import { CopyFeedback, copyText } from "../components/CopyFeedback";
import { Spark } from "../components/Spark";
import { LyricsView } from "../music/LyricsView";
import { usePlaybackTime } from "../music/usePlaybackTime";
import type { usePlayers } from "../music/usePlayers";
import { formatMbps } from "../network/speed";
import { stages, type useSpeedTest } from "../network/useSpeedTest";
import { bytes, percent, uptime } from "../system/format";
import type { Stats } from "./useIsland";

type Readings = {
  history: Stats[];
  stats?: Stats;
};

export function NetworkPanel({ history, stats, speed, start }: Readings & ReturnType<typeof useSpeedTest>) {
  const current = stages.find(item => item.id === speed.stage);
  return <div className="island-network">
    {(["down", "up"] as const).map(key => {
      const down = key === "down";
      const rates = history.map(sample => sample[key]);
      return <div key={key} className="island-rate">
        <span>{down ? "Download" : "Upload"} <strong>{bytes(stats?.[key], true)}</strong></span>
        <Spark values={rates} color={down ? "var(--accent)" : "var(--success)"} format={n => bytes(n, true)} />
      </div>;
    })}
    <div className="island-test">
      <button disabled={!!current || !isTauri()} onClick={start} title={speed.note}>
        {current ? <Loader label={current.label + "…"} /> : speed.stage === "failed" ? "Retry" : "Speed test"}
      </button>
      {speed.stage === "idle" || speed.stage === "failed" ?
        <span role="status" title={speed.note}>{speed.note}</span> :
        stages.map(({ id, icon, label, color }) => {
          const value = speed[id] ?? (current?.id === id ? speed.live : null);
          return <span key={id} title={label}><b style={{ color }}>{icon}</b> {value == null ? "—" :
            id === "ping" ? Math.round(value) + " ms" : formatMbps(value) + " Mbps"}</span>;
        })}
    </div>
  </div>;
}

export function StatsPanel({ metric, history, stats }: Readings & { metric: "cpu" | "memory" | "gpu" }) {
  if (!stats) return <span><Loader label="Waiting for readings…" /></span>;
  const values = history.map(sample => sample[metric]);
  return <>
    <div className="island-reading">
      {{ cpu: "Processor", gpu: "Graphics", memory: "Memory" }[metric]}
      <strong>{percent(stats[metric], 1)}</strong>
      {metric === "cpu" && <span>{stats.logicalProcessors} threads
        {stats.uptimeSeconds != null && " · Up " + uptime(stats.uptimeSeconds)}</span>}
      {metric === "gpu" && stats.dedicatedGpuBytes != null && <span>{bytes(stats.dedicatedGpuBytes)} dedicated in use</span>}
      {metric === "memory" && <span>{bytes(stats.availableBytes)} available of {bytes(stats.totalBytes)}</span>}
    </div>
    {values.some(n => n != null) ?
      <Spark values={values} color="var(--accent)" format={n => percent(n, 1)} /> :
      <span>{values.length < 3 ? <Loader label="Sampling…" /> : "Usage unavailable"}</span>}
  </>;
}

type Media = ReturnType<typeof usePlayers>;

export function IslandLyrics({ player, control }: Pick<Media, "player" | "control">) {
  const time = usePlaybackTime(player, true);
  return <LyricsView key={JSON.stringify([player.id, player.title, player.artist, player.album])}
    player={player} time={time} seek={at => control({ seek: Math.min(at, player.duration) })} />;
}

export function MusicPanel({ player, control, error, retry }: Media) {
  const [lyrics, showLyrics] = useState(false);
  if (!player) return <>{error || "Play something to see it here."}{error && <button onClick={retry}>Retry</button>}</>;
  const toggle = player.playing ? "pause" : "play";
  return <>
    {lyrics ? <div className="island-lyrics"><IslandLyrics player={player} control={control} /></div> : <>
      {player.cover ? <img src={player.cover} alt="" /> : <Icon name="music" />}
      <div className="island-track"><strong>{player.title || player.source}</strong>
        <span>{error || player.artist || player.source}</span></div>
    </>}
    <LyricsButton active={lyrics} toggle={() => showLyrics(!lyrics)} />
    <button disabled={!player.previous} aria-label="Previous track" onClick={() => control("previous")}><Icon name="previous" /></button>
    <button className="island-play" disabled={!player.toggle} aria-label={player.playing ? "Pause" : "Play"}
      onClick={() => control(toggle)}><Icon name={toggle} /></button>
    <button disabled={!player.next} aria-label="Next track" onClick={() => control("next")}><Icon name="next" /></button>
  </>;
}

export function ColorPanel({ onPicking }: { onPicking: (active: boolean) => void }) {
  const [color, setColor] = useState(() => hexToHsv("#FF995E"));
  const [status, setStatus] = useState("");
  const hex = hsvToHex(color).toUpperCase();
  return <>
    <ColorWheel color={color} onChange={setColor} />
    <div className="island-actions">
      <ScreenPicker onPicking={onPicking} apply={value => { setColor(hexToHsv(value)); setStatus(""); }} setStatus={setStatus} />
      <button onClick={() => void copyText(hex)}><Icon name="copy" />Copy hex</button>
      {status && <small role="status">{status}</small>}
    </div>
    <CopyFeedback />
  </>;
}
