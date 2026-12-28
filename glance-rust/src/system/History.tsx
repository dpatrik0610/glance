import { useState } from "react";
import { HistoryPlot } from "./HistoryPlot";
import type { HistoryMetric, HistorySample } from "./usageHistory";

const metrics = [
  ["cpu", "CPU"], ["gpu", "GPU"], ["memory", "Memory"],
  ["cpuTemperature", "CPU temperature"], ["gpuTemperature", "GPU temperature"],
  ["disk", "Disk throughput"], ["download", "Download"], ["upload", "Upload"],
] as const;

export function History({ samples }: { samples: HistorySample[] }) {
  const [inspection, setInspection] = useState<{ metric: HistoryMetric; at: number }>();
  function inspect(metric: HistoryMetric, at?: number) {
    setInspection(previous => {
      if (at === undefined) return previous?.metric === metric ? undefined : previous;
      return previous?.metric === metric && previous.at === at ? previous : { metric, at };
    });
  }

  if (!samples.length) return <p className="details">No usage samples yet.</p>;

  return (
    <section className="system-history" aria-label="System usage history">
      <p className="details">Last 60 seconds of this session. Hover over a chart or use the arrow keys to inspect a sample.</p>
      {metrics.map(([metric, label]) => {
        if ((metric === "cpuTemperature" || metric === "gpuTemperature") &&
          !samples.some(sample => sample[metric] !== null)) return null;
        return <HistoryPlot key={metric} metric={metric} label={label} samples={samples}
          selectedAt={inspection?.metric === metric ? inspection.at : undefined} onInspect={inspect} />;
      })}
    </section>
  );
}
