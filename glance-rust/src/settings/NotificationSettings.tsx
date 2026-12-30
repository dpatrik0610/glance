import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { temperature } from "../system/format";

const tones = ["Default", "Chimes", "Chord", "Ding", "Calendar", "Message", "Nudge", "Balloon"] as const;

interface Preferences {
  enabled: boolean;
  sound: boolean;
  volume: number;
  tone: typeof tones[number];
  cpu: number;
  gpu: number;
  memory: number;
  disk: number;
  cloudflare: Record<"deployments" | "errors" | "domains" | "storage", boolean>;
}

const cloudAlerts = [
  ["deployments", "Deployments", "Pages successes and failures, plus Worker updates."],
  ["errors", "Worker errors", "At least 5% errors across 20 or more requests in five minutes."],
  ["domains", "Domain changes", "New domains, removals and status changes."],
  ["storage", "Storage changes", "D1 databases, KV namespaces and R2 buckets added or removed. Checked every five minutes."],
] as const;

const limits = [
  ["cpu", "CPU temperature", 50, 110],
  ["gpu", "GPU temperature", 50, 110],
  ["memory", "Memory usage", 50, 100],
  ["disk", "Free disk space", 1, 50],
] as const;

export function NotificationSettings({ fahrenheit }: { fahrenheit: boolean }) {
  const [prefs, setPrefs] = useState<Preferences>();
  const [error, setError] = useState("");
  const request = useRef(0);

  useEffect(() => {
    let active = true;
    invoke<Preferences>("notifications").then(result => {
      if (active) setPrefs(result);
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, []);

  function save(next: Preferences) {
    const id = ++request.current;
    setPrefs(next);
    setError("");
    void invoke("notifications", { save: next }).catch(e => {
      if (id === request.current) setError("Could not save notification settings. " + String(e));
    });
  }

  return (
    <section id="settings-notifications" className="page-settings" tabIndex={-1}>
      <h2>Notifications</h2>
      {prefs && <>
        <label className="general-row">
          <span>System alerts<small className="details">Watch resource limits while Glance is running, including in the tray.</small></span>
          <input type="checkbox" role="switch" checked={prefs.enabled}
            onChange={event => save({ ...prefs, enabled: event.target.checked })} />
        </label>
        {prefs.enabled && limits.map(([key, label, min, max]) => {
          const value = prefs[key];
          const text = key === "cpu" || key === "gpu" ? temperature(value, fahrenheit) : value + "%";
          return <label className="general-row" key={key}>
            {label} {key === "disk" ? "≤" : "≥"}
            <input type="range" min={min} max={max} value={value} aria-label={label} aria-valuetext={text}
              onChange={event => save({ ...prefs, [key]: event.target.valueAsNumber })} />
            <span>{text}</span>
          </label>;
        })}
        <h3>Cloudflare</h3>
        <p className="details">Enabled alerts check your connected account every minute unless noted, including in the tray.</p>
        {cloudAlerts.map(([key, title, detail]) => (
          <label className="general-row" key={key}>
            <span>{title}<small className="details">{detail}</small></span>
            <input type="checkbox" role="switch" checked={prefs.cloudflare[key]}
              onChange={event => save({ ...prefs, cloudflare: { ...prefs.cloudflare, [key]: event.target.checked } })} />
          </label>
        ))}
        <h3>Delivery</h3>
        <label className="general-row">
          <span>Notification sound<small className="details">Applies to all alerts, timers and bill reminders.</small></span>
          <input type="checkbox" role="switch" checked={prefs.sound}
            onChange={event => save({ ...prefs, sound: event.target.checked })} />
        </label>
        {prefs.sound && <label className="general-row">
          <span>Alert tone<small className="details">Select a sound to hear it.</small></span>
          <select value={prefs.tone}
            onChange={event => save({ ...prefs, tone: event.target.value as Preferences["tone"] })}>
            {tones.map(tone => <option key={tone} value={tone}>{tone === "Default" ? "Windows default" : tone}</option>)}
          </select>
        </label>}
        {prefs.sound && <label className="general-row">
          Alert volume
          <input type="range" min={0} max={100} aria-label="Alert volume" aria-valuetext={prefs.volume + "%"}
            value={prefs.volume} onChange={event => save({ ...prefs, volume: event.target.valueAsNumber })} />
          <span>{prefs.volume}%</span>
        </label>}
        <button className="action" onClick={() => void invoke("notifications", { test: true }).catch(e => setError(String(e)))}>
          Send test notification
        </button>
      </>}
      {error && <p className="danger" role="alert">{error}</p>}
    </section>
  );
}
