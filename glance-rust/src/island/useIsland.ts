import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { adapterRate } from "../system/usageHistory";
import type { Snapshot } from "../system/useSystem";

type Sample = Pick<Snapshot, "adapters" | "logicalProcessors" | "totalBytes" | "availableBytes"> & {
  cpu: number | null;
  memory: number | null;
  gpu: number | null;
  dedicatedGpuBytes: number | null;
  uptimeSeconds: number | null;
};
export type Stats = Omit<Sample, "adapters"> & { down: number | null; up: number | null };
type Mode = "strip" | "compact" | "expanded";

export function useLayout(mode: Mode, barWidth: number, hideFullscreen: boolean, overtoneEnabled: boolean) {
  const previous = useRef(mode);
  const [foreground, setForeground] = useState("normal");
  useEffect(() => {
    let disposed = false;
    let timer: number;
    let revision = 0;
    async function place() {
      const current = ++revision;
      clearTimeout(timer);
      try {
        const state = await invoke<string>("island_layout", { mode, barWidth, hideFullscreen, overtoneEnabled });
        if (!disposed && current === revision) setForeground(state);
      } catch (error) {
        console.error(error);
      }
      if (!disposed && current === revision) timer = window.setTimeout(place, 1000);
    }
    // Keep the larger native bounds until the CSS contraction finishes.
    const shrinking = previous.current !== mode && (previous.current === "expanded" || mode === "strip");
    previous.current = mode;
    if (shrinking && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      timer = window.setTimeout(place, 300);
    } else void place();
    const listener = overtoneEnabled ? listen("overtone-visibility", () => { if (!disposed) void place(); }) : undefined;
    return () => {
      disposed = true;
      clearTimeout(timer);
      void listener?.then(remove => remove()).catch(console.error);
    };
  }, [mode, barWidth, hideFullscreen, overtoneEnabled]);
  return foreground;
}

export function useStats(system: boolean, network: boolean) {
  const [stats, setStats] = useState<Stats[]>([]);
  useEffect(() => {
    if (!system && !network) {
      void invoke("island_stats", { system, network }).catch(console.error);
      setStats([]);
      return;
    }
    let active = true;
    let timer: number;
    let failures = 0;
    async function sample() {
      const data = await invoke<Sample>("island_stats", { system, network }).catch(() => undefined);
      if (!active) return;
      if (data) {
        failures = 0;
        const { adapters, ...metrics } = data;
        const down = adapterRate(adapters, "receivedBytesPerSecond");
        const up = adapterRate(adapters, "sentBytesPerSecond");
        setStats(previous => [...previous.slice(-59), { ...metrics, down, up }]);
      } else if (++failures === 3) setStats([]);
      timer = window.setTimeout(sample, 1000);
    }
    void sample();
    return () => { active = false; clearTimeout(timer); };
  }, [system, network]);
  const latest = stats[stats.length - 1];
  if (!latest) return { history: stats };
  // Bridge two missed readings in labels only. Charts keep the actual gaps.
  const display = { ...latest };
  for (const key of ["cpu", "gpu", "memory", "down", "up"] as const) {
    display[key] ??= stats[stats.length - 2]?.[key] ?? stats[stats.length - 3]?.[key] ?? null;
  }
  return { stats: display, history: stats };
}

