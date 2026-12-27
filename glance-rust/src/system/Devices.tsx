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

export function Disks({ snapshot }: { snapshot?: Snapshot }) {
  const { volumes, performance } = snapshot ?? {};
  return (
    <section className="panel" aria-labelledby="disk-drives">
      <h2 id="disk-drives"><Icon name="disk" />Fixed drives</h2>
      <p className="details disk-rates">
        <span>Read {bytes(performance?.diskReadBytesPerSecond, true)}</span>
        <span>Write {bytes(performance?.diskWriteBytesPerSecond, true)}</span>
      </p>
      {volumes?.length ? (
        <ul className="volumes">{volumes.map(volume => (
          <li key={volume.drive}>
            <div className="details">
              <strong>{volume.drive}</strong>
              <span>{bytes(volume.freeBytes)} free of {bytes(volume.totalBytes)}</span>
            </div>
            <UsageMeter used={volume.totalBytes - volume.freeBytes} total={volume.totalBytes} />
          </li>
        ))}</ul>
      ) : <p className="details">{volumes ? "No fixed drives found" : "Drive capacity unavailable"}</p>}
    </section>
  );
}
