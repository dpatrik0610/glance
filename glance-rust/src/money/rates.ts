import { useEffect, useState } from "react";
import { currencies, today } from "./money";

export interface Day {
  date: string;
  rates: Record<string, number>;
}

export function parseRates(rows: unknown): Day[] {
  if (!Array.isArray(rows)) throw Error("Invalid rates");
  const days = new Map<string, Day>();
  for (const row of rows) {
    if (typeof row?.date !== "string" || row.base !== "EUR" || !currencies.includes(row.quote) || row.quote === "EUR"
      || !Number.isFinite(row.rate) || row.rate <= 0 || !/^\d{4}-\d\d-\d\d$/.test(row.date)) continue;
    const day: Day = days.get(row.date) ?? { date: row.date, rates: { EUR: 1 } };
    day.rates[row.quote] = row.rate;
    days.set(row.date, day);
  }
  if (!days.size) throw Error("No rates");
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function convertAt(day: Day | undefined, amount: number, from: string, to: string) {
  if (from === to) return amount;
  const source = day?.rates[from];
  const target = day?.rates[to];
  if (!source || !target) return null;
  const value = amount / source * target;
  return Number.isFinite(value) ? value : null;
}

const key = "glance.ecb";
function cached() {
  try {
    const { rows, time } = JSON.parse(localStorage.getItem(key) ?? "null");
    return { days: parseRates(rows), time: Number(time) };
  } catch {
    return { days: [], time: 0 };
  }
}

let cache = cached();
let pending: Promise<Day[]> | undefined;

async function request() {
  const from = new Date();
  from.setDate(from.getDate() - 90);
  const response = await fetch("https://api.frankfurter.dev/v2/rates?from=" + today(from) + "&base=EUR&providers=ECB",
    { signal: AbortSignal.timeout(10000), credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) throw Error("Rates unavailable");
  const rows: unknown = await response.json();
  const days = parseRates(rows);
  const time = Date.now();
  cache = { days, time };
  try {
    localStorage.setItem(key, JSON.stringify({ rows, time }));
  } catch {
    // The session cache still works when storage is full.
  }
  return days;
}

export function useRates(enabled: boolean) {
  const [days, setDays] = useState(cache.days);
  const [loading, setLoading] = useState(enabled && !days.length);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    if (Math.abs(Date.now() - cache.time) < 3600000) {
      setDays(cache.days);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    pending ??= request().finally(() => { pending = undefined; });
    void pending.then(result => {
      if (active) setDays(result);
    }, () => {
      if (active) setError(cache.days.length ? "Offline · using saved rates" : "ECB rates unavailable");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [enabled, attempt]);
  const latest = days[days.length - 1];
  return {
    days, date: latest?.date ?? "", loading: enabled && loading, error: enabled ? error : "",
    retry: () => setAttempt(n => n + 1),
    convert: (amount: number, from: string, to: string) => convertAt(latest, amount, from, to),
  };
}
