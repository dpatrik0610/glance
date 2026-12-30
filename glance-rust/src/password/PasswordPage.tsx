import { useState } from "react";
import { copyText } from "../components/CopyFeedback";
import { Icon } from "../Icon";
import { Page, TabPanel } from "../layout/Page";
import { usePages } from "../layout/PageSettings";
import { passwordTabs } from "../layout/pages";
import { HashTab } from "./HashTab";
import { defaults, generate, groups } from "./generate";
import "./password.css";

export default function PasswordPage() {
  const { enabled } = usePages();
  const tabs = passwordTabs.filter(tab => enabled(tab.id));
  const [selected, select] = useState(tabs[0].id);

  return (
    <Page title="Password" tabs={tabs} selected={selected} onSelect={select}>
      {tabs.map(({ id }) => (
        <TabPanel key={id} id={id} active={selected === id}>
          {id === "password-generator" ? <Generator /> : <HashTab />}
        </TabPanel>
      ))}
    </Page>
  );
}

function Generator() {
  const [options, setOptions] = useState(defaults);
  const [{ value, bits }, setPassword] = useState(() => generate(defaults));
  const strength = bits < 50 ? "weak" : bits < 80 ? "okay" : "strong";
  const { enabled, length, avoidSimilar } = options;
  const onlyOne = enabled.filter(Boolean).length === 1;

  function update(changes: Partial<typeof options>) {
    const next = { ...options, ...changes };
    setPassword(generate(next));
    setOptions(next);
  }

  return (
    <section className="password-page page-settings" aria-label="Password generator">
      <output aria-label="Generated password" aria-live="off">{value}</output>
      <div className="password-actions">
        <div data-strength={strength}>
          <progress max={128} value={Math.min(bits, 128)} aria-label="Password strength" />
          ≈ {Math.round(bits)} bits · {strength}
        </div>
        <button onClick={() => setPassword(generate(options))}><Icon name="refresh" />New</button>
        <button className="primary" onClick={() => copyText(value, { secret: true })}><Icon name="copy" />Copy</button>
      </div>
      <p className="details">Glance clears the copied password after 30 seconds if it’s still on the clipboard.</p>
      <label className="general-row">Length
        <input type="range" min={8} max={64} value={length} onChange={e => update({ length: e.target.valueAsNumber })} />
        <span>{length}</span>
      </label>
      {groups.map(({ label }, i) => (
        <label className="general-row" key={label}>
          <span>{label}</span>
          <input type="checkbox" role="switch" checked={enabled[i]} disabled={onlyOne && enabled[i]}
            onChange={() => update({ enabled: enabled.map((on, j) => i === j ? !on : on) })} />
        </label>
      ))}
      <label className="general-row">
        <span>Avoid look-alikes (I l 1 O 0 o)</span>
        <input type="checkbox" role="switch" checked={avoidSimilar}
          onChange={e => update({ avoidSimilar: e.target.checked })} />
      </label>
    </section>
  );
}
