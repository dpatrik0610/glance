import { isTauri } from "@tauri-apps/api/core";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { bytes } from "../system/format";
import type { Snapshot } from "../system/useSystem";
import { connectionsMatching, latencyStats, traffic, type Adapter, type Connection } from "./metrics";
import { Spark } from "./Spark";
import { SpeedTest } from "./SpeedTest";
import { usePoll } from "./usePoll";
import "./network.css";

type Copy = (text: string) => void;
type Counters = Snapshot["adapters"] | undefined;

function CopyValue({ value, copy }: { value: string; copy: Copy }) {
  return <button className="network-copy" title={"Copy " + value} onClick={() => copy(value)}>{value}</button>;
}

function rate(value: number) { return bytes(value, true); }
function ms(value: number) { return value + " ms"; }

function Throughput({ adapters, counters }: { adapters: Adapter[]; counters: Counters }) {
  const current = useMemo(() => traffic(adapters, counters), [adapters, counters]);
  const [history, setHistory] = useState<(typeof current)[]>([]);
  useEffect(() => {
    if (current) setHistory(previous => [...previous.slice(-59), current]);
  }, [current]);
  return (["download", "upload"] as const).map(key => {
    const down = key === "download";
    const total = down ? current?.received : current?.sent;
    return (
      <section key={key} className="network-panel metric">
        <h2>{down ? "Download" : "Upload"}</h2>
        <strong className="reading">{bytes(current?.[key], true)}</strong>
        <p className="details">{total == null ? "—" : bytes(total) + " since link up"}</p>
        <Spark values={history.map(sample => sample?.[key] ?? null)} color={down ? "#5aa9ff" : "#b07cff"} format={rate} />
      </section>
    );
  });
}

interface Ping {
  internet: number | null;
  router: number | null;
}

function Latency({ pings, router }: { pings: (number | null)[]; router: number | null }) {
  const latest = pings[pings.length - 1];
  const { loss, jitter } = latencyStats(pings);
  return (
    <section className="network-panel metric">
      <h2>Latency · 1.1.1.1</h2>
      <strong className="reading">{latest === undefined ? "—" : latest === null ? "timeout" : ms(latest)}</strong>
      <p className="details" title="Router ping · jitter · packet loss, last 60 samples">
        {pings.length ? `router ${router === null ? "—" : ms(router)} · ±${jitter} ms · ${loss}% loss` : "—"}
      </p>
      <Spark values={pings} color="#4cc37a" format={ms} />
    </section>
  );
}

function Diagnostics({ ping }: { ping?: Ping }) {
  const [dns, setDns] = useState<number | null>();
  usePoll<number>("network_dns", 30_000, setDns);

  function row(label: string, value: number | null | undefined, title: string) {
    return (
      <div title={title}>
        <dt>{label}</dt>
        <dd data-state={value === undefined ? "waiting" : value === null ? "missing" : "ok"}>
          {value === undefined ? "Checking…" : value === null ? "No reply" : ms(value)}
        </dd>
      </div>
    );
  }

  return (
    <section className="network-panel network-diagnostics">
      <h2>Diagnostics</h2>
      <dl>
        {row("Gateway", ping?.router, "Ping to the active IPv4 gateway")}
        {row("Internet", ping?.internet, "Ping to 1.1.1.1. Some networks block ping.")}
        {row("DNS lookup", dns, "Uncached Windows DNS lookup for ipinfo.io every 30 seconds")}
      </dl>
    </section>
  );
}

const Connections = memo(function Connections({ copy }: { copy: Copy }) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Connection[] | null>();
  usePoll<Connection[]>("network_connections", 3000, setRows);
  const filtered = connectionsMatching(rows ?? [], query);
  return (
    <section className="network-panel network-connections">
      <header>
        <h2>Connections</h2>
        <span className="details">{rows && rows.length + " open"}</span>
        <input type="search" placeholder="Filter" aria-label="Filter by process, remote address or port"
          value={query} onChange={event => setQuery(event.target.value)} />
      </header>
      <div className="network-scroll">
        <table>
          <thead><tr><th>Process</th><th>Remote</th><th>Port</th></tr></thead>
          <tbody>{filtered.map(({ process, pid, remote, port }, i) => (
            <tr key={i}>
              <td title={process + " · PID " + pid}>{process}</td>
              <td><CopyValue value={remote} copy={copy} /></td>
              <td>{port}</td>
            </tr>
          ))}</tbody>
        </table>
        {!filtered.length && <p className="details">{rows === null ? "Connections unavailable" :
          !rows ? "…" : query.trim() ? "No matching connections" : "No open connections"}</p>}
      </div>
    </section>
  );
});

const Adapters = memo(function Adapters({ items, copy }: { items?: Adapter[] | null; copy: Copy }) {
  return (
    <section className="network-panel network-adapters">
      <h2>Adapters</h2>
      <div className="network-scroll">
        {items?.map(({ id, name, detail, fields }) => (
          <article key={id}>
            <strong>{name}</strong>
            <p className="details" title={detail}>{detail}</p>
            <dl>{fields.map(({ label, values }) => (
              <div key={label}>
                <dt className="details">{label}</dt>
                <dd>{values.map(value => <CopyValue key={value} value={value} copy={copy} />)}</dd>
              </div>
            ))}</dl>
          </article>
        ))}
        {!items?.length && <p className="details">{items === null ? "Adapters unavailable" : items ? "No active adapters" : "…"}</p>}
      </div>
    </section>
  );
});

const empty: Adapter[] = [];

export default function NetworkPage({ adapters }: { adapters: Counters }) {
  const [pings, setPings] = useState<Ping[]>([]);
  usePoll<Ping>("network_latency", 1000, ping => {
    setPings(previous => [...previous.slice(-59), ping ?? { internet: null, router: null }]);
  });
  const latest = pings[pings.length - 1];
  const [items, setItems] = useState<Adapter[] | null>();
  const [notice, setNotice] = useState<{ text: string }>();
  usePoll<Adapter[]>("network_adapters", 10_000, next => {
    setItems(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
  });
  const network = useMemo(() => items === undefined ? "" :
    JSON.stringify(items?.map(({ id, fields }) => [id, fields]) ?? []), [items]);
  const copy = useCallback(async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice({ text: "Copied " + value });
    } catch {
      setNotice({ text: "Clipboard busy, try again" });
    }
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 1600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <div className="network-page">
      {!isTauri() && <p className="details">Open the desktop app for network readings.</p>}
      <div className="network-summary">
        <Throughput adapters={items ?? empty} counters={adapters} />
        <Latency pings={pings.map(p => p.internet)} router={latest?.router ?? null} />
      </div>
      <div className="network-body">
        <div className="network-links">
          <Adapters items={items} copy={copy} />
          <Diagnostics ping={latest} />
        </div>
        <SpeedTest network={network} copy={copy} />
        <Connections copy={copy} />
      </div>
      {notice && <span className="network-toast" role="status">{notice.text}</span>}
    </div>
  );
}
