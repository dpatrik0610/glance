export interface Stopwatch {
  accumulated: number;
  started: number | null;
  laps: number[];
}

export const emptyWatch: Stopwatch = { accumulated: 0, started: null, laps: [] };

export function elapsed(watch: Stopwatch, now: number) {
  const running = watch.started === null ? 0 : Math.max(0, now - watch.started);
  return Math.max(watch.accumulated + running, watch.laps[watch.laps.length - 1] ?? 0);
}

export function updateWatch(watch: Stopwatch, action: "toggle" | "lap" | "reset", now: number): Stopwatch {
  if (action === "reset") return emptyWatch;
  if (action === "lap") {
    return watch.started === null ? watch : { ...watch, laps: [...watch.laps, elapsed(watch, now)] };
  }
  return watch.started === null
    ? { ...watch, started: now }
    : { ...watch, accumulated: elapsed(watch, now), started: null };
}

export function formatTime(ms: number, tenths = true) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (hours ? hours + ":" : "") + pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60)
    + (tenths ? "." + Math.floor(ms / 100) % 10 : "");
}

export function restoreWatch(value: unknown): Stopwatch {
  if (!value || typeof value !== "object") return emptyWatch;
  const { accumulated, started, laps } = value as Stopwatch;
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!valid(accumulated) || (started !== null && !valid(started)) || !Array.isArray(laps)
    || !laps.every((n, i) => valid(n) && (!i || n >= laps[i - 1]))
    || (started === null && accumulated < (laps[laps.length - 1] ?? 0))) return emptyWatch;
  return { accumulated, started, laps };
}
