import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Page } from "../layout/Page";
import { OvertoneSwitch, useGeneral } from "../settings/GeneralSettings";
import "./overtone.css";

const repository = "https://github.com/BMNHunter/Overtone";

interface Setting {
  key: string;
  label: string;
  unit: "Hz" | "Percent" | "Seconds" | "Decibels";
  min: number;
  max: number;
  default: number;
  value: number;
}

const groups = [
  { title: "Waveform", keys: ["scale_y", "background", "reactivity", "smoothing", "detail", "behind_lyrics"] },
  { title: "Kick", keys: ["kick_low", "kick_high", "kick_sensitivity", "kick_pulse"], compact: true },
  { title: "Snare and clap", keys: ["snare_low", "snare_high", "snare_sensitivity", "snare_glow"], compact: true },
  { title: "Lyrics and display", keys: ["lyrics_shift", "hide_on_fullscreen"] },
];

interface Live { bands: number[]; kick: number; snare: number }

function Spectrum() {
  const [live, setLive] = useState<Live>();
  useEffect(() => {
    let active = true;
    let timer: number;
    async function sample() {
      try {
        const data = await invoke<Live>("overtone_live");
        if (active) setLive(data);
      } catch (error) {
        console.error(error);
        return;
      }
      if (active) timer = window.setTimeout(sample, 80);
    }
    void sample();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  return <div className="overtone-meter" aria-hidden="true">
    <span><i style={{ opacity: 0.2 + (live?.kick ?? 0) }} />Kick</span>
    <div>{live?.bands.map((level, i) =>
      <i key={i} style={{ height: Math.min(100, level * 100) + "%" }} />)}</div>
    <span><i style={{ opacity: 0.2 + (live?.snare ?? 0) }} />Snare</span>
  </div>;
}

function Control({ option, change }: { option: Setting; change: (value: number) => void }) {
  const { key, label, value, min, max, unit } = option;
  if (key === "hide_on_fullscreen") return <label className="general-row">
    {label}
    <input type="checkbox" role="switch" checked={value > 0.5}
      onChange={event => change(Number(event.target.checked))} />
  </label>;

  const hz = unit === "Hz";
  const name = hz ? (key.endsWith("_low") ? "Low frequency" : "High frequency") : label;
  const text = unit === "Percent" ? Math.round(value * 100) + "%" :
    unit === "Seconds" ? value.toFixed(2) + " s" :
    Math.round(value) + (hz ? " Hz" : " dB");
  return <label className="overtone-range">
    {name}<span>{text}</span>
    <input type="range" aria-label={name} aria-valuetext={text}
      min={hz ? Math.log(min) : min} max={hz ? Math.log(max) : max}
      step={hz ? "any" : unit === "Decibels" ? 1 : 0.01} value={hz ? Math.log(value) : value}
      onChange={event => {
        const next = event.target.valueAsNumber;
        change(hz ? Math.round(Math.exp(next)) : next);
      }} />
  </label>;
}

export default function OvertonePage() {
  const { overtone, saveError } = useGeneral();
  const [options, setOptions] = useState<Record<string, Setting>>();
  const [error, setError] = useState("");
  const [bar, setBar] = useState<boolean>();
  useEffect(() => {
    if (!isTauri()) return;
    void invoke<boolean>("top_bar").then(setBar).catch(e => setError(String(e)));
    void invoke<Setting[]>("overtone_settings").then(rows =>
      setOptions(Object.fromEntries(rows.map(row => [row.key, row])))).catch(e => setError(String(e)));
  }, []);

  function update(key: string, value: number) {
    if (!options) return;
    if (key === "reset") {
      setOptions(Object.fromEntries(Object.entries(options).map(([id, row]) => [id, { ...row, value: row.default }])));
    } else {
      if (key.endsWith("_low")) value = Math.min(value, options[key.replace("_low", "_high")].value / 1.3);
      if (key.endsWith("_high")) value = Math.max(value, options[key.replace("_high", "_low")].value * 1.3);
      setOptions({ ...options, [key]: { ...options[key], value } });
    }
    void invoke("overtone_update", { key, value }).then(() => setError("")).catch(e => setError(String(e)));
  }

  return <Page title="Overtone">
    <div className="settings-groups overtone-settings">
      <section className="page-settings">
        <OvertoneSwitch />
        {!isTauri() && <p>Overtone options are available in the Windows app.</p>}
        {bar === false && <p>Turn on Top bar in Settings to show Overtone during playback.</p>}
        {saveError && <p role="alert" className="danger">Could not save the top bar preference.</p>}
        {error && <p role="alert" className="danger">{error}</p>}
        {overtone && bar && <Spectrum />}
      </section>
      {options && <div className="overtone-controls">
        {groups.map(({ title, keys, compact }) => (
          <section key={title} aria-label={title} className={compact ? "page-settings" : "page-settings overtone-wide"}>
            <h2>{title}</h2>
            {keys.map(key => <Control key={key} option={options[key]} change={value => update(key, value)} />)}
          </section>
        ))}
      </div>}
      {options && <button className="action" onClick={() => update("reset", 0)}>Reset Overtone options</button>}
      <footer className="overtone-credit">
        Original Overtone by <a href={repository} target="_blank" rel="noopener noreferrer" onClick={event => {
          if (!isTauri()) return;
          event.preventDefault();
          void invoke("developer_open", { target: repository }).catch(e => setError(String(e)));
        }}>BMNHunter on GitHub</a>
      </footer>
    </div>
  </Page>;
}
