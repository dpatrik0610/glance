import { expect, test } from "bun:test";
import { collectUsage, minute, ranges, type AnalysisSample } from "../src/analysis/usageAnalysis";

const now = Date.UTC(2026, 11, 28, 12, 0, 30);
const top = { cpu: [{ name: "Build", count: 1, value: 30 }], gpu: [], memory: [], disk: [] };

function sample(at: number, readings: Partial<AnalysisSample> = {}): AnalysisSample {
  return { at, cpu: 20, gpu: null, memory: 50, top, ...readings };
}

test("analysis uses only recorded minutes and leaves missing buckets and counters blank", () => {
  const analysis = collectUsage(ranges[0], now);
  analysis.add(sample(analysis.from - minute, { cpu: 100 }));
  analysis.add(sample(analysis.from, { cpu: 10 }));
  analysis.add(sample(analysis.from + 2 * minute, { cpu: 90 }));
  analysis.add(sample(analysis.to, { cpu: 100 }));
  const result = analysis.finish();
  expect(result.samples).toBe(2);
  expect(result.load.cpu).toEqual({ average: 50, peak: 90 });
  expect(result.load.gpu).toBeNull();
  expect(result.buckets.slice(0, 3).map(bucket => bucket.cpu)).toEqual([10, null, 90]);
});

test("strain counts each observed minute once and ranks recorded process groups", () => {
  const analysis = collectUsage(ranges[1], now);
  analysis.add(sample(analysis.from, { cpu: 85, memory: 90 }));
  analysis.add(sample(analysis.from + minute, { cpu: 10, memory: null, top: { ...top, cpu: [] } }));
  analysis.add(sample(analysis.from + 2 * minute, { cpu: null, memory: 90, top: null }));
  const result = analysis.finish();
  expect(result.strainSamples).toBe(2);
  expect(result.strained).toBe(2);
  expect(result.culprit).toBe("Build");
  expect(result.top.cpu).toEqual([{ name: "Build", average: 15, peak: 30, active: 1 }]);
  expect(result.buckets[0].cpu).toBe(47.5);
});
