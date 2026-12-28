import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

export interface StartupItem {
  id: string;
  name: string;
  command: string;
  kind: "registry" | "folder" | "task" | "service";
  where: string;
  source: string;
  whereText: string;
  kindText: string;
  enabled: boolean;
  windows: boolean;
  running: boolean;
  missing: boolean;
  canToggle: boolean;
  canStop: boolean;
  file: string | null;
}

export type StartupAction = "enable" | "disable" | "stop" | "source" | "file";

// The native action ID changes whenever a switch changes state.
export function rowKey(item: StartupItem) {
  return JSON.stringify([item.kind, item.where, item.name]);
}

export function useStartup() {
  const [items, setItems] = useState<StartupItem[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const loadedAt = useRef(0);

  const run = useCallback(async (request?: { id: string; action: StartupAction }) => {
    if (pending.current) return;
    if (!isTauri()) {
      setError("Open the desktop app to view startup entries.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (request) {
        await invoke("startup_action", request);
        if (request.action === "file" || request.action === "source") return;
      }
      const entries = await invoke<StartupItem[]>("startup_list");
      loadedAt.current = Date.now();
      setItems(previous => {
        if (!request || !previous) return entries;
        // Keep a switch under the pointer until the next explicit refresh.
        const remaining = new Map(entries.map(item => [rowKey(item), item]));
        const ordered: StartupItem[] = [];
        for (const item of previous) {
          const key = rowKey(item);
          const current = remaining.get(key);
          if (current) ordered.push(current);
          remaining.delete(key);
        }
        return ordered.concat([...remaining.values()]);
      });
    } catch (reason) {
      loadedAt.current = 0;
      setError(String(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (Date.now() - loadedAt.current > 30_000) void run();
    function refresh(event: KeyboardEvent) {
      if (event.key !== "F5" || event.ctrlKey || event.shiftKey || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (!event.repeat) void run();
    }
    window.addEventListener("keydown", refresh);
    return () => window.removeEventListener("keydown", refresh);
  }, [run]);

  return { items, busy, error, run };
}
