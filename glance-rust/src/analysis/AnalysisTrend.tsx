import { useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { percent } from "../system/format";
import { loadMetrics, resourceLabels, type UsageAnalysis } from "./usageAnalysis";
import type { StabilityScore, WindowsReport } from "./reports";

const series = [...loadMetrics, "stability"] as const;
type Series = typeof series[number];
const labels = { ...resourceLabels, stability: "Stability" };
const chartWidth = 1000;
const chartHeight = 180;
const plotTop = 4;
const plotHeight = chartHeight - 8;
const chartTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function y(value: number) {
  return plotTop + plotHeight * (1 - Math.min(100, Math.max(0, value)) / 100);
}

function format(key: Series, value: number | null) {
  return key === "stability" && value !== null ? `${value.toFixed(1)} / 10` : percent(value, 1);
}

function plotValues(usage: UsageAnalysis, scores: StabilityScore[]) {
  const sorted = [...scores].sort((a, b) => a.atMs - b.atMs);
  let score = -1;
  return usage.buckets.map(bucket => {
    while (sorted[score + 1]?.atMs < bucket.at + usage.step) score++;
    return {
      cpu: bucket.cpu, gpu: bucket.gpu, memory: bucket.memory,
      stability: sorted[score]?.score ?? null,
    };
  });
}

function plotPaths(values: ReturnType<typeof plotValues>) {
  return Object.fromEntries(series.map(key => {
    let path = "";
    let connected = false;
    for (const [index, row] of values.entries()) {
      const value = row[key];
      if (value === null) {
        connected = false;
        continue;
      }
      const x = ((index + 0.5) * chartWidth / values.length).toFixed(2);
      const py = y(key === "stability" ? value * 10 : value).toFixed(2);
      path += connected ? key === "stability" ? `H${x}V${py}` : `L${x} ${py}` : `M${x} ${py}h0`;
      connected = true;
    }
    return [key, path];
  }));
}

function EventTimeline({ usage, reports, onReport }: {
  usage: UsageAnalysis;
  reports: WindowsReport[];
  onReport: (report: WindowsReport) => void;
}) {
  const events = new Map<number, { report: WindowsReport; count: number; at: number }>();
  const bins = 48;
  for (const report of reports) {
    if (report.severity === "minor") continue;
    for (const at of report.timelineAtMs ?? report.recentAtMs) {
      if (at < usage.from || at >= usage.to) continue;
      const bin = Math.floor(bins * (at - usage.from) / (usage.to - usage.from));
      const existing = events.get(bin);
      const first = !existing || (report.severity === existing.report.severity
        ? at > existing.at : report.severity === "serious");
      events.set(bin, { report: first ? report : existing.report, count: (existing?.count ?? 0) + 1, at: first ? at : existing.at });
    }
  }
  if (!events.size) return null;
  return (
    <div className="analysis-event-lane" aria-label="Windows issues timeline">
      {[...events.entries()].sort((a, b) => a[0] - b[0]).map(([bin, { report, at, count }]) => (
        <button key={bin} type="button" className="analysis-event-marker" data-severity={report.severity}
          style={{ left: `${100 * (bin + 0.5) / bins}%` }}
          title={`${report.title} · ${chartTime.format(at)} · ${count} ${count === 1 ? "event" : "events"}`}
          onClick={() => onReport(report)}><span /></button>
      ))}
    </div>
  );
}

export function AnalysisTrend({ usage, scores, reports, onReport }: {
  usage: UsageAnalysis;
  scores: StabilityScore[];
  reports: WindowsReport[];
  onReport: (report: WindowsReport) => void;
}) {
  const [muted, setMuted] = useState<Series[]>([]);
  const [selected, setSelected] = useState<number>();
  const values = useMemo(() => plotValues(usage, scores), [usage, scores]);
  const paths = useMemo(() => plotPaths(values), [values]);
  const available = series.filter(key => paths[key]);
  const enabled = available.filter(key => !muted.includes(key));
  const visible = enabled.length ? enabled : available;
  const last = values.length - 1;
  const index = Math.min(last, selected ?? last);
  const chosen = values[index];
  const bucket = usage.buckets[index];
  const x = (index + 0.5) * chartWidth / values.length;
  const at = chartTime.format(bucket.at);
  const reading = visible.map(key => `${labels[key]} ${format(key, chosen[key])}`).join(", ");

  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const next = Math.floor((event.clientX - box.left) / box.width * values.length);
    setSelected(Math.max(0, Math.min(last, next)));
  }

  function move(event: KeyboardEvent<HTMLDivElement>) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": case "ArrowDown": next = Math.max(0, index - 1); break;
      case "ArrowRight": case "ArrowUp": next = Math.min(last, index + 1); break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      case "Escape": setSelected(undefined); return;
      default: return;
    }
    event.preventDefault();
    setSelected(next);
  }

  return (
    <section className="analysis-section analysis-load" aria-label="Load over time">
      <header className="analysis-section-heading">
        <h2>Load over time</h2>
        <div className="analysis-legend" aria-label="Visible graph layers">
          {available.map(key => (
            <button type="button" key={key} data-metric={key} aria-pressed={visible.includes(key)}
              disabled={visible.length === 1 && visible.includes(key)}
              onClick={() => setMuted(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key])}>
              <span className="analysis-swatch" />{labels[key]}
            </button>
          ))}
        </div>
      </header>
      {available.length ? (
        <>
          <div className="analysis-trend">
            <div className="analysis-scale" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
            <div className="analysis-trend-main">
              <div className="analysis-plot" role="slider" tabIndex={0} aria-label="Inspect load over time"
                aria-valuemin={1} aria-valuemax={values.length} aria-valuenow={index + 1}
                aria-valuetext={`${at}, ${reading || "No readings"}`} onKeyDown={move} onPointerDown={point}
                onFocus={() => setSelected(value => value ?? last)} onBlur={() => setSelected(undefined)}
                onPointerLeave={event => { if (event.pointerType !== "touch") setSelected(undefined); }}
                onPointerMove={event => { if (event.pointerType !== "touch") point(event); }}>
                <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} preserveAspectRatio="none" aria-hidden="true">
                  <path className="analysis-grid" d={`M0 ${y(100)}H${chartWidth} M0 ${y(50)}H${chartWidth} M0 ${y(0)}H${chartWidth}`}
                    vectorEffect="non-scaling-stroke" />
                  {visible.includes("cpu") && <path className="analysis-threshold" d={`M0 ${y(85)}H${chartWidth}`}
                    vectorEffect="non-scaling-stroke"><title>85% CPU strain threshold</title></path>}
                  {visible.map(key => <path className="analysis-series" key={key} data-metric={key} d={paths[key]}
                    vectorEffect="non-scaling-stroke" />)}
                  {selected !== undefined && <path className="analysis-cursor" d={`M${x} ${plotTop}v${plotHeight}`} vectorEffect="non-scaling-stroke" />}
                  {selected !== undefined && visible.map(key => {
                    const value = chosen[key];
                    return value === null ? null : <path key={key} className="analysis-series analysis-point"
                      data-metric={key} d={`M${x} ${y(key === "stability" ? value * 10 : value)}h0`} vectorEffect="non-scaling-stroke" />;
                  })}
                </svg>
              </div>
              <EventTimeline usage={usage} reports={reports} onReport={onReport} />
              <div className="analysis-axis details"><span>{chartTime.format(usage.from)}</span><span>Now</span></div>
            </div>
          </div>
          <div className="analysis-inspection" data-inspecting={selected !== undefined}>
            <time className="details" dateTime={new Date(bucket.at).toISOString()}>{at}</time>
            {visible.map(key => <span key={key} data-metric={key}><b>{labels[key]}</b> {format(key, chosen[key])}</span>)}
            {loadMetrics.filter(key => visible.includes(key) && bucket.top[key].length > 0).map(key => (
              <span className="analysis-inspection-apps details" key={key} data-metric={key}>
                <b>{labels[key]} apps</b> {bucket.top[key].slice(0, 3).map(row => row.name).join(" · ")}
              </span>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="analysis-chart-empty details">No readings in this range.</p>
          <EventTimeline usage={usage} reports={reports} onReport={onReport} />
        </>
      )}
    </section>
  );
}
