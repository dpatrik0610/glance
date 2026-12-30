import { expect, test } from "bun:test";
import { daysUntil, monthly, parseDate, pay, undoPayment } from "../src/money/ledger";
import type { Bill, MoneyData } from "../src/money/money";

const rent: Bill = {
  id: "rent", name: "Rent", amount: 900, due: "2026-01-31", day: 31, repeat: 0,
  kind: "Housing", remind: true, reminded: "2026-01-31", currency: "EUR", entryId: null, paid: null,
};
const data: MoneyData = {
  currency: "EUR", symbols: [], bills: [rent],
  entries: [{ id: "older", date: "2026-01-01", amount: -900, note: "Rent" }],
};

test("a payment and its undo preserve unrelated expenses with the same note", () => {
  const paid = pay(data, rent, "2026-01-30", 900, "Rent");
  expect(paid.bills[0]).toMatchObject({ due: "2026-02-28", paid: rent.due, reminded: null, entryId: paid.entries[1].id });
  expect(paid.entries[1]).toMatchObject({ date: "2026-01-30", amount: -900 });
  const undone = undoPayment(paid, paid.bills[0]);
  expect(undone.entries).toEqual(data.entries);
  expect(undone.bills[0]).toMatchObject({ due: rent.due, entryId: null, paid: null });
  expect(() => undoPayment(data, { ...rent, paid: rent.due })).toThrow();
  expect(() => pay(data, rent, rent.due, null, "Rent")).toThrow();
});

test("month-end recurrence recovers after February and each schedule advances once", () => {
  const paid = pay(data, rent, rent.due, 900, "Rent");
  expect(pay(paid, paid.bills[0], "2026-02-28", 900, "Rent").bills[0].due).toBe("2026-03-31");
  for (const [repeat, next, cost] of [[1, "2026-04-30", 300], [2, "2027-01-31", 75], [3, "2026-02-07", 3900], [4, undefined, 0]] as const) {
    const bill = { ...rent, repeat };
    const result = pay({ ...data, bills: [bill] }, bill, rent.due, 900, "Rent");
    expect(result.bills[0]?.due).toBe(next);
    expect(result.entries.length).toBe(2);
    expect(monthly(900, repeat)).toBe(cost);
  }
});

test("typed dates roll forward, reject impossible dates and count calendar days across DST", () => {
  const now = new Date(2026, 11, 31, 10);
  expect(parseDate("yesterday", now)).toBe("2026-12-30");
  expect(parseDate("tomorrow", now)).toBe("2027-01-01");
  expect(parseDate("thu", now)).toBe("2027-01-07");
  expect(parseDate("Jan 6", now)).toBe("2027-01-06");
  expect(parseDate("3.15", now)).toBe("2027-03-15");
  expect(parseDate("2026-02-29", now)).toBeNull();
  expect(parseDate("2024-02-29", now)).toBe("2024-02-29");
  expect(daysUntil("2026-03-30", "2026-03-28")).toBe(2);
});
