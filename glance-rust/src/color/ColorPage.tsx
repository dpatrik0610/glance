import { ScreenPicker } from "./ScreenPicker";
import { copyText } from "../components/CopyFeedback";
import { useState } from "react";
import { Icon } from "../Icon";
import { ColorWheel } from "../components/ColorWheel";
import { hexToHsv, hsvToHex } from "../components/color";
import { Page } from "../layout/Page";
import { describeColor, grade, parseColor } from "./colors";
import "./color.css";

const storageKey = "glance.recentColors";
function readRecent(): string[] {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(data)) return data.filter(c => typeof c === "string" && /^#[\dA-F]{6}$/.test(c)).slice(0, 12);
  } catch { /* Storage may be disabled. */ }
  return [];
}

export default function ColorPage() {
  const [recent, setRecent] = useState(readRecent);
  const [color, setColor] = useState(() => hexToHsv(recent[0] ?? "#FF6A3D"));
  const [draft, setDraft] = useState<string>();
  const [status, setStatus] = useState("");
  const hex = hsvToHex(color).toUpperCase();
  const { formats, contrast, palettes } = describeColor(hex);

  function remember(value: string) {
    if (recent[0] === value) return;
    const next = [value, ...recent.filter(c => c !== value)].slice(0, 12);
    setRecent(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch { setStatus("Recent colors could not be saved."); }
  }

  function apply(input: string) {
    const value = parseColor(input);
    setDraft(undefined);
    if (!value) return setStatus("Enter a hex or RGB color.");
    setColor(hexToHsv(value));
    setStatus("");
    remember(value);
  }

  function copy(text: string) {
    remember(hex);
    void copyText(text);
  }

  return <Page title="Color">
    <div className="color-tool">
      <section>
        <div onPointerUp={() => remember(hex)} onKeyUp={() => remember(hex)}>
          <ColorWheel color={color} onChange={next => { setColor(next); setStatus(""); }} />
        </div>
        <div className="color-entry">
          <input type="color" aria-label="Open color picker" value={hex} onChange={e => apply(e.target.value)} />
          <input aria-label="Hex or RGB color" title="Enter #f60, #FF6600 or 255 102 0" spellCheck={false}
            value={draft ?? hex} onChange={e => setDraft(e.target.value)}
            onBlur={() => { if (draft !== undefined) apply(draft); }}
            onKeyDown={e => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setDraft(undefined);
            }} />
          <button title="Copy hex" aria-label="Copy hex" onClick={() => copy(hex)}><Icon name="copy" /></button>
        </div>
        <ScreenPicker apply={apply} setStatus={setStatus} />
        {recent.length > 0 && <>
          <h2>Recent</h2>
          <div className="color-recent">
            {recent.map(value => <button key={value} title={value} aria-label={"Use " + value}
              style={{ backgroundColor: value }} onClick={() => apply(value)} />)}
          </div>
        </>}
        <p role="status">{status}</p>
      </section>
      <section>
        <h2>Values</h2>
        {Object.entries(formats).map(([name, value]) =>
          <button className="color-value" key={name} onClick={() => copy(value)} title={"Copy " + name}>
            <span>{name}</span><code>{value}</code><Icon name="copy" />
          </button>)}
        <h2>Text contrast · WCAG</h2>
        <div className="color-contrast">
          {Object.entries(contrast).map(([bg, ratio]) =>
            <div key={bg} style={{ background: bg, color: bg === "white" ? "#444" : "#ccc" }}>
              <strong style={{ color: hex }}>Aa Sample text</strong>
              {ratio.toFixed(2)}:1 · {grade(ratio)} · on {bg}
            </div>)}
        </div>
      </section>
      <section className="color-palettes">
        <h2>Palettes</h2>
        <p>Click to copy · Double-click or press Shift + Enter to use a color</p>
        {Object.entries(palettes).map(([name, values]) =>
          <div key={name}>
            <span>{name}</span>
            {values.map((value, i) =>
              <button key={i} onClick={e => e.shiftKey || e.detail === 2 ? apply(value) : copy(value)}>
                <span style={{ backgroundColor: value }} />{value}
              </button>)}
          </div>)}
      </section>
    </div>
  </Page>;
}
