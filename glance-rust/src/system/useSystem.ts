import { useEffect, useEffectEvent, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { captureUsage } from "../analysis/usageStore";
import { useGeneral } from "../settings/GeneralSettings";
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
  adapters: { id: number; name: string; receivedBytes: number; sentBytes: number; receivedBytesPerSecond: number | null; sentBytesPerSecond: number | null }[] | null;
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

export function useSystem(includeEndpoints: boolean, historyEnabled: boolean) {
  const { refreshMs, keepHistory } = useGeneral();
  const storeUsage = keepHistory && historyEnabled;
  const [readings, setReadings] = useState<{ current?: Snapshot; history: HistorySample[] }>({ history: [] });
  const [windowVisible, setWindowVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const sampling = useEffectEvent(() => ({ includeEndpoints, includeProcesses: includeEndpoints || storeUsage }));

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
        const options = sampling();
        const next = await invoke<Snapshot>("system_snapshot", { reset, ...options });
        if (disposed || !visible || version !== visibilityVersion) return;
        const sampledAt = performance.now();
        // Wait for delta-based CPU, GPU and I/O counters after visibility changes.
        if (storeUsage && !newSegment) captureUsage(next, Date.now());
        reset = false;
        setFailed(false);
        setReadings(previous => ({
          current: next,
          history: options.includeProcesses ? recordUsage(previous.history, next, sampledAt, newSegment, refreshMs) : [],
        }));
      } catch {
        if (!disposed && visible && version === visibilityVersion) {
          reset = true;
          setFailed(true);
        }
      } finally {
        busy = false;
        if (!disposed && visible) timer = window.setTimeout(sample, refreshMs);
      }
    }

    function update(shown: boolean) {
      if (disposed || visible === shown) return;
      visible = shown;
      setWindowVisible(shown);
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
  }, [storeUsage, refreshMs]);

  return { ...readings, failed, windowVisible };
}
