import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader } from "../components/Loader";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import { bytes, percent } from "../system/format";
import { AnalysisTrend } from "./AnalysisTrend";
import { ReportDetails } from "./ReportDetails";
import {
  openWindowsTool, readReports, readStability, severityLabel,
  type StabilityScore, type WindowsReport, type WindowsReports, type WindowsTool,
} from "./reports";
import {
  collectUsage, ranges, resourceLabels, resources, type AnalysisRange, type UsageAnalysis,
} from "./usageAnalysis";
import { readUsage, usageChanges } from "./usageStore";
import type { Resource } from "../system/usageHistory";
import "./analysis.css";

const noReports: WindowsReport[] = [];
const noScores: StabilityScore[] = [];
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
type UsageResult = Awaited<ReturnType<typeof readUsage>>;

function duration(minutes: number) {
  if (minutes < 120) return `${minutes} min`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} h`;
  return `${(minutes / 1440).toFixed(1)} d`;
}

function amount(resource: Resource, value: number) {
  if (resource === "memory") return bytes(value);
  if (resource === "disk") return bytes(value, true);
  return percent(value, 1);
}

function useAnalysis(range: AnalysisRange, refresh: number, desktop: boolean) {
  const [usage, setUsage] = useState<UsageResult | null>();
  const [reports, setReports] = useState<WindowsReports | null>();
  const [scores, setScores] = useState<StabilityScore[] | null>();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    function settle<T>(request: Promise<T>, apply: (data: T | null) => void) {
      return request.then(data => { if (active) apply(data); }, () => { if (active) apply(null); });
    }
    let usageRequest = 0;
    function updateUsage() {
      const request = ++usageRequest;
      return settle(readUsage(range), result => { if (request === usageRequest) setUsage(result); });
    }
    const requests = [updateUsage()];
    if (desktop) requests.push(settle(readReports(range.hours), setReports), settle(readStability(range.hours), setScores));
    void Promise.all(requests).finally(() => { if (active) setLoading(false); });
    if (range.hours <= 24) usageChanges.addEventListener("change", updateUsage);
    return () => {
      active = false;
      usageChanges.removeEventListener("change", updateUsage);
    };
  }, [desktop, range, refresh]);

  return { usage, reports, scores, loading: loading || usage === undefined, startRefresh: () => setLoading(true) };
}

function Summary({ usage, reports, scores, controls }: {
  usage?: UsageAnalysis;
  reports?: WindowsReports | null;
  scores?: StabilityScore[] | null;
  controls: ReactNode;
}) {
  const serious = reports?.reports.filter(report => report.severity === "serious") ?? [];
  const issues = reports?.reports.filter(report => report.severity !== "minor") ?? [];
  const issueCount = issues.reduce((count, row) => count + row.count, 0);
  const limitedLogs = reports && (reports.truncated || reports.unavailableChannels.length > 0);
  const score = scores?.reduce<StabilityScore | undefined>((latest, item) => !latest || item.atMs > latest.atMs ? item : latest, undefined);
  const strained = usage?.strainSamples ? 100 * usage.strained / usage.strainSamples : null;
  const verdict = serious.length ? "Needs attention"
    : strained !== null && strained >= 5 ? "High resource pressure"
      : issues.length ? "Windows reported issues"
        : strained !== null && reports && !limitedLogs ? "Looking good"
          : "System health";

  return (
    <section aria-label="System health summary">
      <div className="analysis-toolbar">
        <div className="analysis-verdict" data-severity={serious.length ? "serious" : issueCount || (strained ?? 0) >= 5 ? "problem" : undefined}>
          <span className="analysis-verdict-icon"><Icon name={verdict === "Looking good" ? "check" : "inspect"} /></span>
          <div>
            <h2>{verdict}</h2>
            {serious.length > 0 ? <p className="details">{serious.slice(0, 2).map(row => row.title).join(" · ")}</p>
              : usage?.culprit && (strained ?? 0) >= 5 ? <p className="details">Top consumer during strain · {usage.culprit}</p>
                : null}
          </div>
        </div>
        {controls}
      </div>
      <dl className="analysis-kpis">
        {(["cpu", "gpu", "memory"] as const).map(metric => {
          const reading = usage?.load[metric];
          return (
            <div key={metric} data-metric={metric}>
              <dt><span className="analysis-swatch" />{resourceLabels[metric]} average</dt><dd>{percent(reading?.average, 1)}</dd>
              <dd className="details">{reading && `Peak ${percent(reading.peak, 1)}`}</dd>
            </div>
          );
        })}
        <div title="CPU at 85% or higher, or memory at 90% or higher">
          <dt>Under strain</dt><dd>{percent(strained, 1)}</dd>
          <dd className="details">{usage?.strained ? `${duration(usage.strained)} under strain` : null}</dd>
        </div>
        <div>
          <dt>Windows issues</dt><dd>{reports ? `${limitedLogs ? "≥" : ""}${issueCount}` : "—"}</dd>
          <dd className="details">{serious.length > 0 && `${serious.length} serious groups`}</dd>
        </div>
        <div data-metric="stability">
          <dt><span className="analysis-swatch" />Stability</dt><dd>{score ? `${score.score.toFixed(1)} / 10` : "—"}</dd>
          <dd className="details">{score ? shortDate.format(score.atMs) : "Score unavailable"}</dd>
        </div>
      </dl>
    </section>
  );
}

function Consumers({ usage }: { usage: UsageAnalysis }) {
  const [resource, setResource] = useState<Resource>("cpu");
  const rows = usage.top[resource];
  return (
    <section className="analysis-section analysis-top" aria-label="Top resource consumers">
      <header className="analysis-section-heading">
        <h2>Top consumers</h2>
        <div className="analysis-options" role="group" aria-label="Consumer resource">
          {resources.map(key => <button key={key} type="button" aria-pressed={key === resource}
            onClick={() => setResource(key)}>{resourceLabels[key]}</button>)}
        </div>
      </header>
      {rows.length ? (
        <div className="analysis-table-scroll">
          <table className="analysis-consumers" data-metric={resource}>
            <thead><tr><th scope="col">Process group</th><th scope="col">Average</th><th scope="col">Peak</th><th scope="col" title="Minutes among the five heaviest groups">Active</th></tr></thead>
            <tbody>{rows.map(row => (
              <tr key={row.name}>
                <th scope="row">
                  {row.name}
                  <span className="analysis-consumer-bar" style={{ width: `${100 * row.average / rows[0].average}%` }} />
                </th>
                <td>{amount(resource, row.average)}</td>
                <td>{amount(resource, row.peak)}</td>
                <td>{duration(row.active)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="details">No process groups recorded for {resourceLabels[resource]} in this range.</p>}
      {rows.length > 0 && resource === "disk" && <p className="details">Includes cached and device I/O.</p>}
    </section>
  );
}

function Reports({ result, desktop, report, onSelect, onClose }: {
  result?: WindowsReports | null;
  desktop: boolean;
  report?: WindowsReport;
  onSelect: (report: WindowsReport) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<"issues" | "all">("issues");
  const [limit, setLimit] = useState(20);
  const [toolStatus, setToolStatus] = useState("");
  const rows = result?.reports.filter(item => filter === "all" || item.severity !== "minor") ?? [];
  async function open(tool: WindowsTool) {
    setToolStatus("");
    try {
      await openWindowsTool(tool);
    } catch {
      setToolStatus(tool === "eventViewer" ? "Couldn’t open Event Viewer." : "Couldn’t open Reliability Monitor.");
    }
  }
  return (
    <section className="analysis-section analysis-reports" aria-label="Windows reports">
      {report && <ReportDetails key={report.key} report={report} onClose={onClose} />}
      <div hidden={!!report}>
      <header className="analysis-section-heading">
        <h2>Windows reports</h2>
        {result?.reports.some(item => item.severity === "minor") && (
          <button type="button" className="analysis-action" aria-pressed={filter === "all"}
            onClick={() => { setFilter(filter === "all" ? "issues" : "all"); setLimit(20); }}>Include minor</button>
        )}
      </header>
      {!desktop ? <p className="details">Open the desktop app to read Windows reports.</p>
        : result === undefined ? <Loader label="Reading Windows event logs…" />
          : result === null ? <p className="details" role="status">Windows event logs could not be read.</p>
            : <>
              {(result.truncated || result.unavailableChannels.length > 0) && (
                <p className="details" role="status">
                  {result.truncated && "Showing the most recent records available within the query limit. "}
                  {result.unavailableChannels.length > 0 && `Unable to read ${result.unavailableChannels.join(" and ")}.`}
                </p>
              )}
              {rows.length ? <ul className="analysis-report-list">
                {rows.slice(0, limit).map(row => (
                  <li key={row.key}>
                    <button type="button" data-severity={row.severity} aria-label={`${row.title}, ${severityLabel[row.severity]}`} onClick={() => onSelect(row)}>
                      <span className="analysis-report-description">
                        <strong title={row.title}>{row.title}</strong>
                        <span className="details" title={row.summary}>{row.summary}</span>
                      </span>
                      <span className="analysis-report-date details">
                        {row.count > 1 && <span title={`${row.count} occurrences`}>×{row.count}</span>}
                        <time dateTime={new Date(row.lastAtMs).toISOString()}>{shortDate.format(row.lastAtMs)}</time>
                      </span>
                    </button>
                  </li>
                ))}
              </ul> : <p className="details">{result.reports.length
                ? "No serious or noteworthy issues in the available logs." : "No matching reports in the available logs."}</p>}
              {rows.length > limit && <button type="button" className="analysis-action" onClick={() => setLimit(limit + 20)}>Show more</button>}
            </>}
      </div>
      {toolStatus && <p className="details" role="status">{toolStatus}</p>}
      {desktop && <footer className="analysis-tools">
        <button type="button" onClick={() => void open("eventViewer")}>Event Viewer</button>
        <button type="button" onClick={() => void open("reliability")}>Reliability Monitor</button>
      </footer>}
    </section>
  );
}

function Dashboard({ range, onRange }: { range: AnalysisRange; onRange: (range: AnalysisRange) => void }) {
  const desktop = isTauri();
  const [refresh, setRefresh] = useState(0);
  const { usage, reports, scores, loading, startRefresh } = useAnalysis(range, refresh, desktop);
  const [report, setReport] = useState<WindowsReport>();
  const reportTrigger = useRef<HTMLElement | null>(null);
  const empty = useMemo(() => collectUsage(range, Date.now()).finish(), [range, refresh]);

  useLayoutEffect(() => {
    if (!report) {
      reportTrigger.current?.focus();
      reportTrigger.current = null;
    }
  }, [report]);

  function showReport(selected: WindowsReport) {
    if (document.activeElement instanceof HTMLElement) reportTrigger.current = document.activeElement;
    setReport(selected);
  }

  return (
    <div className="analysis">
      <Summary usage={usage?.usage} reports={reports} scores={scores} controls={<div className="analysis-range">
        <div className="analysis-range-controls">
          <div className="analysis-options" role="group" aria-label="Analysis time range">
            {ranges.map(option => (
              <button type="button" key={option.label} aria-pressed={option === range} onClick={() => onRange(option)}>{option.label}</button>
            ))}
          </div>
          <button type="button" className="analysis-action" disabled={loading} aria-label="Refresh analysis" title="Refresh"
            onClick={() => { startRefresh(); setRefresh(value => value + 1); }}><Icon name="refresh" /></button>
        </div>
        {loading ? <Loader label="Analyzing…" /> :
          usage === null || usage?.writeFailed ? <p className="details" role="status">Local usage history could not be {usage === null ? "loaded" : "saved"}.</p>
            : usage?.usage.samples ? <p className="details">{duration(usage.usage.samples)} of samples</p> : null}
      </div>} />
      <div className="analysis-workspace">
        <AnalysisTrend usage={usage?.usage ?? empty} scores={scores ?? noScores} reports={reports?.reports ?? noReports} onReport={showReport} />
        <Consumers usage={usage?.usage ?? empty} />
        <Reports result={reports} desktop={desktop} report={report} onSelect={showReport} onClose={() => setReport(undefined)} />
      </div>
    </div>
  );
}

export default function AnalysisPage() {
  const [range, setRange] = useState<AnalysisRange>(ranges[2]);
  return <Page title="Analysis"><Dashboard key={range.label} range={range} onRange={setRange} /></Page>;
}
