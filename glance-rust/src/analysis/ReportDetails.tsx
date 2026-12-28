import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader } from "../components/Loader";
import { readReportDetail, severityLabel, type WindowsReport } from "./reports";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

export function ReportDetails({ report, onClose }: { report: WindowsReport; onClose: () => void }) {
  const back = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState<string | null>();
  const [copyStatus, setCopyStatus] = useState("");

  useLayoutEffect(() => { back.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    void readReportDetail(report).then(
      detail => { if (active) setMessage(detail.message); },
      () => { if (active) setMessage(null); },
    );
    return () => { active = false; };
  }, [report]);

  const source = `${report.channel} · ${report.provider} · Event ${report.eventId}`;
  async function copy() {
    const text = [report.title, source, report.meaning, report.advice, message].filter(Boolean).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("Copied.");
    } catch {
      setCopyStatus("Couldn’t copy the report.");
    }
  }

  return (
    <div className="analysis-report-body" role="region" aria-label={report.title} onKeyDown={event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }}>
      <div className="analysis-report-back">
        <button ref={back} type="button" className="analysis-action" onClick={onClose}>← All reports</button>
        <span data-severity={report.severity} className="analysis-report-severity">{severityLabel[report.severity]}</span>
      </div>
        <h2>{report.title}</h2>
        <p className="details">{source}</p>
        <p>{report.meaning}</p>
        {report.advice && <section><h3>What to do</h3><p>{report.advice}</p></section>}
        <section>
          <h3>{report.count === 1 ? "When it happened" : `${report.count} occurrences`}</h3>
          {report.count > report.recentAtMs.length && <p className="details">First seen {date.format(report.firstAtMs)}</p>}
          <ul className="analysis-report-times">
            {report.recentAtMs.map(at => <li key={at}><time dateTime={new Date(at).toISOString()}>{date.format(at)}</time></li>)}
          </ul>
        </section>
        <section>
          <h3>Windows event message</h3>
          {message === undefined ? <Loader label="Loading event message…" />
            : message ? <pre>{message}</pre> : <p className="details">Windows has no message available for this event.</p>}
        </section>
        <footer>
          <button type="button" className="analysis-action" onClick={() => void copy()}>Copy report</button>
          <span className="details" role="status">{copyStatus}</span>
        </footer>
    </div>
  );
}
