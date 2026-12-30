import { useRef, useState, type FormEvent } from "react";
import { Dialog } from "../components/Dialog";
import { Icon } from "../Icon";
import { dateLabel, parseDate, undoPayment, type LedgerProps } from "./ledger";
import { formatMoney, parseAmount, today, type Entry } from "./money";
import "./ledger.css";

function shiftMonth(month: string, delta: number) {
  const date = new Date(month + "-01");
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

export function Budget({ data, save }: LedgerProps) {
  const current = today().slice(0, 7);
  const [month, setMonth] = useState(current);
  const [income, setIncome] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [remove, setRemove] = useState<Entry>();
  const amount = useRef<HTMLInputElement>(null);
  const entries = data.entries.filter(e => e.date.startsWith(month)).reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  const earned = entries.reduce((sum, e) => sum + Math.max(e.amount, 0), 0);
  const spent = entries.reduce((sum, e) => sum - Math.min(e.amount, 0), 0);
  const balance = Math.round((earned - spent) * 100) / 100;
  const bill = remove && data.bills.find(b => b.entryId === remove.id);
  const latest = data.entries.reduce((last, e) => e.date.slice(0, 7) > last ? e.date.slice(0, 7) : last, current);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = parseAmount(amount.current!.value);
    const date = parseDate(String(fields.get("date")).trim() || "today");
    if (value === null || value <= 0) {
      amount.current?.focus();
      return setError("Enter a positive amount.");
    }
    if (!date) return setError("Try yesterday, Nov 3 or 2026-11-03.");
    const entry = { id: crypto.randomUUID(), date, amount: income ? value : -value, note: String(fields.get("note")).trim() };
    setSaving(true);
    try {
      await save({ ...data, entries: [...data.entries, entry] });
      setMonth(date.slice(0, 7));
      setError("");
      form.reset();
      amount.current?.focus();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function deleteEntry(entry: Entry) {
    setRemove(undefined);
    setSaving(true);
    try {
      await save(bill ? undoPayment(data, bill) : { ...data, entries: data.entries.filter(e => e.id !== entry.id) });
      setError("");
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  return <section className="ledger" aria-label="Budget">
    <div className="budget-month">
      <button aria-label="Previous month" disabled={month === "1000-01"} onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="chevron" /></button>
      <h2>{dateLabel(month + "-01", { month: "long", year: "numeric" })}</h2>
      <button aria-label="Next month" disabled={month >= latest} onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="chevron" /></button>
      {month !== current && <button className="budget-current" onClick={() => setMonth(current)}>This month</button>}
    </div>
    <div className="budget-summary">
      <div className="panel">Income<strong className="ledger-income">{formatMoney(earned, data.currency)}</strong></div>
      <div className="panel">Expenses<strong className="danger">{formatMoney(spent, data.currency)}</strong></div>
      <div className="panel">Balance<strong className={balance < 0 ? "danger" : "ledger-balance"}>{formatMoney(balance, data.currency, true)}</strong></div>
    </div>
    <form className="budget-add" onSubmit={add}>
      <div className="ledger-chips">
        <button type="button" aria-pressed={!income} onClick={() => setIncome(false)}>Expense</button>
        <button type="button" aria-pressed={income} onClick={() => setIncome(true)}>Income</button>
      </div>
      <input ref={amount} aria-label="Amount" inputMode="decimal" placeholder={"Amount, " + data.currency} required readOnly={saving} />
      <input aria-label="Note" name="note" placeholder="Groceries, salary…" readOnly={saving} />
      <input aria-label="Entry date" name="date" placeholder="Today" title="Yesterday, Nov 3 or YYYY-MM-DD" readOnly={saving} />
      <button className="primary" disabled={saving}>Add</button>
    </form>
    {error && <p role="alert" className="danger">{error}</p>}
    {!entries.length && <p className="ledger-empty details">Nothing this month yet.</p>}
    {entries.map(entry => {
      const label = entry.note || (entry.amount > 0 ? "Income" : "Expense");
      return <div key={entry.id} className="ledger-row">
        <time dateTime={entry.date} className="details">{dateLabel(entry.date, { month: "short", day: "numeric" })}</time>
        <span>{label}</span>
        <strong className={entry.amount > 0 ? "ledger-income" : "danger"}>{formatMoney(entry.amount, data.currency, true)}</strong>
        <button className="ledger-remove" aria-label={"Delete " + label} disabled={saving} onClick={() => setRemove(entry)}><Icon name="close" /></button>
      </div>;
    })}
    {remove && <Dialog label="Budget" title={bill ? "Undo payment for " + bill.name + "?" : "Delete this entry?"}
      action={bill ? "Undo payment" : "Delete"} onClose={() => setRemove(undefined)} onConfirm={() => void deleteEntry(remove)}>
      {remove.date} · {remove.note} · {formatMoney(remove.amount, data.currency, true)}
      {bill && <p>The bill will be due again on {bill.paid}.</p>}
    </Dialog>}
  </section>;
}
