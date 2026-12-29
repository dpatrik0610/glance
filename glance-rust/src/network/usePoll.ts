import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent } from "react";

export function usePoll<T>(command: string, interval: number, receive: (result: T | null) => void) {
  const publish = useEffectEvent(receive);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let busy = false;
    async function read() {
      if (busy) return;
      busy = true;
      const result = await invoke<T>(command).catch(() => null);
      busy = false;
      if (active) publish(result);
    }
    void read();
    const timer = window.setInterval(read, interval);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [command, interval]);
}
