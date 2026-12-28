import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader } from "../components/Loader";
import { Icon } from "../Icon";
import { bytes } from "./format";

interface ProcessDetail {
  pid: number;
  parentPid: number;
  threads: number;
  handles: number;
  workingSetBytes: number;
  privateBytes: number;
  startedAtMs: number | null;
  executable: string | null;
}

export function requestProcessDetails(name: string) {
  return invoke<ProcessDetail[]>("process_details", { name }).catch(() => null);
}

export function ProcessDetails({ name, request, onClose }: {
  name: string;
  request: ReturnType<typeof requestProcessDetails>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [results, setResults] = useState<ProcessDetail[] | null>();

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    void request.then(rows => { if (active) setResults(rows); });
    return () => { active = false; };
  }, [request]);

  return (
    <dialog ref={dialog} className="process-details" aria-label={`Process details for ${name}`} onClose={onClose}>
      <header className="process-details-header">
        <div>
          <h2>{name}</h2>
          <p className="details">{results?.length ? `${results.length} running ${results.length === 1 ? "instance" : "instances"}` : "Process details"}</p>
        </div>
        <form method="dialog">
          <button type="submit" className="process-details-close" aria-label="Close" title="Close" autoFocus>
            <Icon name="close" />
          </button>
        </form>
      </header>
      {results === undefined && <div className="process-details-status"><Loader label="Loading process details…" /></div>}
      {results === null && <p className="process-details-status" role="status">Process details unavailable.</p>}
      {results?.length === 0 && <p className="process-details-status" role="status">No instances of this process are still running.</p>}
      {results && results.length > 0 && (
        <ul className="process-instances">
          {results.map(row => (
            <li key={row.pid}>
              <h3 className="process-id"><span>PID</span> {row.pid}</h3>
              <dl>
                <div><dt>Parent PID</dt><dd>{row.parentPid}</dd></div>
                <div><dt>Threads</dt><dd>{row.threads}</dd></div>
                <div><dt>Handles</dt><dd>{row.handles}</dd></div>
                <div><dt>Working set</dt><dd>{bytes(row.workingSetBytes)}</dd></div>
                <div><dt>Private memory</dt><dd>{bytes(row.privateBytes)}</dd></div>
                <div><dt>Started</dt><dd>{row.startedAtMs === null ? "—" : new Date(row.startedAtMs).toLocaleString()}</dd></div>
                <div className="process-executable"><dt>Executable</dt><dd>{row.executable ?? "Unavailable"}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </dialog>
  );
}
