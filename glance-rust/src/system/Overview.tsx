import { Icon } from "../Icon";
import { UsageMeter } from "./Devices";
import { bytes, percent } from "./format";
import type { Snapshot } from "./useSystem";

function Sparkline({ values }: { values: (number | null)[] }) {
  let path = "";
  let next = "M";
  values.forEach((value, index) => {
    if (value === null) {
      next = "M";
      return;
    }
    const x = 119 - (values.length - 1 - index) * 2;
    const y = 28 - Math.max(0, Math.min(100, value)) * 0.26;
    path += next + x + " " + y.toFixed(1);
    next = "L";
  });

  return (
    <svg className="sparkline" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 29h120" className="sparkline-track" />
      <path d={path} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function adapterRate(adapters: Snapshot["adapters"] | undefined, key: "receivedBytesPerSecond" | "sentBytesPerSecond") {
  if (!adapters?.length || adapters.some(adapter => adapter[key] === null)) return null;
  return adapters.reduce((total, adapter) => total + (adapter[key] ?? 0), 0);
}

interface OverviewProps {
  snapshot?: Snapshot;
  history: { cpu: number | null; gpu: number | null }[];
}

export function Overview({ snapshot, history }: OverviewProps) {
  const total = snapshot?.totalBytes;
  const free = snapshot?.availableBytes;
  const used = total && free != null ? total - free : null;
  const volume = snapshot?.volumes?.[0];
  const download = adapterRate(snapshot?.adapters, "receivedBytesPerSecond");
  const upload = adapterRate(snapshot?.adapters, "sentBytesPerSecond");

  return (
    <div className="system-summary">
      <section className="panel metric">
        <h2><Icon name="cpu" />CPU</h2>
        <div className="reading">{percent(snapshot?.cpuPercent)}</div>
        <Sparkline values={history.map(sample => sample.cpu)} />
        <p className="details">{snapshot?.logicalProcessors ?? "—"} logical processors</p>
      </section>
      <section className="panel metric">
        <h2><Icon name="monitor" />GPU</h2>
        <div className="reading">{percent(snapshot?.performance.gpuPercent)}</div>
        <Sparkline values={history.map(sample => sample.gpu)} />
        <p className="details" title="Busiest GPU engine and dedicated memory in use">{bytes(snapshot?.performance.dedicatedGpuBytes)} VRAM used</p>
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
      </section>
      <section className="panel metric">
        <h2><Icon name="disk" />Disk {volume?.drive}</h2>
        <div className="reading">{bytes(volume?.freeBytes)}</div>
        <UsageMeter used={volume ? volume.totalBytes - volume.freeBytes : 0} total={volume?.totalBytes || 1} />
        <p className="details">Free of {bytes(volume?.totalBytes)}</p>
      </section>
    </div>
  );
}
