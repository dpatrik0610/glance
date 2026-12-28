import { useEffect, useEffectEvent, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { captureUsage } from "../analysis/usageStore";
import { recordUsage, type HistorySample } from "./usageHistory";

export interface Snapshot {
  cpuPercent: number | null;
  availableBytes: number | null;
  totalBytes: number | null;
  logicalProcessors: number | null;
  uptimeSeconds: number;
  temperatures?: {
    cpuCelsius: number | null;
    gpuCelsius: number | null;
    memoryCelsius: number | null;
    storageCelsius: number | null;
  };
  performance: {
    gpuPercent: number | null;
    dedicatedGpuBytes: number | null;
    diskReadBytesPerSecond: number | null;
    diskWriteBytesPerSecond: number | null;
  };
  adapters: { id: number; name: string; receivedBytesPerSecond: number | null; sentBytesPerSecond: number | null }[] | null;
  volumes: { drive: string; totalBytes: number; freeBytes: number; removable: boolean }[] | null;
  processes: ProcessGroup[] | null;
}

export interface ProcessGroup {
  name: string;
  count: number;
  workingSetBytes: number;
  privateBytes: number;
  cpuPercent: number | null;
  gpuPercent: number | null;
  ioBytesPerSecond: number | null;
  readBytesPerSecond: number | null;
  writeBytesPerSecond: number | null;
  networkEndpoints: number | null;
}

export function useSystem(includeEndpoints: boolean) {
  const [readings, setReadings] = useState<{ current?: Snapshot; history: HistorySample[] }>({ history: [] });
  const [failed, setFailed] = useState(false);
  const shouldReadEndpoints = useEffectEvent(() => includeEndpoints);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let visible = false;
    let busy = false;
    let visibilityVersion = 0;
    let reset = true;
    let timer: number | undefined;
    let unsubscribe: (() => void) | undefined;

    async function sample() {
      if (busy || disposed || !visible) return;
      busy = true;
      const version = visibilityVersion;
      const newSegment = reset;
      try {
        const next = await invoke<Snapshot>("system_snapshot", { reset, includeEndpoints: shouldReadEndpoints() });
        if (disposed || !visible || version !== visibilityVersion) return;
        const sampledAt = performance.now();
        // Wait for delta-based CPU, GPU and I/O counters after visibility changes.
        if (!newSegment) captureUsage(next, Date.now());
        reset = false;
        setFailed(false);
        setReadings(previous => ({
          current: next,
          history: recordUsage(previous.history, next, sampledAt, newSegment),
        }));
      } catch {
        if (!disposed && visible && version === visibilityVersion) {
          reset = true;
          setFailed(true);
        }
      } finally {
        busy = false;
        if (!disposed && visible) timer = window.setTimeout(sample, 1000);
      }
    }

    function update(shown: boolean) {
      if (disposed || visible === shown) return;
      visible = shown;
      visibilityVersion++;
      reset = true;
      window.clearTimeout(timer);
      if (shown) void sample();
    }

    async function connect() {
      let received = false;
      const stop = await listen<boolean>("glance-visibility", ({ payload }) => {
        received = true;
        update(payload);
      });
      if (disposed) return stop();
      unsubscribe = stop;
      const win = getCurrentWindow();
      const [shown, minimized] = await Promise.all([win.isVisible(), win.isMinimized()]);
      if (!received) update(shown && !minimized);
    }

    void connect().catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unsubscribe?.();
    };
  }, []);

  return { ...readings, failed };
}
