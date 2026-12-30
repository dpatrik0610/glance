import { expect, test } from "bun:test";
import { formatMoney, parseAmount } from "../src/money/money";
import { convertAt, parseRates } from "../src/money/rates";

test("exchange accepts local decimal input and formats home and foreign amounts", () => {
  expect(parseAmount("1 234,50")).toBe(1234.5);
  expect(parseAmount("1234.50")).toBe(1234.5);
  for (const text of ["", "1.2.3", "12e3", "0x12"]) expect(parseAmount(text)).toBeNull();
  expect(formatMoney(-99.9, "HUF", true)).toBe("−100 Ft");
  expect(formatMoney(5, "USD", true)).toBe("+$5");
});

test("exchange uses same-day ECB cross rates and handles missing pairs", () => {
  const days = parseRates([
    { date: "2026-03-02", base: "EUR", quote: "USD", rate: 1.25 },
    { date: "2026-03-01", base: "EUR", quote: "USD", rate: 0 },
    { date: "2026-03-01", base: "EUR", quote: "HUF", rate: 390 },
    { date: "2026-03-02", base: "EUR", quote: "HUF", rate: 400 },
  ]);
  expect(convertAt(days[1], 10, "USD", "HUF")).toBe(3200);
  expect(convertAt(days[1], 3200, "HUF", "USD")).toBe(10);
  expect(convertAt(days[0], 10, "EUR", "HUF")).toBe(3900);
  expect(convertAt(days[0], 10, "USD", "HUF")).toBeNull();
  expect(convertAt(undefined, 5, "USD", "USD")).toBe(5);
  expect(() => parseRates([])).toThrow();
});
