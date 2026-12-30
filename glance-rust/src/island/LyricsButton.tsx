import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { Icon } from "../Icon";
import { resist } from "../motion/resistance";

const detachDistance = 54;

export function LyricsButton({ active, toggle }: { active: boolean; toggle: () => void }) {
  const start = useRef<{ id: number; x: number; y: number }>(undefined);
  const dragged = useRef(false);
  const [failed, setFailed] = useState(false);

  function detach() {
    setFailed(false);
    void invoke("island_lyrics").catch(() => setFailed(true));
  }

  return <button className="lyrics-pull" aria-label="Lyrics" aria-pressed={active}
    aria-keyshortcuts="Shift+Enter"
    title={failed ? "Couldn’t open lyrics. Drag to retry." :
      (active ? "Hide lyrics" : "Find lyrics on LRCLIB") + " · Drag out or press Shift+Enter to pop out"}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      dragged.current = false;
      start.current = { id: event.pointerId, x: event.screenX, y: event.screenY };
    }}
    onPointerMove={event => {
      const origin = start.current;
      if (origin?.id !== event.pointerId) return;
      const x = event.screenX - origin.x;
      const y = event.screenY - origin.y;
      const distance = Math.hypot(x, y);
      if (distance < 5 && !dragged.current) return;
      dragged.current = true;
      const scale = distance ? resist(distance, 50) / distance : 0;
      event.currentTarget.style.translate = `${x * scale}px ${y * scale}px`;
      event.currentTarget.dataset.pull = distance >= detachDistance ? "ready" : "dragging";
    }}
    onPointerUp={event => {
      const origin = start.current;
      if (origin?.id !== event.pointerId) return;
      if (Math.hypot(event.screenX - origin.x, event.screenY - origin.y) >= detachDistance) {
        dragged.current = true;
        detach();
      }
    }}
    onLostPointerCapture={event => {
      if (start.current?.id !== event.pointerId) return;
      start.current = undefined;
      delete event.currentTarget.dataset.pull;
      event.currentTarget.style.removeProperty("translate");
    }}
    onClick={event => {
      if (event.detail && dragged.current) return;
      if (event.shiftKey) detach();
      else toggle();
    }}>
    <Icon name="lyrics" />
    {failed && <span role="alert">Couldn’t open lyrics</span>}
  </button>;
}
