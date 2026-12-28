import { Icon } from "../Icon";
import { UsageMeter } from "./Devices";
import { bytes, percent, temperature } from "./format";
import type { Snapshot } from "./useSystem";
import { adapterRate, type HistorySample } from "./usageHistory";
import { UsageChart } from "./UsageChart";

interface OverviewProps {
  snapshot?: Snapshot;
  history: HistorySample[];
}

function Temperature({ value, sensor }: { value?: number | null; sensor: string }) {
  if (value == null) return null;
  return (
    <p className="details metric-temperature" title={sensor}>
      <Icon name="temperature" /><span>Temperature {temperature(value)}</span>
    </p>
  );
}

export function Overview({ snapshot, history }: OverviewProps) {
  const total = snapshot?.totalBytes;
  const free = snapshot?.availableBytes;
  const used = total && free != null ? total - free : null;
  const volume = snapshot?.volumes?.find(drive => !drive.removable);
  const download = adapterRate(snapshot?.adapters, "receivedBytesPerSecond");
  const upload = adapterRate(snapshot?.adapters, "sentBytesPerSecond");

  return (
    <div className="system-summary">
      <section className="panel metric">
        <h2><Icon name="cpu" />CPU</h2>
        <div className="reading">{percent(snapshot?.cpuPercent)}</div>
        <UsageChart samples={history} metric="cpu" />
        <p className="details">{snapshot?.logicalProcessors ?? "—"} logical processors</p>
        <Temperature value={snapshot?.temperatures?.cpuCelsius} sensor="CPU temperature" />
      </section>
      <section className="panel metric">
        <h2><Icon name="monitor" />GPU</h2>
        <div className="reading">{percent(snapshot?.performance.gpuPercent)}</div>
        <UsageChart samples={history} metric="gpu" />
        <p className="details" title="Busiest GPU engine and dedicated memory in use">{bytes(snapshot?.performance.dedicatedGpuBytes)} VRAM used</p>
        <Temperature value={snapshot?.temperatures?.gpuCelsius} sensor="Hottest GPU adapter reading" />
      </section>
      <section className="panel metric">
        <h2><Icon name="network" />Network</h2>
        <div className="reading">{bytes(download, true)}</div>
        <p className="details">Download</p>
        <p className="details metric-foot">Upload {bytes(upload, true)}</p>
      </section>
      <section className="panel metric">
        <h2><Icon name="memory" />Memory</h2>
        <div className="reading">{percent(total && used != null ? 100 * used / total : null)}</div>
        <UsageMeter used={used ?? 0} total={total || 1} />
        <p className="details">{bytes(used)} of {bytes(total)} used</p>
        <p className="details">{bytes(free)} available</p>
        <Temperature value={snapshot?.temperatures?.memoryCelsius} sensor="Memory module temperature" />
      </section>
      <section className="panel metric">
        <h2><Icon name="disk" />Disk {volume?.drive}</h2>
        <div className="reading">{bytes(volume?.freeBytes)}</div>
        <UsageMeter used={volume ? volume.totalBytes - volume.freeBytes : 0} total={volume?.totalBytes || 1} />
        <p className="details">Free of {bytes(volume?.totalBytes)}</p>
        <p className="details">Read {bytes(snapshot?.performance.diskReadBytesPerSecond, true)}<br />
          Write {bytes(snapshot?.performance.diskWriteBytesPerSecond, true)}</p>
        <Temperature value={snapshot?.temperatures?.storageCelsius} sensor="Hottest physical drive temperature" />
      </section>
    </div>
  );
}
