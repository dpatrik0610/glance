import { copyText } from "../components/CopyFeedback";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../Icon";
import { Page } from "../layout/Page";
import { checkJson, formatJson } from "./json";
import "./json.css";

const lineHeight = 22;

export default function JsonPage() {
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [height, setHeight] = useState(0);
  const [top, setTop] = useState(0);
  const { valid, message, problem } = useMemo(() => checkJson(text), [text]);
  const lines = useMemo(() => (text.match(/\n/g)?.length ?? 0) + 1, [text]);
  const first = Math.floor(top / lineHeight) + 1;
  const visible = Math.min(lines - first + 1, Math.ceil(height / lineHeight) + 1);

  useLayoutEffect(() => {
    const input = box.current!;
    const observer = new ResizeObserver(() => setHeight(input.clientHeight));
    observer.observe(input);
    return () => observer.disconnect();
  }, []);

  function replace(indent: boolean) {
    const input = box.current!;
    const next = formatJson(text, indent);
    input.focus();
    input.select();
    // WebView2 preserves the editor's undo stack for insertText.
    if (!document.execCommand("insertText", false, next)) setText(next);
    input.setSelectionRange(0, 0);
    input.scrollTo(0, 0);
  }

  function goToError() {
    if (!problem) return;
    const input = box.current!;
    input.focus();
    input.setSelectionRange(problem.offset, problem.offset + 1);
    input.scrollTop = (problem.line - 1) * lineHeight - input.clientHeight / 2;
  }

  return (
    <Page title="JSON">
      <section className="json-page">
        <div className="json-toolbar">
          <div role="status" title={message}>
            {problem ? <button className="danger" onClick={goToError}>{message}</button>
              : <span>{valid && <Icon name="check" />} {message}</span>}
          </div>
          {problem && <button onClick={goToError}>Go to error</button>}
          <button disabled={!valid} onClick={() => replace(false)}>Minify</button>
          <button disabled={!valid} onClick={() => replace(true)}>Format</button>
          <button className="primary" disabled={!text} onClick={() => copyText(text)}><Icon name="copy" />Copy</button>
        </div>
        <div className="json-editor" style={{ lineHeight: lineHeight + "px" }}>
          <div className="json-lines" aria-hidden="true" style={{ width: String(lines).length + 4 + "ch" }}>
            <div style={{ transform: `translateY(-${top % lineHeight}px)` }}>
              {Array.from({ length: visible }, (_, i) =>
                <div key={first + i} className={first + i === problem?.line ? "danger" : undefined}>{first + i}</div>)}
            </div>
          </div>
          <textarea ref={box} aria-label="JSON" aria-invalid={!!problem} placeholder="Paste or type JSON"
            spellCheck={false} wrap="off" value={text} onScroll={event => setTop(event.currentTarget.scrollTop)}
            onChange={event => setText(event.target.value)}
            style={problem ? { backgroundPositionY: (problem.line - 1) * lineHeight + 10 - top } : undefined} />
        </div>
      </section>
    </Page>
  );
}
