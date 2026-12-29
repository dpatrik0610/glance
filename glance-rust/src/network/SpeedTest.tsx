import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { memo, useState, type CSSProperties } from "react";
import { PublicIp } from "./PublicIp";
import { Spark } from "./Spark";
import { dialFraction, dialScale, formatMbps } from "./speed";
import "./speed.css";

const stages = [
  { id: "ping", color: "#4cc37a", label: "Ping", icon: "◷" },
  { id: "down", color: "#5aa9ff", label: "Download", icon: "↓" },
  { id: "up", color: "#b07cff", label: "Upload", icon: "↑" },
] as const;

interface Speed {
  stage: typeof stages[number]["id"] | "idle" | "done" | "failed";
  ping: number | null;
  jitter: number | null;
  down: number | null;
  up: number | null;
  live: number;
  downs: number[];
  ups: number[];
  note: string;
  server: string;
}

const initial: Speed = {
  stage: "idle", ping: null, jitter: null, down: null, up: null, live: 0,
  downs: [], ups: [], note: "Cloudflare · about 15 s", server: "",
};

const arc = "M-70.71 70.71 A100 100 0 1 1 70.71 70.71";
const ticks = Array.from({ length: 41 }, (_, index) => {
  const angle = 135 + index * 270 / 40;
  const radians = angle * Math.PI / 180;
  const label = dialScale[index / 5];
  return { angle, x: Math.cos(radians) * 72, y: Math.sin(radians) * 72, label };
});

function SpeedGauge({ speed, onStart }: { speed: Speed; onStart: () => void }) {
  const { stage, live } = speed;
  const current = stages.find(item => item.id === stage);
  const fraction = stage === "down" || stage === "up" ? dialFraction(live) : 0;
  const word = stage === "done" ? "Again" : stage === "failed" ? "Retry" : "Start";
  return (
    <div className="speed-gauge" data-stage={stage} style={{ "--tint": current?.color } as CSSProperties}>
      <svg viewBox="-125 -125 250 220" aria-hidden="true" fill="none">
        <defs>
          <linearGradient id="speed-wedge">
            <stop stopColor="var(--tint)" stopOpacity="0" />
            <stop offset="1" stopColor="var(--text)" />
          </linearGradient>
        </defs>
        <circle r="113" stroke="var(--text)" opacity=".05" />
        <path d={arc} stroke="var(--text)" strokeWidth="8.5" strokeLinecap="round" opacity=".08" />
        {ticks.map(({ angle, x, y, label }, i) => {
          const lit = fraction > 0 && i <= fraction * 40;
          return <g key={i}>
            <line transform={`rotate(${angle})`} x1="90" x2={label != null ? 83 : 86.5}
              strokeWidth={label != null ? 1.5 : 1} stroke={lit ? current?.color : "var(--muted)"}
              opacity={lit ? 1 : label != null ? .55 : .25} />
            {label != null && <text x={x} y={y} fill={lit ? "var(--text)" : "var(--muted)"}>
              {label >= 1000 ? label / 1000 + "G" : label}
            </text>}
          </g>;
        })}
        {stage === "ping" && <path d={arc} className="speed-comet" pathLength="100" strokeDasharray="14 120" />}
        {current && <>
          <path d={arc} pathLength="100" className="speed-arc" strokeDasharray={`${fraction * 100} 100`} />
          <g className="speed-needle" style={{ transform: `rotate(${135 + fraction * 270}deg)` }}>
            <path d="M50 -3.5 L93 0 L50 3.5Z" fill="url(#speed-wedge)" />
            <circle cx="100" r="6" fill={current.color} opacity=".6" />
            <circle cx="100" r="2.7" fill="var(--text)" />
          </g>
          {fraction > 0 && Array.from({ length: 44 }, (_, i) =>
            <g key={i} transform={`rotate(${135 + i / 44 * fraction * 270})`}>
              <line className="speed-bit" x1="107" x2="113" stroke={current.color} strokeWidth="1.3"
                style={{ animationDelay: -i * .27 + "s", animationDuration: (1 + (i % 7) * .1) / (.6 + 2.4 * fraction) + "s" }} />
            </g>)}
          <g className="speed-readout">
            <text y="-30" fill={current.color}>{current.icon} {current.label.toUpperCase()}</text>
            <text fontSize="34" fill="var(--text)">{stage === "ping" ? Math.round(live) : formatMbps(live)}</text>
            <text y="28" fill="var(--muted)">{stage === "ping" ? "ms" : "Mbps"}</text>
          </g>
        </>}
        {stages.map(({ id, color }, i) => {
          const done = speed[id] != null && stage !== id;
          return <g key={id} transform={`translate(${(i - 1) * 31} 80)`}>
            <rect x="-12" width="24" height="3" rx="1.5" fill="var(--text)" opacity=".08" />
            {done || stage === id ? <rect key={done ? "done" : speed.server} x="-12" width="24" height="3" rx="1.5"
              className={done ? undefined : "speed-progress"} fill={color} /> : null}
            <text y="10" fill={done || stage === id ? color : "var(--muted)"}>{id.toUpperCase()}</text>
          </g>;
        })}
      </svg>
      <button type="button" aria-label="Run speed test" disabled={!!current || !isTauri()} onClick={onStart}
        title={isTauri() ? "Run speed test" : "Open the desktop app to test your connection"}>
        {word}<i aria-hidden="true" />
      </button>
    </div>
  );
}

function traceLabel(value: number) {
  return formatMbps(value) + " Mbps";
}

export const SpeedTest = memo(function SpeedTest({ network, copy }: { network: string; copy: (text: string) => void }) {
  const [speed, setSpeed] = useState(initial);

  async function start() {
    setSpeed({ ...initial, stage: "ping", note: "Measuring latency…" });
    const progress = new Channel<Speed>(next => {
      if (next.stage === "done") {
        const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
        setSpeed({ ...next, note: next.note + " · tested " + time });
      } else setSpeed(next);
    });
    try {
      await invoke("network_speed_start", { progress });
    } catch (error) {
      progress.onmessage = () => {};
      setSpeed(previous => ({ ...previous, stage: "failed", note: String(error) }));
    }
  }

  return (
    <section className="network-panel speed-test">
      <header>
        <h2>Speed test</h2>
        <span className={speed.stage === "failed" ? "danger" : "details"} role="status" title={speed.note}>{speed.note}</span>
      </header>
      <SpeedGauge speed={speed} onStart={start} />
      <div className="speed-results">
        {stages.map(({ id, label, icon, color }) => {
          const value = speed[id] ?? (speed.stage === id && id !== "ping" ? speed.live : null);
          return <div key={id}>
            <span><b style={{ color }}>{icon}</b> {label}</span>
            <span><strong>{value == null ? "—" : id === "ping" ? Math.round(value) : formatMbps(value)}</strong> {id === "ping" ? "ms" : "Mbps"}</span>
            {id === "ping" ? <span>jitter {speed.jitter == null ? "—" : "±" + Math.round(speed.jitter) + " ms"}</span> :
              <Spark values={id === "down" ? speed.downs : speed.ups} color={color} format={traceLabel} />}
          </div>;
        })}
      </div>
      <PublicIp network={network} copy={copy} />
    </section>
  );
});
