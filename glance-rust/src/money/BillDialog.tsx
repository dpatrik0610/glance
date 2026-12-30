import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { GlanceMark } from "../components/GlanceMark";
import { Icon } from "../Icon";
import { dateLabel, daysUntil, kinds, monthly, parseDate, repeats } from "./ledger";
import { currencies, formatMoney, parseAmount, today, type Bill } from "./money";
import { useRates } from "./rates";

const names = new Intl.DisplayNames(["en"], { type: "currency" });

interface Props {
  bill?: Bill;
  home: string;
  onClose: () => void;
  onSave: (bill: Bill) => Promise<void>;
  onDelete: () => void;
}

export function BillDialog({ bill, home, onClose, onSave, onDelete }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(bill?.name ?? "");
  const [amount, setAmount] = useState(bill?.amount.toString() ?? "");
  const [currency, setCurrency] = useState(bill?.currency ?? home);
  const [kind, setKind] = useState(bill?.kind ?? "Subscription");
  const [repeat, setRepeat] = useState(bill?.repeat ?? 0);
  const [date, setDate] = useState(bill?.due ?? "");
  const [remind, setRemind] = useState(bill?.remind ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => { ref.current?.showModal(); }, []);

  const { convert } = useRates(currency !== home);
  const value = parseAmount(amount);
  const due = parseDate(date);
  const days = due ? daysUntil(due, today()) : 0;
  const estimate = value && convert(monthly(value, repeat), currency, home);
  const codes = [...new Set([home, "EUR", "USD", "GBP", "CHF", ...currencies.slice().sort(), currency])];
  const tone = kinds.find(k => k[0] === kind)?.[1];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!name.trim()) return setError("Enter a bill name.");
    if (!value || value <= 0) return setError("Enter a positive amount.");
    if (!due) return setError("Enter a valid due date.");
    const sameDue = bill?.due === due;
    setSaving(true);
    try {
      await onSave({
        id: bill?.id ?? crypto.randomUUID(), name: name.trim(), amount: value, due, repeat, kind, currency, remind,
        day: (sameDue && bill.day) || Number(due.slice(-2)),
        reminded: sameDue ? bill.reminded : null, paid: sameDue ? bill.paid : null, entryId: sameDue ? bill.entryId : null,
      });
      onClose();
    } catch (reason) {
      setError(String(reason));
      setSaving(false);
    }
  }

  return <dialog ref={ref} className="glance-dialog bill-dialog" aria-label={bill ? "Edit bill" : "New bill"}
    style={{ "--tone": tone } as React.CSSProperties} onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <GlanceMark className="dialog-mark" />
    <form className="dialog-body" onSubmit={submit}>
      <div className="dialog-label">{bill ? "EDIT BILL" : "NEW BILL"}</div>
      <fieldset disabled={saving}>
        <input aria-label="Bill name" autoFocus required placeholder="Name, e.g. Rent" value={name} onChange={e => setName(e.target.value)} />
        <div className="bill-values">
          <input aria-label="Amount" required inputMode="decimal" placeholder="Amount" value={amount} onChange={e => setAmount(e.target.value)} />
          <select aria-label="Currency" value={currency} onChange={e => setCurrency(e.target.value)}>
            {codes.map(code => <option key={code} value={code}>{code} · {names.of(code)}</option>)}
          </select>
        </div>
        <div className="ledger-chips" role="group" aria-label="Category">
          {kinds.map(([label, color, icon]) => <button key={label} type="button" aria-pressed={kind === label} onClick={() => setKind(label)}>
            <span style={{ color }}><Icon name={icon} /></span>{label}
          </button>)}
        </div>
        <div className="ledger-chips" role="group" aria-label="Repeat">
          {repeats.map((label, index) => <button key={label} type="button" aria-pressed={repeat === index} onClick={() => setRepeat(index)}>{label}</button>)}
        </div>
        <input aria-label="Due date" required placeholder="Next due date · Dec 5, Fri or YYYY-MM-DD" value={date} onChange={e => setDate(e.target.value)} />
        <p className="details" aria-live="polite">
          {due ? <>
            {dateLabel(due, { weekday: "long", month: "short", day: "numeric", year: "numeric" })}
            {" · "}{days === 0 ? "today" : new Intl.RelativeTimeFormat("en").format(days, "day")}
            {!!estimate && estimate > 0 && (repeat !== 0 || currency !== home) && " · ≈ " + formatMoney(estimate, home) + " a month"}
          </> : "Try tomorrow, Dec 5 or 2026-12-05."}
        </p>
        <label><input type="checkbox" checked={remind} onChange={e => setRemind(e.target.checked)} />Remind me the day before at 9 AM</label>
        {error && <p role="alert" className="danger">{error}</p>}
      </fieldset>
      <div className="dialog-actions">
        {bill && <button className="danger" type="button" onClick={onDelete} disabled={saving}>Delete</button>}
        <button type="button" onClick={onClose} disabled={saving}>Cancel</button>
        <button disabled={saving}>Save</button>
      </div>
    </form>
  </dialog>;
}
