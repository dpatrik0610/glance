import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";

export interface TerminalRequest {
  directory: string;
  command?: string;
  scriptId?: string;
  name?: string;
}

export type OpenTerminal = (request: TerminalRequest) => void;

export function useExplorer(enabled: boolean, showCli: () => void) {
  const [folders, setFolders] = useState<TerminalRequest[]>([]);
  const receive = useEffectEvent((paths: string[]) => {
    if (!paths.length || !enabled) return;
    setFolders(current => [...current, ...paths.map(directory => ({ directory }))]);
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

  const open: OpenTerminal = request => {
    if (!enabled) return;
    setFolders(current => [...current, request]);
    showCli();
  };

  return { open, folders, consumed: (count: number) => setFolders(current => current.slice(count)) };
}
