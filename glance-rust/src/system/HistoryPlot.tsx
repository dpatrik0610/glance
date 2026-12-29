import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useGeneral } from "../settings/GeneralSettings";
import { bytes, percent, temperature } from "./format";
import { chartX, percentMetrics, sampleAtPosition, type HistoryMetric, type HistorySample } from "./usageHistory";
import { UsageChart } from "./UsageChart";

const dateTime = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });

function positionReading(readout: HTMLDivElement | null) {
  const section = readout?.parentElement;
  const viewport = section?.closest(".page-content");
  if (!readout || !section || !viewport) return;
  const bounds = viewport.getBoundingClientRect();
  const top = section.getBoundingClientRect().top + 42;
  const bottom = bounds.bottom - readout.offsetHeight - 4;
  const visibleTop = Math.max(bounds.top + 4, Math.min(top, bottom));
  readout.style.top = `${42 + visibleTop - top}px`;
}

export const HistoryPlot = memo(function HistoryPlot({ metric, label, samples, range, step, spotlight }: {
  metric: HistoryMetric;
  label: string;
  samples: HistorySample[];
  range: string;
  step?: number;
  spotlight: boolean;
}) {
  const { fahrenheit } = useGeneral();
  const [selectedAt, setSelectedAt] = useState<number>();
  const plot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!spotlight) return;
    plot.current?.focus({ preventScroll: true });
    plot.current?.parentElement?.scrollIntoView({ block: "nearest" });
  }, [spotlight]);
  const duration = step && step * (samples.length - 1);
  const latest = samples[samples.length - 1];
  const selectedIndex = samples.findIndex(sample => sample.at === selectedAt);
  const selected = samples[selectedIndex];
  const percentage = percentMetrics.includes(metric);
  const thermal = metric === "cpuTemperature" || metric === "gpuTemperature";
  const format = (value: number | null) => value === null ? "Unavailable"
    : thermal ? temperature(value, fahrenheit) : percentage ? percent(value, 1) : bytes(value, true);
  const values = samples.flatMap(sample => sample[metric] ?? []);
  const average = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const peak = values.length ? Math.max(...values) : null;
  const max = percentage || thermal ? Math.max(100, peak ?? 0) : peak || 1;
  const inspected = selected ?? latest;
  const time = step ? dateTime.format(inspected.at) : clock.format(performance.timeOrigin + inspected.at);
  const value = metric === "memory" && inspected.memoryBytes !== null
    ? `${format(inspected.memory)} (${bytes(inspected.memoryBytes)})`
    : format(inspected[metric]);
  const resource = metric === "cpuTemperature" ? "cpu" : metric === "gpuTemperature" ? "gpu" : metric;
  const attributions = resource === "download" || resource === "upload" ? undefined : inspected.top?.[resource] ?? null;
  const cursor = chartX(inspected.at, latest.at, duration) / 1.2;

  function point(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const sample = sampleAtPosition(samples, (event.clientX - bounds.left) / bounds.width, step);
    setSelectedAt(sample?.[metric] == null ? undefined : sample.at);
  }

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const current = selectedIndex < 0 ? samples.length : selectedIndex;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": case "ArrowDown": next = Math.max(0, current - 1); break;
      case "ArrowRight": case "ArrowUp": next = Math.min(samples.length - 1, current + 1); break;
      case "Home": next = 0; break;
      case "End": next = samples.length - 1; break;
      case "Escape": setSelectedAt(undefined); return;
      default: return;
    }
    event.preventDefault();
    const direction = event.key === "Home" || event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : -1;
    while (samples[next] && samples[next][metric] === null) next += direction;
    if (samples[next]) setSelectedAt(samples[next].at);
  }

  return (
    <section className="panel history-metric" data-spotlight={spotlight} data-metric={metric}>
      <header>
        <h2>{label}</h2>
        <span className="details">{average === null ? "No data" : `Avg ${format(average)} · Peak ${format(peak)}`}</span>
      </header>
      <div ref={plot} className="history-plot" role="slider" tabIndex={0} aria-label={`${label} history sample`}
        aria-valuemin={1} aria-valuemax={samples.length} aria-valuenow={(selectedIndex < 0 ? samples.length - 1 : selectedIndex) + 1}
        aria-valuetext={`${time}, ${value}${attributions?.length ? `, ${attributions.map(row => row.name).join(", ")}` : ""}`}
        onPointerMove={point} onPointerDown={point}
        onPointerLeave={event => { if (event.pointerType !== "touch") setSelectedAt(undefined); }}
        onKeyDown={move} onBlur={() => setSelectedAt(undefined)}>
        <UsageChart samples={samples} metric={metric} expanded max={max} duration={duration} selected={selected} />
      </div>
      <div className="history-axis details" aria-hidden="true"><span>−{range}</span><span>Now</span></div>
      {selected && (
        <div className="history-reading" ref={positionReading} style={{
          "--history-offset": cursor > 50 ? `calc(${cursor}% - 236px)` : `calc(${cursor}% + 12px)`,
        } as CSSProperties}>
          <div className="history-reading-heading"><time>{time}</time><strong>{value}</strong></div>
          {attributions !== undefined && (
            attributions?.length ? (
              <>
                <p className="details">{metric === "disk" ? "Top process I/O (incl. cached and device I/O)" : "Top process groups"}</p>
                <ul>
                  {attributions.map(row => (
                    <li key={row.name}>
                      <span title={row.name}>{row.name}{(row.count ?? 0) > 1 && <small> ×{row.count}</small>}</span>
                      <strong>{metric === "memory" ? bytes(row.value) : thermal ? percent(row.value, 1) : format(row.value)}</strong>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="details">{attributions ? "No process usage recorded" : "Process readings unavailable"}</p>
          )}
        </div>
      )}
    </section>
  );
});
