import { Channel, invoke } from "@tauri-apps/api/core";
import { useState } from "react";

export const stages = [
  { id: "ping", color: "#4cc37a", label: "Ping", icon: "◷" },
  { id: "down", color: "#5aa9ff", label: "Download", icon: "↓" },
  { id: "up", color: "#b07cff", label: "Upload", icon: "↑" },
] as const;

export interface Speed {
  stage: typeof stages[number]["id"] | "idle" | "done" | "failed";
  ping: number | null;
  jitter: number | null;
  down: number | null;
  up: number | null;
  live: number;
  downs: number[];
  ups: number[];
  note: string;
  server: string;
}

const initial: Speed = {
  stage: "idle", ping: null, jitter: null, down: null, up: null, live: 0,
  downs: [], ups: [], note: "Cloudflare · about 15 s", server: "",
};

export function useSpeedTest() {
  const [speed, setSpeed] = useState(initial);

  async function start() {
    setSpeed({ ...initial, stage: "ping", note: "Measuring latency…" });
    const progress = new Channel<Speed>(next => {
      if (next.stage === "done") {
        const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
        setSpeed({ ...next, note: next.note + " · tested " + time });
      } else setSpeed(next);
    });
    try {
      await invoke("network_speed_start", { progress });
    } catch (error) {
      progress.onmessage = () => {};
      setSpeed(previous => ({ ...previous, stage: "failed", note: String(error) }));
    }
  }

  return { speed, start };
}
