import { useState } from "react";
import { Loader } from "../components/Loader";
import { Spark } from "../components/Spark";
import { Icon } from "../Icon";
import { currencies, formatMoney, parseAmount } from "./money";
import { convertAt, useRates, type Day } from "./rates";

const names = new Intl.DisplayNames(["en"], { type: "currency" });
const colors = ["var(--accent)", "#64cca5", "#b397fb", "#e7ae65"];

function RateCard({ code, home, days, color }: { code: string; home: string; days: Day[]; color: string }) {
  const values = days.map(day => convertAt(day, 1, code, home));
  const points = values.filter(v => v !== null);
  const last = values[values.length - 1];
  const previous = values[values.length - 22] ?? points[0];
  const change = last && previous ? (last / previous - 1) * 100 : null;
  const digits = !last || last >= 10 ? 2 : last >= .1 ? 4 : 6;
  const format = (v: number) => formatMoney(v, home, false, digits);
  return (
    <article className="panel rate-card">
      <header><b>{code}</b><span>{names.of(code)}</span>
        {change !== null && <small>{change < 0 ? "▼" : "▲"} {Math.abs(change).toFixed(1)}% · 30d</small>}
      </header>
      <strong>{last ? format(last) : "Unavailable"}</strong>
      <Spark values={values} color={color} format={(v, index) => days[index].date + " · " + format(v)} />
      {points.length > 0 && <small>90 days · low {format(Math.min(...points))} · high {format(Math.max(...points))}</small>}
    </article>
  );
}

export function Exchange({ home }: { home: string }) {
  const { days, loading, error, retry, convert, date } = useRates(true);
  const watched = ["EUR", "USD", "GBP", "CHF", "HUF"].filter(code => code !== home).slice(0, 4);
  const [currency, setCurrency] = useState(watched[0]);
  const [amount, setAmount] = useState("100");
  const [reverse, setReverse] = useState(false);
  const [from, to] = reverse ? [home, currency] : [currency, home];
  const value = parseAmount(amount);
  const result = value === null ? null : convert(value, from, to);
  return (
    <div className="exchange">
      {days.length > 0 && <div className="rate-grid">
        {watched.map((code, index) => <RateCard key={code} {...{ code, home, days }} color={colors[index]} />)}
      </div>}
      {loading && !days.length && <Loader label="Loading ECB rates…" />}
      {error && <p role="status">{error} <button className="action" disabled={loading} onClick={retry}>Retry</button></p>}
      <div className="exchange-tools">
        <input aria-label="Amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} />
        {from}
        <button className="action" aria-label="Swap direction" title="Swap direction" onClick={() => setReverse(!reverse)}>
          <Icon name="exchange" />
        </button>
        <output aria-label={"Result in " + to}>{result === null ? "— " + to : formatMoney(result, to)}</output>
        <div className="exchange-choices">
          {watched.map(code => <button key={code} aria-pressed={currency === code} onClick={() => setCurrency(code)}>{code}</button>)}
          <select aria-label="Other currency" value={watched.includes(currency) ? "" : currency} onChange={event => setCurrency(event.target.value)}>
            <option value="" disabled>More</option>
            {currencies.filter(code => code !== home && !watched.includes(code)).map(code => <option key={code}>{code}</option>)}
          </select>
        </div>
      </div>
      <small className="details">ECB reference rates via Frankfurter {date && " · " + date} · Home currency {home}</small>
    </div>
  );
}
