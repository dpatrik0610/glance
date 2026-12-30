import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { usePages } from "../layout/PageSettings";
import { type Action, type Schedule, nextDeadline } from "./schedule";

type AlertTarget = "timer" | "bills" | "system" | "disk" | "cloudflare" | "cloudflare-zones" | "cloudflare-storage" | "settings";

const TimerContext = createContext<{
  schedule: Schedule | null;
  deadline: number | null;
  error: string;
  send: (action: Action) => void;
} | null>(null);

export function useTimers() {
  return useContext(TimerContext)!;
}

export function TimerProvider({ children, onOpen }: { children: ReactNode; onOpen: (target: AlertTarget) => void }) {
  const pages = usePages();
  const enabled = pages.enabled("timer");
  const bills = pages.enabled("money-bills");
  useEffect(() => {
    if (isTauri()) void invoke("bill_reminders", { enabled: bills }).catch(console.error);
  }, [bills]);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [error, setError] = useState("");
  const open = useEffectEvent((target: AlertTarget) => {
    if (target === "bills" ? bills : target !== "timer" || enabled) onOpen(target);
  });

  const pending = useRef(Promise.resolve());
  function send(action: Action) {
    // A length edit committed on blur must reach Rust before the Start click.
    pending.current = pending.current.then(() => invoke<void>("timer_action", { action }))
      .catch(e => setError(String(e)));
  }

  useEffect(() => {
    if (!isTauri()) {
      setError("Open Glance on the desktop to use countdowns and Pomodoro.");
      return;
    }
    let disposed = false;
    async function checkOpen() {
      const target = await invoke<AlertTarget | null>("timer_open");
      if (target) open(target);
    }
    const listeners = [
      listen<Schedule>("timer-state", ({ payload }) => {
        setSchedule(payload);
        setError("");
      }),
      listen<string>("timer-error", ({ payload }) => setError(payload)),
      listen("timer-open", () => void checkOpen().catch(console.error)),
    ];
    void Promise.all(listeners).then(() => {
      if (disposed) return;
      send({ type: "sync", enabled });
      return checkOpen();
    }).catch(e => setError(String(e)));
    return () => {
      disposed = true;
      for (const listener of listeners) void listener.then(stop => stop()).catch(console.error);
    };
  }, [enabled]);

  const deadline = schedule && nextDeadline(schedule);
  return <TimerContext value={{ schedule, deadline, error, send }}>{children}</TimerContext>;
}
