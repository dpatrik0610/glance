import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Loader } from "../components/Loader";
import { Spark } from "../components/Spark";
import { Icon } from "../Icon";
import "./stocks.css";

interface Quote {
  symbol: string;
  name: string;
  currency: string;
  price: number;
  change: number | null;
  closes: (number | null)[];
  timestamps: number[];
}

const prices = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const cache = new Map<string, { time: number; quote: Promise<Quote> }>();

function getQuote(symbol: string) {
  const cached = cache.get(symbol);
  if (cached && Date.now() - cached.time < 300_000) return cached.quote;
  const quote = invoke<Quote | null>("stock_quote", { symbol }).then(result => {
    if (!result) throw new Error("Yahoo Finance doesn't recognize " + symbol + ".");
    return result;
  }).catch(error => {
    if (cache.get(symbol)?.quote === quote) cache.delete(symbol);
    throw error;
  });
  cache.set(symbol, { time: Date.now(), quote });
  return quote;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function StockCard({ symbol, remove, busy }: { symbol: string; remove: () => void; busy: boolean }) {
  const [quote, setQuote] = useState<Quote>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    getQuote(symbol).then(value => {
      if (active) setQuote(value);
    }, reason => {
      if (active) setError(message(reason));
    });
    return () => { active = false; };
  }, [symbol, refresh]);

  const pricesTraded = quote?.closes.filter(v => v !== null) ?? [];
  const change = quote?.change;
  const price = (value: number) => prices.format(value) + " " + quote?.currency;
  return (
    <article className="panel stock-card">
      <header>
        <strong>{quote?.symbol ?? symbol}</strong>
        <span className="details" title={quote?.name}>{quote?.name}</span>
        {change != null && <small className={change < 0 ? "danger" : "stock-gain"}>
          {change < 0 ? "▼" : "▲"} {Math.abs(change).toFixed(2)}% 1d
        </small>}
        <button title="Refresh quote" aria-label={"Refresh " + symbol} disabled={!quote && !error}
          onClick={() => { cache.delete(symbol); setQuote(undefined); setRefresh(n => n + 1); }}><Icon name="refresh" /></button>
        <button disabled={busy} onClick={remove} title="Remove" aria-label={"Remove " + symbol}><Icon name="close" /></button>
      </header>
      {error ? <div role="alert">{error}</div>
        : !quote ? <Loader label="Loading quote…" /> : <>
          <div className="stock-price">{price(quote.price)}</div>
          {pricesTraded.length > 0 ? <>
            <Spark values={quote.closes} color="#e6a65d" format={(value, index) =>
              (quote.timestamps[index] ? dates.format(quote.timestamps[index] * 1000) + " · " : "") + price(value)} />
            <small>3 months · low {prices.format(Math.min(...pricesTraded))} · high {prices.format(Math.max(...pricesTraded))}</small>
          </> : <small>No closing prices available.</small>}
        </>}
    </article>
  );
}

export function Stocks({ symbols, onChange }: { symbols: string[]; onChange: (symbols: string[]) => Promise<void> }) {
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function update(remove?: string) {
    if (busy) return;
    const symbol = input.trim().toUpperCase();
    setError("");
    setBusy(true);
    try {
      if (remove !== undefined) {
        await onChange(symbols.filter(item => item !== remove));
        cache.delete(remove);
      } else {
        if (symbols.some(item => item.toUpperCase() === symbol)) {
          setError(symbol + " is already on the list.");
          return;
        }
        await getQuote(symbol);
        if (!mounted.current) return;
        await onChange([...symbols, symbol]);
        setInput("");
      }
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stocks" aria-label="Stock watchlist">
      <form onSubmit={event => { event.preventDefault(); void update(); }}>
        <input aria-label="Stock symbol" placeholder="Symbol, e.g. AAPL, OTP.BD, ^GSPC" maxLength={32}
          value={input} disabled={busy} onChange={event => { setInput(event.target.value); setError(""); }} />
        <button className="primary" disabled={busy || !input.trim()}>{busy ? <Loader label="Working…" /> : "Add"}</button>
      </form>
      {error && <p className="danger" role="alert">{error}</p>}
      <p className="details">Delayed quotes from Yahoo Finance · Budapest symbols end in .BD, indices start with ^</p>
      {!symbols.length && <p className="stock-empty details">Add a symbol to follow its price.</p>}
      <div className="stock-grid">
        {symbols.map(symbol => <StockCard key={symbol} symbol={symbol} busy={busy} remove={() => void update(symbol)} />)}
      </div>
    </section>
  );
}
