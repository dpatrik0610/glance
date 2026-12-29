import type { HistorySample, Resource } from "../system/usageHistory";

export const minute = 60_000;
export const ranges = [
  { label: "1h", hours: 1, bucket: 1 },
  { label: "6h", hours: 6, bucket: 2 },
  { label: "24h", hours: 24, bucket: 5 },
  { label: "7d", hours: 168, bucket: 30 },
  { label: "30d", hours: 720, bucket: 120 },
] as const;
export const resources = ["cpu", "gpu", "memory", "disk"] as const satisfies readonly Resource[];
export const loadMetrics = ["cpu", "gpu", "memory"] as const;
export const resourceLabels = { cpu: "CPU", gpu: "GPU", memory: "Memory", disk: "Process I/O" };

export type AnalysisRange = typeof ranges[number];
const extraMetrics = ["cpuTemperature", "gpuTemperature", "memoryBytes", "disk", "download", "upload"] as const;
type ExtraMetric = typeof extraMetrics[number];
export type AnalysisSample = Partial<Pick<HistorySample, ExtraMetric>> & Pick<HistorySample, "at" | "cpu" | "gpu" | "memory" | "top">;
type LoadMetric = typeof loadMetrics[number];
type Consumer = { name: string; sum: number; peak: number; active: number };
type Reading = { sum: number; count: number; peak: number };

const emptyReading = (): Reading => ({ sum: 0, peak: 0, count: 0 });
const readings = () => ({ cpu: emptyReading(), gpu: emptyReading(), memory: emptyReading() });
const consumers = () => ({
  cpu: new Map<string, Consumer>(), gpu: new Map<string, Consumer>(),
  memory: new Map<string, Consumer>(), disk: new Map<string, Consumer>(),
});

function record(reading: Reading, value: number) {
  reading.count++;
  reading.sum += value;
  reading.peak = Math.max(reading.peak, value);
}

function recordConsumer(rows: Map<string, Consumer>, name: string, value: number) {
  const row = rows.get(name) ?? { name, sum: 0, peak: 0, active: 0 };
  row.sum += value;
  row.peak = Math.max(row.peak, value);
  row.active++;
  rows.set(name, row);
}

function rank(rows: Map<string, Consumer>, count: number) {
  return [...rows.values()].sort((a, b) => b.sum - a.sum || a.name.localeCompare(b.name)).slice(0, 5)
    .map(row => ({ name: row.name, average: row.sum / count, peak: row.peak, active: row.active }));
}

export function collectUsage(range: AnalysisRange, now: number) {
  const to = Math.floor(now / minute) * minute + minute;
  const from = to - range.hours * 60 * minute;
  const step = range.bucket * minute;
  const total = readings();
  const all = consumers();
  const culprits = new Map<string, number>();
  const buckets = Array.from({ length: (to - from) / step }, () => ({
    load: {
      ...readings(), cpuTemperature: emptyReading(), gpuTemperature: emptyReading(),
      memoryBytes: emptyReading(), disk: emptyReading(), download: emptyReading(), upload: emptyReading(),
    },
    top: consumers(), processSamples: 0,
  }));
  let samples = 0;
  let strainSamples = 0;
  let strained = 0;
  let processSamples = 0;

  function add(sample: AnalysisSample) {
    const bucket = buckets[Math.floor((sample.at - from) / step)];
    if (!bucket) return;
    samples++;
    const cpuStrain = sample.cpu !== null && sample.cpu >= 85;
    const memoryStrain = sample.memory !== null && sample.memory >= 90;
    if (cpuStrain || memoryStrain || (sample.cpu !== null && sample.memory !== null)) strainSamples++;
    if (cpuStrain || memoryStrain) strained++;

    function attribute(resource: "cpu" | "memory") {
      const name = sample.top?.[resource][0]?.name;
      if (name) culprits.set(name, (culprits.get(name) ?? 0) + 1);
    }
    if (cpuStrain) attribute("cpu");
    if (memoryStrain) attribute("memory");

    for (const metric of loadMetrics) {
      const value = sample[metric];
      if (value === null) continue;
      record(total[metric], value);
      record(bucket.load[metric], value);
    }
    for (const metric of extraMetrics) {
      const value = sample[metric];
      if (value != null) record(bucket.load[metric], value);
    }
    if (!sample.top) return;
    processSamples++;
    bucket.processSamples++;
    for (const resource of resources) {
      for (const { name, value } of sample.top[resource]) {
        recordConsumer(all[resource], name, value);
        recordConsumer(bucket.top[resource], name, value);
      }
    }
  }

  function finish() {
    function summarize(reading: Reading) {
      return reading.count ? { average: reading.sum / reading.count, peak: reading.peak } : null;
    }
    function ranked(top: typeof all, count: number) {
      return { cpu: rank(top.cpu, count), gpu: rank(top.gpu, count), memory: rank(top.memory, count), disk: rank(top.disk, count) };
    }
    function average(load: typeof buckets[number]["load"], metric: LoadMetric | ExtraMetric) {
      return summarize(load[metric])?.average ?? null;
    }
    return {
      from, to, step, samples, strainSamples, strained, processSamples,
      culprit: [...culprits].sort((a, b) => b[1] - a[1])[0]?.[0],
      load: { cpu: summarize(total.cpu), gpu: summarize(total.gpu), memory: summarize(total.memory) },
      top: ranked(all, processSamples),
      buckets: buckets.map(({ load, top, processSamples }, index) => ({
        at: from + index * step,
        cpu: average(load, "cpu"), gpu: average(load, "gpu"), memory: average(load, "memory"),
        cpuTemperature: average(load, "cpuTemperature"), gpuTemperature: average(load, "gpuTemperature"),
        memoryBytes: average(load, "memoryBytes"), disk: average(load, "disk"),
        download: average(load, "download"), upload: average(load, "upload"),
        processSamples, top: ranked(top, processSamples),
      })),
    };
  }
  return { from, to, add, finish };
}

export type UsageAnalysis = ReturnType<ReturnType<typeof collectUsage>["finish"]>;

export function historySamples(usage: UsageAnalysis): HistorySample[] {
  return usage.buckets.map(({ top, processSamples, ...metrics }) => {
    function apps(resource: Resource) {
      return top[resource].map(row => ({ name: row.name, value: row.average }));
    }
    return {
      ...metrics, startsSegment: false,
      top: processSamples ? { cpu: apps("cpu"), gpu: apps("gpu"), memory: apps("memory"), disk: apps("disk") } : null,
    };
  });
}
