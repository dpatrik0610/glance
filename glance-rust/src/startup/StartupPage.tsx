import { useState } from "react";
import { useContextMenu } from "../components/ContextMenu";
import { Loader } from "../components/Loader";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import { rowKey, useStartup, type StartupItem, type StartupAction } from "./useStartup";
import "./startup.css";

const filters = {
  All: "All startup entries",
  Apps: "Run keys and Startup folders",
  Tasks: "Scheduled tasks at sign-in or boot",
  Services: "Services that start automatically",
};

function category(item: StartupItem) {
  if (item.kind === "task") return "Tasks";
  if (item.kind === "service") return "Services";
  return "Apps";
}

function StartupRow({ item, busy, onAction, onContextMenu }: {
  item: StartupItem;
  busy: boolean;
  onAction: (action: StartupAction) => void;
  onContextMenu: React.MouseEventHandler<HTMLTableRowElement>;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <tr data-expanded={expanded} onContextMenu={onContextMenu}>
      <th scope="row">
        <button className="startup-name" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          title={`Show or hide details for ${item.name}`}>
          <Icon name="chevron" /><span>{item.name}</span>
          {item.running && <small className="status">Running</small>}
          {item.missing && <small className="danger" title={item.file ?? undefined}>File missing</small>}
        </button>
        <code title={item.command}>{item.command}</code>
      </th>
      <td>
        <span title={item.kindText}>{item.kindText}</span>
        <code title={item.where}>{expanded ? item.where : item.whereText}</code>
      </td>
      <td>
        {item.canToggle ? (
          <input type="checkbox" role="switch" checked={item.enabled} disabled={busy}
            aria-label={`Start ${item.name} automatically`}
            title={item.enabled ? "Disable future starts without stopping it now" : "Enable automatic startup"}
            onChange={() => onAction(item.enabled ? "disable" : "enable")} />
        ) : <span className="details" title="Read-only startup entry">{item.enabled ? "On" : "Off"}</span>}
      </td>
      <td>
        <div className="startup-actions">
          {item.running && item.canStop && (
            <button className="danger" disabled={busy} aria-label={`Stop ${item.name}`}
              onClick={() => onAction("stop")}>Stop…</button>
          )}
          <button disabled={busy || !item.file || item.missing} title={item.file ?? "No program path"}
            aria-label={`Show file for ${item.name}`} onClick={() => onAction("file")}>File</button>
          <button disabled={busy} title={item.where} aria-label={`Open source for ${item.name}`}
            onClick={() => onAction("source")}>Source</button>
        </div>
      </td>
    </tr>
  );
}

export default function StartupPage() {
  const { items, busy, error, run } = useStartup();
  const [filter, setFilter] = useState("All");
  const [query, setQuery] = useState("");
  const [windows, setWindows] = useState(false);
  const search = query.trim().toLowerCase();
  const matches = items?.filter(item => (filter === "All" || category(item) === filter)
    && (!search || [item.name, item.command, item.kindText, item.where].some(text => text.toLowerCase().includes(search)))) ?? [];
  const rows = windows ? matches : matches.filter(item => !item.windows);
  const menu = useContextMenu<string>();
  const target = rows.find(item => item.id === menu.target);
  const enabled = rows.filter(item => item.enabled).length;
  const running = rows.filter(item => item.running).length;
  const missing = rows.filter(item => item.missing).length;
  const hidden = matches.length - rows.length;

  return (
    <Page title="Startup">
      <section className="startup" aria-label="Startup entries">
        <div className="startup-toolbar process-heading">
          <div className="page-tabs" role="group" aria-label="Startup type">
            {Object.entries(filters).map(([label, title]) => (
              <button key={label} title={title} aria-pressed={filter === label}
                onClick={() => setFilter(label)}>{label}</button>
            ))}
          </div>
          <label title="Include Windows programs and Microsoft tasks">
            <input type="checkbox" role="switch" checked={windows} onChange={event => setWindows(event.target.checked)} />
            Windows
          </label>
          <input type="search" aria-label="Filter startup entries" placeholder="Filter startup entries"
            value={query} onChange={event => setQuery(event.target.value)} />
          <button className="action" disabled={busy} onClick={() => void run()} aria-keyshortcuts="F5"
            title="Refresh (F5)">Refresh</button>
        </div>
        {error && <p className="danger" role="alert">{error}</p>}
        {items && (
          <p className="details" role="status">
            {enabled} on · {rows.length - enabled} off · {running} running
            {missing > 0 && ` · ${missing} missing`}
            {hidden > 0 && ` · ${hidden} Windows ${hidden === 1 ? "entry" : "entries"} hidden`}
            {busy && <Loader label="Updating…" />}
          </p>
        )}
        {!items && busy && <div className="startup-empty"><Loader label="Loading startup entries…" /></div>}
        {items && !rows.length && <p className="startup-empty details">No matching startup entries</p>}
        {rows.length > 0 && (
          <div className="startup-scroll">
            <table className="system-table" aria-label="Startup entries" aria-busy={busy}>
              <thead><tr>
                <th scope="col">Name</th><th scope="col">Started by</th>
                <th scope="col">On</th><th scope="col">Actions</th>
              </tr></thead>
              <tbody>{rows.map(item => (
                <StartupRow key={rowKey(item)} item={item} busy={busy} onContextMenu={event => menu.show(event, item.id)} onAction={action => void run({ id: item.id, action })} />
              ))}</tbody>
            </table>
          </div>
        )}
        {target && menu.render("Startup actions", <>
          <button disabled={busy || !target.file || target.missing} onClick={() => void run({ id: target.id, action: "file" })}>
            <Icon name="folder" />Show in Explorer</button>
          <button disabled={busy} onClick={() => void run({ id: target.id, action: "source" })}>
            <Icon name="inspect" />Open source</button>
          {target.canToggle && <button disabled={busy} onClick={() => void run({ id: target.id, action: target.enabled ? "disable" : "enable" })}>
            <Icon name="startup" />{target.enabled ? "Disable startup" : "Enable startup"}</button>}
          {target.running && target.canStop && <button className="danger" disabled={busy}
            onClick={() => void run({ id: target.id, action: "stop" })}><Icon name="close" />Stop…</button>}
        </>)}
      </section>
    </Page>
  );
}
