import { useEffect, useLayoutEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";

export function useNow(timestamp: number | null, period: number, snapshot?: object | null) {
  const [now, setNow] = useState(Date.now);
  const active = timestamp !== null;
  useLayoutEffect(() => {
    if (active) setNow(Date.now());
  }, [timestamp, snapshot, active]);
  useEffect(() => {
    if (!active) return;
    let interval: number;
    let shown = true;
    function refresh() {
      window.clearInterval(interval);
      if (!shown || document.hidden) return;
      setNow(Date.now());
      interval = window.setInterval(() => setNow(Date.now()), period);
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    const listener = isTauri() && listen<boolean>("glance-visibility", ({ payload }) => {
      shown = payload;
      refresh();
    });
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      if (listener) void listener.then(stop => stop()).catch(console.error);
    };
  }, [active, period]);
  return now;
}
