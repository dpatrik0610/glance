import { useTimers } from "./TimerProvider";
import { clockText } from "./schedule";
import { useNow } from "./useNow";
import { createContext, useContext, useState, type ReactNode } from "react";
import { elapsed, emptyWatch, formatTime, restoreWatch, updateWatch, type Stopwatch } from "./stopwatch";

const key = "glance.stopwatch.v1";

function load() {
  try {
    return restoreWatch(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return emptyWatch;
  }
}

const WatchContext = createContext<{
  watch: Stopwatch;
  saved: boolean;
  act: (action: Parameters<typeof updateWatch>[1]) => void;
} | null>(null);

export function WatchProvider({ children }: { children: ReactNode }) {
  const [watch, setWatch] = useState(load);
  const [saved, setSaved] = useState(true);

  function act(action: Parameters<typeof updateWatch>[1]) {
    const next = updateWatch(watch, action, Date.now());
    setWatch(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }

  return <WatchContext value={{ watch, saved, act }}>{children}</WatchContext>;
}

export function useWatch() {
  return useContext(WatchContext)!;
}

export function Reading({ compact = false }: { compact?: boolean }) {
  const { watch } = useWatch();
  const { deadline } = useTimers();
  const end = compact ? deadline : null;
  const now = useNow(end ?? watch.started, compact ? 1000 : 100);
  if (compact && end === null && watch.started === null) return null;
  return <span role="timer" className={compact ? "timer-badge" : "watch-time"}>
    {end !== null ? clockText(end - now) : formatTime(elapsed(watch, now), !compact)}
  </span>;
}
