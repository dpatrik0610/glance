import { useEffect, useState } from "react";
import { position, type Player } from "./player";

export function usePlaybackTime(p: Player, lyrics: boolean, preview?: number) {
  const [, tick] = useState(0);
  const time = preview ?? position(p);
  const running = p.playing && time < p.duration && preview === undefined;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick(n => n + 1), lyrics ? 250 : 500);
    return () => clearInterval(timer);
  }, [running, lyrics]);
  return time;
}
