import type { ProcessGroup, Snapshot } from "./useSystem";

export const historyDuration = 60_000;
export type Resource = "cpu" | "gpu" | "memory" | "disk";
export type HistoryMetric = Resource | "download" | "upload" | "cpuTemperature" | "gpuTemperature";
export const percentMetrics: readonly HistoryMetric[] = ["cpu", "gpu", "memory"];

export interface ProcessUsage {
  name: string;
  count?: number;
  value: number;
}

export interface HistorySample extends Record<HistoryMetric, number | null> {
  at: number;
  startsSegment: boolean;
  memoryBytes: number | null;
  top: Record<Resource, ProcessUsage[]> | null;
}

export function adapterRate(adapters: Snapshot["adapters"] | undefined, key: "receivedBytesPerSecond" | "sentBytesPerSecond") {
  if (!adapters?.length || adapters.some(adapter => adapter[key] === null)) return null;
  return adapters.reduce((total, adapter) => total + (adapter[key] ?? 0), 0);
}

function topProcesses(groups: ProcessGroup[], field: "cpuPercent" | "gpuPercent" | "workingSetBytes" | "ioBytesPerSecond") {
  const top: ProcessUsage[] = [];
  for (const { name, count, [field]: value } of groups) {
    if (value == null || value <= 0) continue;
    const index = top.findIndex(row => row.value < value);
    if (index >= 0) top.splice(index, 0, { name, count, value });
    else if (top.length < 5) top.push({ name, count, value });
    if (top.length > 5) top.pop();
  }
  return top;
}

export function recordUsage(history: HistorySample[], next: Snapshot, at: number, reset: boolean, refreshMs = 1000): HistorySample[] {
  const previous = history[history.length - 1];
  return [
    ...history.filter(sample => sample.at >= at - historyDuration),
    usageSample(next, at, reset || !previous || at - previous.at > refreshMs * 2.5),
  ];
}

export function usageSample(next: Snapshot, at: number, startsSegment: boolean): HistorySample {
  const { totalBytes, availableBytes, processes, performance, adapters, temperatures } = next;
  const { diskReadBytesPerSecond: read, diskWriteBytesPerSecond: write } = performance;
  const memoryBytes = totalBytes && availableBytes != null ? totalBytes - availableBytes : null;
  return {
    at,
    startsSegment,
    cpu: next.cpuPercent,
    gpu: performance.gpuPercent,
    cpuTemperature: temperatures?.cpuCelsius ?? null,
    gpuTemperature: temperatures?.gpuCelsius ?? null,
    memory: totalBytes && memoryBytes != null ? 100 * memoryBytes / totalBytes : null,
    memoryBytes,
    disk: read != null && write != null ? read + write : null,
    download: adapterRate(adapters, "receivedBytesPerSecond"),
    upload: adapterRate(adapters, "sentBytesPerSecond"),
    top: processes && {
      cpu: topProcesses(processes, "cpuPercent"),
      gpu: topProcesses(processes, "gpuPercent"),
      memory: topProcesses(processes, "workingSetBytes"),
      disk: topProcesses(processes, "ioBytesPerSecond"),
    },
  };
}

export function chartX(at: number, latest: number, duration = historyDuration) {
  return 119 - 118 * (latest - at) / duration;
}

export function chartY(value: number, max: number) {
  return 28 - Math.max(0, Math.min(1, value / max)) * 26;
}

export function sampleAtPosition(history: HistorySample[], position: number, step?: number) {
  const latest = history[history.length - 1];
  if (!latest) return undefined;
  if (step) {
    const fraction = Math.max(0, Math.min(1, (120 * position - 1) / 118));
    return history[Math.round(fraction * (history.length - 1))];
  }
  const at = latest.at - (119 - 120 * position) / 118 * historyDuration;
  const index = history.findIndex(sample => sample.at >= at);
  const right = history[index];
  const left = index < 0 ? latest : history[index - 1];
  const nearest = !left || (right && right.at - at < at - left.at) ? right : left;
  if (left && right && !right.startsSegment) return nearest;
  return Math.abs(nearest.at - at) < 750 ? nearest : undefined;
}

export function usagePath(history: HistorySample[], metric: HistoryMetric, max = 100, duration = historyDuration) {
  const last = history[history.length - 1];
  if (!last) return "";
  let path = "";
  let connected = false;
  for (const sample of history) {
    const value = sample[metric];
    if (value === null) {
      connected = false;
      continue;
    }
    const x = chartX(sample.at, last.at, duration).toFixed(2);
    const y = chartY(value, max).toFixed(1);
    path += connected && !sample.startsSegment ? `L${x} ${y}` : `M${x} ${y}h0`;
    connected = true;
  }
  return path;
}
