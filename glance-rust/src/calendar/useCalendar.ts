import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { clock, shift, type Calendar } from "./model";

export const calendarVisibilityKey = "glance.calendar.visibility";
function preferences(): Record<string, boolean> {
  try {
    const data = JSON.parse(localStorage.getItem(calendarVisibilityKey) || "{}");
    if (data && typeof data === "object" && !Array.isArray(data) && Object.values(data).every(v => typeof v === "boolean")) return data;
  } catch { /* Use Google defaults. */ }
  return {};
}

export function useCalendar(days: Date[], enabled = true) {
  const [connected, setConnected] = useState(false);
  const [visibility, setVisibility] = useState(preferences);
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [revision, refresh] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let active = true;
    void invoke<boolean>("calendar", { action: { kind: "status" } })
      .then(value => { if (active) setConnected(value); }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !connected) return;
    let active = true;
    const timer = setTimeout(async () => {
      setError("");
      setStatus("Syncing…");
      try {
        const action = { kind: "sync", start: days[0].toISOString(), end: shift(days[0], days.length).toISOString(), visibility };
        const result = await invoke<Calendar[]>("calendar", { action });
        if (active) {
          setCalendars(result);
          setStatus("Synced " + clock(new Date()));
        }
      } catch (e) {
        if (active) { setError(String(e)); setStatus(""); }
      }
    }, 140);
    return () => { active = false; clearTimeout(timer); };
  }, [enabled, connected, days, revision, visibility]);

  return { connected, setConnected, visibility, setVisibility, calendars, setCalendars, refresh,
    status, setStatus, error, setError };
}
