import { useRef, useState, type MouseEvent } from "react";
import { Icon } from "../Icon";
import { UsageMeter } from "./Devices";
import { bytes, percent } from "./format";
import { ProcessDetails, requestProcessDetails } from "./ProcessDetails";
import type { ProcessGroup } from "./useSystem";

const usageColumns = [
  ["cpuPercent", "CPU"],
  ["workingSetBytes", "Memory", "Physical working set"],
  ["gpuPercent", "GPU", "Busiest GPU engine per process, grouped by name"],
  ["networkEndpoints", "Network endpoints", "Established TCP connections and bound UDP endpoints"],
  ["readBytesPerSecond", "I/O read", "Process I/O includes cached files and devices"],
  ["writeBytesPerSecond", "I/O write", "Process I/O includes cached files and devices"],
  ["privateBytes", "Private memory", "Memory committed for the process's exclusive use"],
] as const;
const columns = [["name", "Name"], ...usageColumns] as const;
type SortKey = typeof columns[number][0];
const pageSize = 12;

export function Processes({ groups }: { groups?: ProcessGroup[] | null }) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: "cpuPercent", ascending: false });
  const [selection, setSelection] = useState<{ name: string; request: ReturnType<typeof requestProcessDetails> }>();
  const menu = useRef<HTMLButtonElement>(null);
  const menuTarget = useRef("");

  function showDetails(name: string) {
    menu.current?.hidePopover();
    setSelection({ name, request: requestProcessDetails(name) });
  }

  function showMenu(event: MouseEvent<HTMLTableRowElement>, name: string) {
    event.preventDefault();
    const popup = menu.current;
    if (!popup) return;
    popup.hidePopover();
    const trigger = event.currentTarget.querySelector("button");
    trigger?.focus({ preventScroll: true });
    const anchor = trigger?.getBoundingClientRect();
    const fromKeyboard = event.clientX === 0 && event.clientY === 0;
    const x = fromKeyboard ? anchor?.left ?? 0 : event.clientX;
    const y = fromKeyboard ? anchor?.bottom ?? 0 : event.clientY;
    menuTarget.current = name;
    popup.showPopover();
    popup.style.left = `${Math.max(4, Math.min(x, window.innerWidth - popup.offsetWidth - 4))}px`;
    popup.style.top = `${Math.max(4, Math.min(y, window.innerHeight - popup.offsetHeight - 4))}px`;
    popup.focus({ preventScroll: true });
  }

  const query = filter.trim().toLowerCase();
  const matches = groups?.filter(group => group.name.toLowerCase().includes(query)) ?? [];
  matches.sort((a, b) => {
    const { key, ascending } = sort;
    const left = a[key];
    const right = b[key];
    if (left == null || right == null) return Number(left == null) - Number(right == null) || a.name.localeCompare(b.name);
    const order = typeof left === "number" && typeof right === "number"
      ? left - right : a.name.localeCompare(b.name);
    return order * (ascending ? 1 : -1) || a.name.localeCompare(b.name);
  });
  const activePage = Math.max(0, Math.min(page, Math.ceil(matches.length / pageSize) - 1));
  const start = activePage * pageSize;
  const rows = matches.slice(start, start + pageSize);

  return (
    <section className="process-list" aria-labelledby="process-groups">
      <div className="process-heading">
        <h2 id="process-groups">Process groups</h2>
        <input type="search" aria-label="Filter processes" placeholder="Filter processes" value={filter}
          onChange={event => { setFilter(event.target.value); setPage(0); }} />
      </div>
      {rows.length ? (
        <div className="table-scroll">
          <table className="system-table process-table">
            <thead><tr>{columns.map(([key, label, title]) => (
              <th key={key} scope="col" title={title}
                aria-sort={sort.key === key ? (sort.ascending ? "ascending" : "descending") : undefined}>
                <button onClick={() => {
                  setSort({ key, ascending: sort.key === key ? !sort.ascending : key === "name" });
                  setPage(0);
                }}>
                  {label} {sort.key === key && <span aria-hidden="true">{sort.ascending ? "↑" : "↓"}</span>}
                </button>
              </th>
            ))}</tr></thead>
            <tbody>{rows.map(group => (
              <tr key={group.name.toLowerCase()} onContextMenu={event => showMenu(event, group.name)}>
                <th scope="row">
                  <div className="process-name">
                    <span className="process-avatar" aria-hidden="true">{group.name.slice(0, 1).toUpperCase()}</span>
                    <span><button type="button" className="process-detail-trigger" aria-haspopup="dialog"
                      aria-label={`View details for ${group.name}`} title="View process details"
                      onClick={() => showDetails(group.name)}>{group.name}</button>
                      <small className="details">{group.count} {group.count === 1 ? "process" : "processes"}</small></span>
                  </div>
                </th>
                {usageColumns.map(([key]) => {
                  const value = group[key];
                  if (key === "networkEndpoints") return <td key={key}>{value ?? "—"}</td>;
                  if (key === "cpuPercent" || key === "gpuPercent") {
                    return <td key={key}>{percent(value, 1)}
                      {value != null && <UsageMeter used={value} total={100} />}
                    </td>;
                  }
                  return <td key={key}>{bytes(value, key.endsWith("PerSecond"))}</td>;
                })}
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="details">{groups ? "No matching processes" : "Process readings unavailable"}</p>}
      {matches.length > pageSize && (
        <div className="process-pages">
          <span className="details">{start + 1}–{start + rows.length} of {matches.length} groups</span>
          <button className="action" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>Previous</button>
          <button className="action" disabled={start + pageSize >= matches.length} onClick={() => setPage(activePage + 1)}>Next</button>
        </div>
      )}
      <button ref={menu} type="button" className="process-context" popover="auto" aria-haspopup="dialog"
        onClick={() => showDetails(menuTarget.current)}><Icon name="inspect" />View details</button>
      {selection && <ProcessDetails {...selection} onClose={() => setSelection(undefined)} />}
    </section>
  );
}
