import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Dialog } from "../components/Dialog";
import { Loader } from "../components/Loader";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import "./ports.css";

type Listener = {
  port: number;
  pid: number;
  process: string;
  addresses: string[];
  created: string | null;
};

export default function PortsPage() {
  const [rows, setRows] = useState<Listener[]>([]);
  const [filter, setFilter] = useState("");
  const [pending, setPending] = useState<Listener>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  async function refresh(stop?: Listener) {
    setPending(undefined);
    setBusy(true);
    setError("");
    if (stop) {
      const { pid, port, created } = stop;
      try {
        await invoke("stop_listener", { pid, port, created });
      } catch (reason) {
        setError("Could not end " + stop.process + ". " + String(reason));
      }
    }
    try {
      setRows(await invoke<Listener[]>("listening_ports"));
    } catch (reason) {
      setRows([]);
      setError(previous => [previous, String(reason)].filter(Boolean).join(" "));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  const query = filter.trim().toLowerCase();
  const shown = rows.filter(row => String(row.port).includes(query) || row.process.toLowerCase().includes(query));

  return (
    <Page title="Ports">
      <div className="process-heading">
        <span className="details" role="status">{busy ? <Loader label="Refreshing…" /> :
          (shown.length === rows.length ? rows.length : shown.length + " of " + rows.length) + " listening"}</span>
        <input type="search" placeholder="Filter by port or process" aria-label="Filter by port or process"
          value={filter} onChange={event => setFilter(event.target.value)} />
        <button title="Refresh" aria-label="Refresh ports" disabled={busy} onClick={() => void refresh()}>
          <Icon name="refresh" />
        </button>
      </div>
      {error && <p className="danger" role="alert">{error}</p>}
      {busy && !rows.length && <Loader label="Reading TCP listeners…" />}
      {!busy && !error && !shown.length && <p className="details">{rows.length ? "No matching listeners." : "No listening TCP ports."}</p>}
      {!!shown.length && <table className="system-table ports-table" aria-label="Listening TCP ports">
        <thead><tr><th>Port</th><th>Process</th><th>PID</th><th>Address</th><th aria-label="Actions" /></tr></thead>
        <tbody>{shown.map(row => (
          <tr key={row.pid + ":" + row.port}>
            <td><button title={"Open http://localhost:" + row.port} disabled={busy}
              onClick={() => void invoke("open_port", { port: row.port }).catch(reason => setError(String(reason)))}>
              {row.port}
            </button></td>
            <td title={row.process}>{row.process}</td>
            <td>{row.pid}</td>
            <td>{row.addresses.join("  ")}</td>
            <td>{row.created && <button className="danger" disabled={busy} onClick={() => setPending(row)}
              aria-label={"Kill " + row.process + " on port " + row.port}>Kill</button>}</td>
          </tr>
        ))}</tbody>
      </table>}
      {pending && <Dialog label="Kill process" title={"Kill " + pending.process + "?"} action="Kill"
        onClose={() => setPending(undefined)} onConfirm={() => void refresh(pending)}>
        This ends PID {pending.pid} on port {pending.port} and closes all its other connections. Unsaved work may be lost.
      </Dialog>}
    </Page>
  );
}
