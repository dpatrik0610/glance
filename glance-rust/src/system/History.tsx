import { useEffect, useState } from "react";
import { historySamples, ranges, type AnalysisRange } from "../analysis/usageAnalysis";
import { readUsage, usageChanges } from "../analysis/usageStore";
import { Loader } from "../components/Loader";
import { HistoryPlot } from "./HistoryPlot";
import type { HistoryMetric, HistorySample } from "./usageHistory";

const metrics = [
  ["cpu", "CPU load"], ["gpu", "GPU load"],
  ["cpuTemperature", "CPU temperature"], ["gpuTemperature", "GPU temperature"],
  ["memory", "Memory"], ["disk", "Disk I/O"], ["download", "Download"], ["upload", "Upload"],
] as const;
const savedRanges = ranges.filter(range => range.label !== "6h");
const options = ["60s", ...savedRanges.map(option => option.label)] as const;
export type HistoryRange = "60s" | typeof savedRanges[number]["label"];

function useSavedHistory(range?: AnalysisRange) {
  const [result, setResult] = useState<{
    range: AnalysisRange;
    samples: HistorySample[];
    step: number;
    writeFailed: boolean;
  } | null>();
  useEffect(() => {
    if (!range) return;
    let version = 0;
    const update = async () => {
      const current = ++version;
      try {
        const { usage, writeFailed } = await readUsage(range);
        if (version !== current) return;
        setResult({ range, samples: usage.samples ? historySamples(usage) : [], step: usage.step, writeFailed });
      } catch {
        if (version === current) setResult(null);
      }
    };
    void update();
    usageChanges.addEventListener("change", update);
    return () => {
      version++;
      usageChanges.removeEventListener("change", update);
    };
  }, [range]);
  return result && result.range !== range ? undefined : result;
}

export function History({ live, target, range, onRange }: {
  live: HistorySample[];
  target?: HistoryMetric;
  range: HistoryRange;
  onRange: (range: HistoryRange) => void;
}) {
  const saved = useSavedHistory(savedRanges.find(option => option.label === range));
  const missingTarget = target && saved !== undefined &&
    !saved?.samples.some(sample => sample[target] !== null) && live.some(sample => sample[target] !== null);
  const activeRange = missingTarget ? "60s" : range;
  const recent = activeRange === "60s";
  const samples = recent ? live : saved?.samples;
  return (
    <section aria-label="System usage history">
      <div className="history-toolbar">
        <div className="details" role="status">
          {!recent && saved === undefined ? <Loader label="Loading history…" />
            : !recent && saved === null ? "Saved history unavailable."
            : !recent && saved?.writeFailed ? "Could not save the latest reading."
            : !samples?.length ? recent ? "No usage samples yet." : "One sample is saved per minute."
            : null}
        </div>
        <div className="history-options" role="group" aria-label="History time range">
          {options.map(option => <button key={option} aria-pressed={option === activeRange}
            onClick={() => onRange(option)}>{option}</button>)}
        </div>
      </div>
      {!!samples?.length && <div className="system-history">
        {metrics.map(([metric, label]) => {
          if ((metric === "cpuTemperature" || metric === "gpuTemperature") &&
            !samples.some(sample => sample[metric] !== null)) return null;
          return <HistoryPlot key={activeRange + metric} metric={metric} label={label} samples={samples}
            range={activeRange} step={recent ? undefined : saved?.step} spotlight={metric === target} />;
        })}
      </div>}
    </section>
  );
}
