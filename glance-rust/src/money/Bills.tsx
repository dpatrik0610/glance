import { Loader } from "../components/Loader";
import { useEffect, useState } from "react";
import { useContextMenu } from "../components/ContextMenu";
import { Dialog } from "../components/Dialog";
import { Icon } from "../Icon";
import { BillDialog } from "./BillDialog";
import { dateLabel, daysUntil, kinds, monthly, pay, repeats, undoPayment, type LedgerProps } from "./ledger";
import { formatMoney, today, type Bill } from "./money";
import { useRates } from "./rates";
import "./ledger.css";

function schedule(bill: Bill) {
  switch (repeats[bill.repeat]) {
    case "Weekly": return "Weekly · " + dateLabel(bill.due, { weekday: "long" }) + "s";
    case "Monthly": return "Monthly · day " + (bill.day || Number(bill.due.slice(-2)));
    case "Quarterly": return "Every 3 months";
    case "Yearly": return "Yearly · " + dateLabel(bill.due, { month: "short", day: "numeric" });
    default: return "Once";
  }
}

function when(due: string, days: number) {
  if (days < 0) return -days + (days === -1 ? " day late" : " days late");
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days < 7) return "in " + days + " days";
  return dateLabel(due, { month: "short", day: "numeric", year: due.slice(0, 4) === today().slice(0, 4) ? undefined : "numeric" });
}

export function Bills({ data, save }: LedgerProps) {
  const [editor, setEditor] = useState<Bill | null>();
  const [remove, setRemove] = useState<Bill>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const menu = useContextMenu<Bill>();
  const home = data.currency;
  const bills = [...data.bills].sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name));
  const foreign = bills.some(b => b.currency !== home);
  const rates = useRates(foreign);
  const day = today();
  const late = bills.filter(b => b.due < day).length;
  const costs = bills.map(b => repeats[b.repeat] === "Once" ? 0 : rates.convert(monthly(b.amount, b.repeat), b.currency, home));
  const total = costs.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const paid = (b: Bill) => !!b.paid && daysUntil(b.due, day) > 3;

  useEffect(() => {
    if (!message) return;
    const timeout = setTimeout(() => setMessage(""), 2400);
    return () => clearTimeout(timeout);
  }, [message]);

  useEffect(() => {
    function create(event: KeyboardEvent) {
      if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        if (!saving && !document.querySelector("dialog[open]")) setEditor(null);
      }
    }
    window.addEventListener("keydown", create);
    return () => window.removeEventListener("keydown", create);
  }, [saving]);

  async function change(bill: Bill, action: "delete" | "pay" | "undo") {
    if (saving) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      if (action === "delete") {
        setRemove(undefined);
        await save({ ...data, bills: bills.filter(b => b.id !== bill.id) });
      } else if (action === "undo") {
        await save(undoPayment(data, bill));
        setMessage("Payment removed from Budget");
      } else {
        const amount = rates.convert(bill.amount, bill.currency, home);
        const note = bill.name + (bill.currency === home ? "" : " · " + formatMoney(bill.amount, bill.currency));
        await save(pay(data, bill, today(), amount, note));
        setMessage(bill.name + " added to Budget");
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  }

  return <section className="ledger" aria-label="Bills">
    <div className="bills-toolbar">
      <span>{bills.length} {bills.length === 1 ? "bill" : "bills"} · {costs.includes(null) && "at least "}
        <strong>{formatMoney(total, home)}</strong> a month
        {late > 0 && <span className="danger"> · {late} late</span>}
      </span>
      <button className="primary" onClick={() => setEditor(null)} disabled={saving} aria-keyshortcuts="Control+N" title="Ctrl+N">
        <Icon name="plus" />New bill
      </button>
    </div>
    {foreign && <p className="details">{rates.date && "ECB rates · " + rates.date + " "}
      {rates.loading ? <Loader label="Updating rates…" /> : rates.error && <>{rates.error}<button onClick={rates.retry}>Retry</button></>}
    </p>}
    {error && <p role="alert" className="danger">{error}</p>}
    {!bills.length && <p className="ledger-empty details">Add a bill to track due dates and record payments in Budget.</p>}
    {bills.map(bill => {
      const days = daysUntil(bill.due, day);
      const done = paid(bill);
      const [, color, icon] = kinds.find(k => k[0] === bill.kind) ?? kinds[5];
      const amount = rates.convert(bill.amount, bill.currency, home);
      const monthlyCost = monthly(bill.amount, bill.repeat);
      const unavailable = done ? !bill.entryId : amount === null;
      const label = done ? "Undo payment for " + bill.name : "Pay " + bill.name;
      return <div key={bill.id} className="ledger-row bill-row" onContextMenu={event => menu.show(event, bill)}>
        <input type="checkbox" checked={done} aria-label={label}
          title={unavailable ? done ? "Imported payment has no linked expense" : "No rate yet" : label}
          disabled={saving || unavailable} onChange={() => void change(bill, done ? "undo" : "pay")} />
        <button className="bill-item" aria-label={"Edit " + bill.name} disabled={saving} onClick={() => setEditor(bill)}>
          <span className="bill-kind" style={{ color }}><Icon name={icon} /></span>
          <span><strong>{bill.name}</strong><small>{bill.kind}</small></span>
          <span className="bill-schedule">{schedule(bill)}
            {monthlyCost > 0 && bill.repeat !== 0 && <small>≈ {formatMoney(monthlyCost, bill.currency)} a month</small>}
          </span>
          <time dateTime={bill.due} title={dateLabel(bill.due, { dateStyle: "full" })}
            className={days < 0 ? "danger" : days <= 3 ? "bill-soon" : ""}>{when(bill.due, days)}</time>
          <span><strong>{formatMoney(bill.amount, bill.currency)}</strong>
            {bill.currency !== home && <small>{amount === null ? "No rate yet" : "≈ " + formatMoney(amount, home)}</small>}
          </span>
        </button>
        <button className="ledger-remove" aria-label={"Delete " + bill.name} disabled={saving} onClick={() => setRemove(bill)}><Icon name="trash" /></button>
      </div>;
    })}
    {menu.target && menu.render("Bill actions", <>
      <button disabled={saving} onClick={() => setEditor(menu.target)}><Icon name="notes" />Edit bill</button>
      {menu.target.entryId && <button disabled={saving} onClick={() => void change(menu.target!, "undo")}><Icon name="history" />Undo last payment</button>}
      <button disabled={saving} className="danger" onClick={() => setRemove(menu.target)}><Icon name="trash" />Delete bill</button>
    </>)}
    {editor !== undefined && <BillDialog bill={editor ?? undefined} home={home}
      onClose={() => setEditor(undefined)} onDelete={() => { setRemove(editor!); setEditor(undefined); }}
      onSave={async bill => {
        await save({ ...data, bills: editor ? bills.map(b => b.id === bill.id ? bill : b) : [...bills, bill] });
        setError("");
      }} />}
    {remove && <Dialog label="Bills" title={"Delete “" + remove.name + "”?"} action="Delete"
      onClose={() => setRemove(undefined)} onConfirm={() => void change(remove, "delete")}>
      Previous payments stay in Budget.
    </Dialog>}
    {message && <div role="status" className="ledger-feedback">{message}</div>}
  </section>;
}
