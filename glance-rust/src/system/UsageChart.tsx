import { chartX, chartY, usagePath, type HistoryMetric, type HistorySample } from "./usageHistory";

export function UsageChart({ samples, metric, expanded = false, max = 100, duration, selected }: {
  samples: HistorySample[];
  metric: HistoryMetric;
  expanded?: boolean;
  max?: number;
  duration?: number;
  selected?: HistorySample;
}) {
  const latest = samples[samples.length - 1];
  const x = latest && selected ? chartX(selected.at, latest.at, duration) : null;
  const value = selected?.[metric];
  return (
    <svg className={expanded ? "sparkline history-chart" : "sparkline"} data-metric={metric} viewBox="0 0 120 30"
      preserveAspectRatio="none" aria-hidden="true">
      <path d={expanded ? "M0 2h120M0 15h120M0 28h120" : "M0 29h120"}
        className="sparkline-track" vectorEffect="non-scaling-stroke" />
      <path d={usagePath(samples, metric, max, duration)} vectorEffect="non-scaling-stroke" />
      {x !== null && <path d={`M${x} 2V28`} className="history-cursor" vectorEffect="non-scaling-stroke" />}
      {x !== null && value != null && (
        <path d={`M${x} ${chartY(value, max)}h0`} className="history-point" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}
