import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

export interface Snapshot {
  cpuPercent: number | null;
  availableBytes: number | null;
  totalBytes: number | null;
  logicalProcessors: number | null;
  uptimeSeconds: number;
  performance: {
    gpuPercent: number | null;
    dedicatedGpuBytes: number | null;
    diskReadBytesPerSecond: number | null;
    diskWriteBytesPerSecond: number | null;
  };
  adapters: { id: number; name: string; receivedBytesPerSecond: number | null; sentBytesPerSecond: number | null }[] | null;
  volumes: { drive: string; totalBytes: number; freeBytes: number }[] | null;
  processes: ProcessGroup[] | null;
}

export interface ProcessGroup {
  name: string;
  count: number;
  workingSetBytes: number;
  cpuPercent: number | null;
  ioBytesPerSecond: number | null;
}

export function useSystem(paused: boolean) {
  const [readings, setReadings] = useState<{ current?: Snapshot; history: { cpu: number | null; gpu: number | null }[] }>({ history: [] });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (paused || !isTauri()) return;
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
      try {
        const next = await invoke<Snapshot>("system_snapshot", { reset });
        if (disposed || !visible || version !== visibilityVersion) return;
        reset = false;
        setFailed(false);
        setReadings(previous => ({
          current: next,
          history: [...previous.history.slice(-59), { cpu: next.cpuPercent, gpu: next.performance.gpuPercent }],
        }));
      } catch {
        if (!disposed && visible && version === visibilityVersion) setFailed(true);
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
  }, [paused]);

  return { ...readings, failed };
}
