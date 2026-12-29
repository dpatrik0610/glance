import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";

export function useExplorer(enabled: boolean, showCli: () => void) {
  const [folders, setFolders] = useState<string[]>([]);
  const receive = useEffectEvent((paths: string[]) => {
    if (!paths.length || !enabled) return;
    setFolders(current => [...current, ...paths]);
    showCli();
  });

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    async function drain() {
      const paths = await invoke<string[]>("terminal_requests");
      if (!disposed) receive(paths);
    }

    async function connect() {
      const stop = await listen("glance-cli", () => void drain().catch(console.error));
      if (disposed) return stop();
      unsubscribe = stop;
      await drain();
    }

    void connect().catch(console.error);
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  return { folders, consumed: (count: number) => setFolders(current => current.slice(count)) };
}
