import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export type Schedule =
  | { kind: "manual" | "startup" }
  | { kind: "once"; at: number }
  | { kind: "daily" | "weekdays"; minute: number }
  | { kind: "repeat"; at: number; minutes: number; count: number };

const labels = {
  manual: "Manual", once: "Run once", repeat: "Repeat", daily: "Every day", weekdays: "Weekdays", startup: "Windows sign-in",
};

function clock(minute: number) {
  return [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function localDate(at: number) {
  const date = new Date(at * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function describe(schedule: Schedule, runs: number) {
  switch (schedule.kind) {
    case "once": return runs ? "Completed" : new Date(schedule.at * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
    case "weekdays": return "Mon–Fri · " + clock(schedule.minute);
    case "daily": return "Daily · " + clock(schedule.minute);
    case "repeat": return schedule.count && runs >= schedule.count ? "Completed"
      : "Every " + schedule.minutes + " min" + (schedule.count ? " · " + runs + "/" + schedule.count : "");
    default: return labels[schedule.kind];
  }
}

function StartupHint() {
  const [enabled, setEnabled] = useState<boolean>();
  useEffect(() => {
    void invoke<{ startup: boolean }>("registration_status").then(r => setEnabled(r.startup)).catch(() => setEnabled(false));
  }, []);
  return <p>{enabled ? "Runs when Glance starts with Windows." : "Enable Start with Windows in Settings to run at sign-in."}</p>;
}

export function ScheduleFields({ value, change }: { value: Schedule; change: (schedule: Schedule) => void }) {
  function choose(kind: Schedule["kind"]) {
    const at = Math.floor(Date.now() / 60000) * 60 + 300;
    if (kind === "once") change({ kind, at });
    else if (kind === "repeat") change({ kind, at, minutes: 60, count: 0 });
    else if (kind === "daily" || kind === "weekdays") change({ kind, minute: 540 });
    else change({ kind });
  }
  return <section className="script-schedule" aria-label="Automation">
    <div className="script-row">
      <label>Schedule
        <select value={value.kind} onChange={event => choose(event.target.value as Schedule["kind"])}>
          {Object.entries(labels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {"at" in value && <label>Start
        <input type="datetime-local" required value={value.at ? localDate(value.at) : ""}
          onChange={event => change({ ...value, at: Date.parse(event.target.value) / 1000 || 0 })} />
      </label>}
      {"minute" in value && <label>At
        <input type="time" required value={value.minute < 0 ? "" : clock(value.minute)}
          onChange={event => change({ ...value, minute: event.target.value ? event.target.valueAsNumber / 60000 : -1 })} />
      </label>}
      {value.kind === "repeat" && <>
        <label>Every <input type="number" min="1" max="525600" required value={value.minutes || ""}
          onChange={event => change({ ...value, minutes: Number(event.target.value) })} /> min</label>
        <label>Runs <input type="number" min="1" max="10000" placeholder="∞" value={value.count || ""}
          onChange={event => change({ ...value, count: Number(event.target.value) })} /></label>
      </>}
    </div>
    {value.kind === "startup" ? <StartupHint /> : <p>{value.kind === "manual"
      ? "Run on demand. Only run items you trust."
      : "Runs in the background while Glance is open or in the tray."}
      {value.kind === "repeat" && " Leave Runs empty to repeat indefinitely."}</p>}
  </section>;
}
