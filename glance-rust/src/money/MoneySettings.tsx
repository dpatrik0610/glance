import { useState } from "react";
import { currencies } from "./money";
import type { MoneyState } from "./useMoney";

const names = new Intl.DisplayNames(["en"], { type: "currency" });

export function MoneySettings({ data, save, error, retry }: MoneyState) {
  const [failure, setFailure] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <section id="settings-money" className="page-settings" tabIndex={-1}>
      <h2>Money</h2>
      {data && <label className="general-row">Home currency
        <select value={data.currency} disabled={saving} onChange={async event => {
          setSaving(true);
          setFailure("");
          try {
            await save({ ...data, currency: event.target.value });
          } catch (reason) {
            setFailure(String(reason));
          } finally {
            setSaving(false);
          }
        }}>
          {!currencies.includes(data.currency) && <option>{data.currency}</option>}
          {currencies.map(code => <option value={code} key={code}>{code} · {names.of(code)}</option>)}
        </select>
      </label>}
      <p className="details">Changing currency relabels existing budget amounts without converting them. Bills keep their own currency.</p>
      {error && <p role="alert">{error} <button onClick={retry}>Retry</button></p>}
      {failure && <p role="alert" className="danger">{failure}</p>}
    </section>
  );
}
