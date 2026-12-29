import { Icon } from "../Icon";
import { useGeneral } from "../settings/GeneralSettings";
import { UsageMeter } from "./Devices";
import { bytes, percent, temperature } from "./format";
import type { Snapshot } from "./useSystem";
import { adapterRate, type HistoryMetric, type HistorySample } from "./usageHistory";
import { UsageChart } from "./UsageChart";

interface OverviewProps {
  snapshot?: Snapshot;
  history: HistorySample[];
  onHistory?: (metric: HistoryMetric) => void;
}

function Temperature({ value, sensor, onClick }: { value?: number | null; sensor: string; onClick?: () => void }) {
  const { fahrenheit } = useGeneral();
  if (value == null) return null;
  const content = <><Icon name="temperature" /><span>Temperature {temperature(value, fahrenheit)}</span></>;
  return onClick
    ? <button className="details metric-temperature" title={sensor + " history"} onClick={onClick}>{content}</button>
    : <p className="details metric-temperature" title={sensor}>{content}</p>;
}

export function Overview({ snapshot, history, onHistory }: OverviewProps) {
  const total = snapshot?.totalBytes;
  const free = snapshot?.availableBytes;
  const used = total && free != null ? total - free : null;
  const volume = snapshot?.volumes?.find(drive => !drive.removable);
  const download = adapterRate(snapshot?.adapters, "receivedBytesPerSecond");
  const upload = adapterRate(snapshot?.adapters, "sentBytesPerSecond");

  function historyLink(metric: HistoryMetric, label: string) {
    return onHistory && <button className="metric-link" aria-label={label + " history"} onClick={() => onHistory(metric)} />;
  }

  return (
    <div className="system-summary">
      <section className="panel metric">
        {historyLink("cpu", "CPU")}
        <h2><Icon name="cpu" />CPU</h2>
        <div className="reading">{percent(snapshot?.cpuPercent)}</div>
        <UsageChart samples={history} metric="cpu" />
        <p className="details">{snapshot?.logicalProcessors ?? "—"} logical processors</p>
        <Temperature onClick={onHistory && (() => onHistory("cpuTemperature"))} value={snapshot?.temperatures?.cpuCelsius} sensor="CPU temperature" />
      </section>
      <section className="panel metric">
        {historyLink("gpu", "GPU")}
        <h2><Icon name="monitor" />GPU</h2>
        <div className="reading">{percent(snapshot?.performance.gpuPercent)}</div>
        <UsageChart samples={history} metric="gpu" />
        <p className="details" title="Busiest GPU engine and dedicated memory in use">{bytes(snapshot?.performance.dedicatedGpuBytes)} VRAM used</p>
        <Temperature onClick={onHistory && (() => onHistory("gpuTemperature"))} value={snapshot?.temperatures?.gpuCelsius} sensor="Hottest GPU adapter reading" />
      </section>
      <section className="panel metric">
        {historyLink("download", "Network")}
        <h2><Icon name="network" />Network</h2>
        <div className="reading">{bytes(download, true)}</div>
        <p className="details">Download</p>
        <p className="details metric-foot">Upload {bytes(upload, true)}</p>
      </section>
      <section className="panel metric">
        {historyLink("memory", "Memory")}
        <h2><Icon name="memory" />Memory</h2>
        <div className="reading">{percent(total && used != null ? 100 * used / total : null)}</div>
        <UsageMeter used={used ?? 0} total={total || 1} />
        <p className="details">{bytes(used)} of {bytes(total)} used</p>
        <p className="details">{bytes(free)} available</p>
        <Temperature value={snapshot?.temperatures?.memoryCelsius} sensor="Memory module temperature" />
      </section>
      <section className="panel metric">
        {historyLink("disk", "Disk")}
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
