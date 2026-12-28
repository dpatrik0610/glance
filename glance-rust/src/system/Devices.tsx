import { Icon } from "../Icon";
import { bytes } from "./format";
import type { Snapshot } from "./useSystem";

export function UsageMeter({ used, total }: { used: number; total: number }) {
  return <div className="meter" aria-hidden="true"><div style={{ width: (100 * used / total) + "%" }} /></div>;
}

export function Network({ adapters }: { adapters?: Snapshot["adapters"] }) {
  return (
    <section className="panel" aria-labelledby="network-adapters">
      <h2 id="network-adapters"><Icon name="network" />Active adapters</h2>
      {adapters?.length ? (
        <div className="table-scroll"><table className="system-table">
          <thead><tr><th scope="col">Adapter</th><th scope="col">Receive</th><th scope="col">Send</th></tr></thead>
          <tbody>{adapters.map(adapter => (
            <tr key={adapter.id}>
              <th scope="row">{adapter.name || "Adapter " + adapter.id}</th>
              <td>{bytes(adapter.receivedBytesPerSecond, true)}</td>
              <td>{bytes(adapter.sentBytesPerSecond, true)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="details">{adapters ? "No active adapters" : "Adapter readings unavailable"}</p>}
    </section>
  );
}
