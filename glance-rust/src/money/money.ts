export interface Entry {
  id: string;
  date: string;
  amount: number;
  note: string;
}

export interface Bill {
  id: string;
  name: string;
  amount: number;
  due: string;
  repeat: number;
  kind: string;
  remind: boolean;
  reminded: string | null;
  day: number;
  currency: string;
  paid: string | null;
  entryId: string | null;
}

export interface MoneyData {
  entries: Entry[];
  bills: Bill[];
  currency: string;
  symbols: string[];
}

const symbols: Record<string, string> = {
  HUF: "Ft", EUR: "€", USD: "$", GBP: "£", CHF: "CHF", PLN: "zł", CZK: "Kč", RON: "lei",
  SEK: "kr", NOK: "kr", DKK: "kr", ISK: "kr", TRY: "₺", JPY: "¥", CNY: "CN¥", KRW: "₩",
  INR: "₹", CAD: "CA$", AUD: "A$", NZD: "NZ$", HKD: "HK$", SGD: "S$", MXN: "MX$", BRL: "R$",
  ZAR: "R", ILS: "₪", THB: "฿", IDR: "Rp", MYR: "RM", PHP: "₱",
};
export const currencies = Object.keys(symbols);
const prefix = new Set("USD GBP JPY CNY KRW INR CAD AUD NZD HKD SGD MXN BRL ZAR ILS THB IDR MYR PHP".split(" "));
const whole = new Set(["HUF", "JPY", "KRW", "ISK", "IDR"]);
const formats = new Map<number, Intl.NumberFormat>();

export function formatMoney(amount: number, currency: string, signed = false, digits?: number) {
  const decimals = digits ?? (whole.has(currency) || Number.isInteger(Math.round(amount * 100) / 100) ? 0 : 2);
  if (!formats.has(decimals)) {
    formats.set(decimals, new Intl.NumberFormat(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  }
  const value = formats.get(decimals)!.format(Math.abs(amount));
  const symbol = symbols[currency] ?? currency;
  const sign = amount < 0 ? "−" : signed && amount > 0 ? "+" : "";
  return sign + (prefix.has(currency) ? symbol + value : value + " " + symbol);
}

export function parseAmount(text: string): number | null {
  const normalized = text.trim().replace(/[ \u00a0\u202f]/g, "").replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

export function today(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
