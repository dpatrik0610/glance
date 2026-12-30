import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { Icon } from "../Icon";
import { useThemes } from "../themes/useThemes";
import { clockText } from "./schedule";
import { loadGeneral } from "../settings/general";
import { temperature } from "../system/format";
import "./alerts.css";

type Alert = [number, { target: string; label: string; headline: string; side: string; duration: number | null }];

function dismiss(id: number, open = false) {
  void invoke("timer_open", { dismiss: id, open }).catch(console.error);
}

export function useAlerts() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  useEffect(() => {
    let request = 0;
    async function refresh() {
      const current = ++request;
      const list = await invoke<Alert[]>("timer_alert");
      if (current === request) setAlerts(list);
    }
    const listener = listen("timer-alerts", () => void refresh().catch(console.error));
    void listener.then(refresh).catch(console.error);
    return () => { void listener.then(stop => stop()); };
  }, []);
  return alerts;
}

export default function TimerAlerts() {
  useThemes();
  const alerts = useAlerts();
  return alerts.length ? <AlertPill alerts={alerts} fahrenheit={loadGeneral().fahrenheit} /> : null;
}

export function AlertPill({ alerts, fahrenheit }: { alerts: Alert[]; fahrenheit: boolean }) {
  const [id, alert] = alerts[alerts.length - 1];
  const display = (text: string) => alert.target === "system" && fahrenheit
    ? text.replace(/(\d+)°C/g, (_, value) => temperature(Number(value), true))
    : text;
  const headline = display(alert.headline);
  const detail = alert.duration === null ? display(alert.side) : clockText(alert.duration);
  return (
    <div className="timer-alert" key={id} role="alert"
      data-transient={alert.target !== "timer" && alert.target !== "bills"}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          dismiss(id);
        }
      }}
      onAnimationEnd={event => { if (event.animationName === "notification-life") dismiss(id); }}>
      <button onClick={() => dismiss(id, true)} title={[alert.label, headline, detail].join(" · ")}>
        <span>{alert.label}</span>
        <strong>{headline}</strong>
        <small>{detail}</small>
      </button>
      {alerts.length > 1 && <small>+{alerts.length - 1}</small>}
      <button aria-label="Dismiss" onClick={() => dismiss(id)}><Icon name="close" /></button>
    </div>
  );
}
