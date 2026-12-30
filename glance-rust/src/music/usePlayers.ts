import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { updatePlayers, type Action, type Player, type Update } from "./player";

export function usePlayers(enabled = true) {
  const key = useRef("");
  const [players, setPlayers] = useState<Player[]>([]);
  const [picked, pick] = useState<number>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setPlayers([]);
      return;
    }
    const token = key.current = crypto.randomUUID();
    let current: Player[] = [];
    setPlayers([]);
    pick(undefined);
    setLoading(true);
    setError("");
    function receive(event: Update) {
      if (key.current !== token) return;
      if (event.kind === "error") setError(event.message);
      if (event.kind === "sessions" || event.kind === "error") setLoading(false);
      if (event.kind === "playback" && event.playing && !current.find(p => p.id === event.id)?.playing) pick(event.id);
      if (event.kind === "sessions") pick(id => id && event.ids.includes(id) ? id : undefined);
      current = updatePlayers(current, event, Date.now());
      setPlayers(current);
    }
    if (!isTauri()) {
      receive({ kind: "error", message: "Open Glance on Windows to connect to media players." });
      return;
    }
    const updates = new Channel<Update>(receive);
    invoke("media_watch", { key: token, updates }).catch(() =>
      receive({ kind: "error", message: "Couldn’t connect to Windows media controls." }));
    return () => {
      key.current = "";
      void invoke("media_stop", { key: token }).catch(() => {});
    };
  }, [attempt, enabled]);

  const player = players.find(p => p.id === picked) ?? players.find(p => p.playing) ?? players[0];
  function control(action: Action) {
    setError("");
    invoke("media_control", { key: key.current, id: player.id, action }).catch(reason => setError(String(reason)));
  }
  return { players, player, pick, loading, control, error, retry: () => retry(n => n + 1) };
}
