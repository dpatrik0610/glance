import { useState } from "react";
import { UsageMeter } from "./Devices";
import { bytes, percent } from "./format";
import type { ProcessGroup } from "./useSystem";

const columns = [
  ["name", "Name"],
  ["cpuPercent", "CPU"],
  ["workingSetBytes", "Working set"],
  ["ioBytesPerSecond", "I/O", "Bytes read and written by the process, including cached and device I/O"],
] as const;
type SortKey = typeof columns[number][0];
const pageSize = 12;

export function Processes({ groups, preview = false }: { groups?: ProcessGroup[] | null; preview?: boolean }) {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: "cpuPercent", ascending: false });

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
  const rows = matches.slice(start, start + (preview ? 5 : pageSize));
  const heading = preview ? "top-processes" : "all-processes";

  return (
    <section className="process-list" aria-labelledby={heading}>
      <div className="process-heading">
        <h2 id={heading}>{preview ? "Top processes" : "Process groups"}</h2>
        {!preview && <input type="search" aria-label="Filter processes" placeholder="Filter processes" value={filter}
          onChange={event => { setFilter(event.target.value); setPage(0); }} />}
      </div>
      {rows.length ? (
        <div className="table-scroll">
          <table className="system-table process-table">
            <thead><tr>{columns.map(([key, label, title]) => (
              <th key={key} scope="col" title={title}
                aria-sort={sort.key === key ? (sort.ascending ? "ascending" : "descending") : undefined}>
                {preview ? label : <button onClick={() => {
                  setSort({ key, ascending: sort.key === key ? !sort.ascending : key === "name" });
                  setPage(0);
                }}>
                  {label} {sort.key === key && <span aria-hidden="true">{sort.ascending ? "↑" : "↓"}</span>}
                </button>}
              </th>
            ))}</tr></thead>
            <tbody>{rows.map(group => (
              <tr key={group.name.toLowerCase()}>
                <th scope="row">
                  <div className="process-name">
                    <span className="process-avatar" aria-hidden="true">{group.name.slice(0, 1).toUpperCase()}</span>
                    <span>{group.name}<small className="details">{group.count} {group.count === 1 ? "process" : "processes"}</small></span>
                  </div>
                </th>
                <td>
                  {percent(group.cpuPercent, 1)}
                  <UsageMeter used={group.cpuPercent ?? 0} total={100} />
                </td>
                <td>{bytes(group.workingSetBytes)}</td>
                <td>{bytes(group.ioBytesPerSecond, true)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="details">{groups ? "No matching processes" : "Process readings unavailable"}</p>}
      {!preview && matches.length > pageSize && (
        <div className="process-pages">
          <span className="details">{start + 1}–{start + rows.length} of {matches.length} groups</span>
          <button className="action" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>Previous</button>
          <button className="action" disabled={start + pageSize >= matches.length} onClick={() => setPage(activePage + 1)}>Next</button>
        </div>
      )}
    </section>
  );
}
