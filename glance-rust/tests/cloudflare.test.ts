import { expect, test } from "bun:test";
import { usage } from "../src/developer/cloudflare";

test("Worker traffic buckets hours across midnight and weights CPU by requests", () => {
  const hour = (datetimeHour: string, requests: number, cpuTimeP50: number) => ({
    dimensions: { scriptName: "api", datetimeHour },
    sum: { requests, errors: 1 }, quantiles: { cpuTimeP50 },
  });
  const result = usage([
    hour("2026-12-29T23:00:00Z", 3, 1000),
    hour("2026-12-30T00:00:00Z", 1, 2000),
  ], Date.parse("2026-12-30T00:30:00Z")).get("api")!;
  expect(result.hourly.slice(-2)).toEqual([3, 1]);
  expect(result.cpu / result.requests).toBe(1.25);
  expect(result.errors).toBe(2);
});
