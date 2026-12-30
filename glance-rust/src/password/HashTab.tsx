import { Loader } from "../components/Loader";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../components/CopyFeedback";
import { Icon } from "../Icon";
import { algorithms, type Algorithm } from "./algorithms";

export function HashTab() {
  const input = useRef<HTMLTextAreaElement>(null);
  const [algorithm, setAlgorithm] = useState<Algorithm | "">("SHA-256");
  const [pending, setPending] = useState(false);
  const [results, setResults] = useState<Record<string, string> | null>();

  useEffect(() => {
    if (!pending) return;
    const worker = new Worker(new URL("./hash.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = event => {
      setResults(event.data);
      setPending(false);
    };
    worker.onerror = () => {
      setResults(null);
      setPending(false);
    };
    // Match Windows line endings from the original text box.
    worker.postMessage([input.current!.value.replace(/\n/g, "\r\n"), algorithm || undefined]);
    return () => worker.terminate();
  }, [pending, algorithm]);

  function clearResults() {
    setPending(false);
    setResults(undefined);
  }

  return (
    <section className="hash-page">
      <label className="hash-actions">Algorithm
        <select value={algorithm} onChange={event => {
          clearResults();
          setAlgorithm(event.target.value as Algorithm | "");
        }}>
          {algorithms.map(name => <option key={name}>{name}</option>)}
          <option value="">All algorithms</option>
        </select>
      </label>
      <label>Text to hash
        <textarea ref={input} rows={3} spellCheck={false} autoComplete="off" onChange={clearResults} />
      </label>
      <div className="hash-actions">
        <span className="details" role="status">
          {results === null ? "Couldn’t hash text. Try again." : "UTF-8 · Windows line endings"}
        </span>
        <button className="primary" disabled={pending} onClick={() => {
          setResults(undefined);
          setPending(true);
        }}>{pending ? <Loader label="Hashing…" /> : "Hash text"}</button>
      </div>
      {results && <div className="hash-results" tabIndex={0} role="region" aria-label="Hashes">
        <p className="details">Copied hashes clear from the clipboard after 30 seconds.</p>
        {Object.entries(results).map(([name, value]) => (
          <div key={name}>
            <div className="hash-actions">
              <strong>{name}</strong>
              <button disabled={!value} aria-label={"Copy " + name} onClick={() => copyText(value, { secret: true })}>
                <Icon name="copy" />Copy
              </button>
            </div>
            <code>{value || "(empty)"}</code>
          </div>
        ))}
      </div>}
    </section>
  );
}
