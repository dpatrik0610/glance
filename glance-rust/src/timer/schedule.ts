import { formatTime } from "./stopwatch";

export interface Clock {
  ends: number | null;
  left: number;
}

export interface Timer {
  id: string;
  name: string;
  length: number;
  clock: Clock;
}

export type Phase = "work" | "short" | "long";
export type Setting = Phase | "every";

export interface Pomodoro extends Record<Setting, number> {
  done: number;
  phase: Phase | null;
  clock: Clock;
}

export interface Schedule {
  timers: Timer[];
  pomo: Pomodoro;
}

export type Action =
  | { type: "sync"; enabled: boolean }
  | { type: "add" | "delete" | "toggle" | "reset"; id: string }
  | { type: "rename"; id: string; name: string }
  | { type: "length"; id: string; length: number }
  | { type: "startPause" | "skip" | "stop" }
  | { type: "configure"; field: Setting; value: number };

export function parseDuration(text: string) {
  const value = text.trim();
  if (!/^\d+(:\d+){0,2}$/.test(value)) return null;
  const parts = value.split(":").map(Number);
  const seconds = parts.length === 1 ? parts[0] * 60 : parts.reduce((sum, n) => sum * 60 + n);
  return seconds > 0 && seconds <= 8e12 ? seconds * 1000 : null;
}

export function parseSetting(field: Setting, text: string) {
  const raw = text.trim().replace(",", ".");
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(raw)) return null;
  const n = Number(raw);
  if (field === "every") return Number.isInteger(n) && n > 0 && n < 100 ? n : null;
  return n > 0 && n <= 600 ? Math.max(1000, Math.round(n * 60000)) : null;
}

export function clockText(ms: number) {
  return formatTime(Math.ceil(Math.max(0, ms) / 1000) * 1000, false);
}

export function nextDeadline({ timers, pomo }: Schedule) {
  return timers.reduce((next, { clock }) =>
    clock.ends !== null && (next === null || clock.ends < next) ? clock.ends : next, pomo.clock.ends);
}
