import { Loader } from "../components/Loader";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useState } from "react";
import { Icon } from "../Icon";
import "./developer.css";

export function useResource<T>(key: string, fetch: () => Promise<T>, delay = 0): { data?: T; error?: string } {
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  const load = useEffectEvent(fetch);
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(() => {
      load().then(data => {
        if (!disposed) setResult({ key, data });
      }, reason => {
        if (!disposed) setResult({ key, error: String(reason) });
      });
    }, delay);
    return () => { disposed = true; clearTimeout(timer); };
  }, [key, delay]);
  return result?.key === key ? result : {};
}

export function Open({ target, label }: { target: string; label: string }) {
  const [error, setError] = useState("");
  return <>
    <button type="button" className="action" onClick={() => {
      setError("");
      void invoke("developer_open", { target }).catch(e => setError(String(e)));
    }}>{label}</button>
    {error && <span role="alert">{error}</span>}
  </>;
}

export function Refresh({ busy, refresh }: { busy: boolean; refresh: () => void }) {
  return <button className="action" disabled={busy} onClick={refresh}>
    {busy ? <Loader label="Loading…" /> : <><Icon name="refresh" />Refresh</>}
  </button>;
}

export function Search({ value, change, label }: { value: string; change: (value: string) => void; label: string }) {
  return <input type="search" aria-label={label} placeholder={label} value={value}
    onChange={event => change(event.target.value)} />;
}

export function Filters({ options, selected, select }: {
  options: string[]; selected: string; select: (filter: string) => void;
}) {
  return <div className="dev-filters">{options.map(option =>
    <button key={option} aria-pressed={option === selected} onClick={() => select(option)}>{option}</button>
  )}</div>;
}
