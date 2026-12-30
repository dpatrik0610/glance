import { Loader } from "../components/Loader";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../components/CopyFeedback";
import { Icon } from "../Icon";
import { invoke } from "@tauri-apps/api/core";
import { Page, TabPanel } from "../layout/Page";
import { compareTabs } from "../layout/pages";
import { usePages } from "../layout/PageSettings";
import { Duplicates } from "./Duplicates";
import { FolderCompare } from "./FolderCompare";
import { DropCard } from "./DropCard";
import type { Comparison } from "./compare";
import "./compare.css";

function FilePicker({ side, file, onPick }: {
  side: string;
  file?: File;
  onPick: (first: File, second?: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <DropCard side={side} kind="file" value={file?.name} onPick={() => input.current?.click()}
        onDrop={([first, second]) => onPick(first, second)} />
      <input hidden ref={input} type="file" multiple
        onChange={event => {
          const files = event.target.files;
          if (files?.length) onPick(files[0], files[1]);
          event.target.value = "";
        }} />
    </>
  );
}

export default function ComparePage() {
  const { enabled } = usePages();
  const tabs = compareTabs.filter(tab => enabled(tab.id));
  const [selected, select] = useState(tabs[0].id);
  useEffect(() => () => { void invoke("compare_clear", { reset: true, closing: true }); }, []);
  const [[left, right], setFiles] = useState<[File?, File?]>([]);
  const [result, setResult] = useState<Comparison>();
  const patch = result?.patch;
  useEffect(() => {
    setResult(undefined);
    if (!left || !right) return;
    const worker = new Worker(new URL("./compare.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<Comparison>) => {
      setResult(data);
      worker.terminate();
    };
    worker.onerror = () => setResult({ summary: "Couldn’t compare these files." });
    worker.postMessage([left, right]);
    return () => worker.terminate();
  }, [left, right]);

  return (
    <Page title="Compare" tabs={tabs} selected={selected} onSelect={select}>
      <TabPanel id="compare-files" active={selected === "compare-files"}>
      <section className="compare-page">
        <div className="compare-pickers">
          <FilePicker side="Left" file={left} onPick={(a, b) => setFiles([a, b ?? right])} />
          <button title="Swap files" aria-label="Swap files" disabled={!left && !right}
            onClick={() => setFiles([right, left])}><Icon name="compare" /></button>
          <FilePicker side="Right" file={right} onPick={(a, b) => setFiles(b ? [a, b] : [left, a])} />
        </div>
        <section className="compare-output" aria-label="File comparison results">
        <div className="compare-status">
          <span role="status">{result?.summary ?? (left && right ? <Loader label="Comparing…" /> : "File differences will appear here.")}</span>
          {patch && <button onClick={() => copyText(patch)}><Icon name="copy" />Copy diff</button>}
          {(left || right) && <button onClick={() => setFiles([])}>Clear</button>}
        </div>
        {result?.rows && <div className="compare-diff" tabIndex={0} aria-label="File differences">
          {result.rows.map(({ left, right, text }, index) => (
            <div key={index} data-kind={text[0]}><span>{left}</span><span>{right}</span>{text}</div>
          ))}
        </div>}
        </section>
      </section>
      </TabPanel>
      {enabled("compare-folders") && <TabPanel id="compare-folders" active={selected === "compare-folders"}>
        <FolderCompare onDiff={enabled("compare-files") ? files => {
          setFiles(files);
          select("compare-files");
        } : undefined} />
      </TabPanel>}
      {enabled("compare-duplicates") && <TabPanel id="compare-duplicates" active={selected === "compare-duplicates"}>
        <Duplicates />
      </TabPanel>}
    </Page>
  );
}
