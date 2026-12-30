import { Loader } from "../components/Loader";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { Icon } from "../Icon";
import { usePlayers } from "../music/usePlayers";
import { useThemes } from "../themes/useThemes";
import { IslandLyrics } from "./Panels";

function close() {
  void getCurrentWindow().close();
}

export function LyricsWindow({ theme }: { theme: string }) {
  useThemes(theme);
  const { player, control, loading, error, retry } = usePlayers();
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);

  return <main className="lyrics-window" aria-label="Floating lyrics">
    <header data-tauri-drag-region>
      {player?.cover ? <img src={player.cover} alt="" /> : <Icon name="music" />}
      <div className="island-track">
        <strong>{player?.title || player?.source || "Lyrics"}</strong>
        <span>{player?.artist || player?.source}</span>
      </div>
      <button aria-label="Close lyrics" title="Close (Esc)" onClick={close}><Icon name="close" /></button>
    </header>
    {player ? <IslandLyrics player={player} control={control} /> :
      <p>{error || (loading ? <Loader label="Connecting…" /> : "Play a song to see lyrics.")}
        {error && <button className="action" onClick={retry}>Retry</button>}</p>}
  </main>;
}
