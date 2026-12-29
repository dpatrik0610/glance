import { expect, test } from "bun:test";
import type { Snapshot } from "../src/system/useSystem";
import { chartX, recordUsage, sampleAtPosition, usagePath } from "../src/system/usageHistory";

const reading: Snapshot = {
  cpuPercent: 35, availableBytes: 500, totalBytes: 1000, logicalProcessors: 4, uptimeSeconds: 100,
  performance: {
    gpuPercent: 0, dedicatedGpuBytes: null, diskReadBytesPerSecond: null, diskWriteBytesPerSecond: null,
  },
  adapters: null, volumes: null, processes: null,
};

test("history retains one minute and calculates memory usage", () => {
  const first = recordUsage([], reading, 1000, true);
  const next = recordUsage(first, reading, 61_001, false);
  expect(next).toEqual([{ at: 61_001, startsSegment: true, cpu: 35, gpu: 0, memory: 50, memoryBytes: 500,
    disk: null, download: null, upload: null, cpuTemperature: null, gpuTemperature: null, top: null }]);
});

test("slow refresh keeps connected samples inspectable and fast refresh still retains a minute", () => {
  const first = recordUsage([], reading, 0, true, 5000);
  const slow = recordUsage(first, reading, 5100, false, 5000);
  expect(slow[1].startsSegment).toBe(false);
  expect(sampleAtPosition(slow, chartX(3000, 5100) / 120)).toBe(slow[1]);
  expect(sampleAtPosition(slow, 1)).toBe(slow[1]);

  let fast = recordUsage([], reading, 0, true, 250);
  for (let at = 250; at <= 60_250; at += 250) fast = recordUsage(fast, reading, at, false, 250);
  expect(fast).toHaveLength(241);
  expect(fast[0].at).toBe(250);
  expect(recordUsage(fast, reading, 62_000, false, 250).at(-1)?.startsSegment).toBe(true);
});

test("hover reads the captured process groups and leaves unobserved gaps empty", () => {
  const processes = Array.from({ length: 8 }, (_, index) => ({
    name: `app-${index}`, count: 2, cpuPercent: index, gpuPercent: 8 - index,
    workingSetBytes: index * 100, privateBytes: index * 90, ioBytesPerSecond: index * 10,
    readBytesPerSecond: index * 2, writeBytesPerSecond: index * 8, networkEndpoints: null,
  }));
  const first = recordUsage([], { ...reading, processes }, 1000, true);
  const history = recordUsage(first, reading, 6000, true);
  const selected = sampleAtPosition(history, chartX(1000, 6000) / 120);
  expect(selected?.top?.cpu.map(app => app.value)).toEqual([7, 6, 5, 4, 3]);
  expect(selected?.top?.gpu[0]).toEqual({ name: "app-0", count: 2, value: 8 });
  expect(sampleAtPosition(history, chartX(3000, 6000) / 120)).toBeUndefined();
});

test("chart draws separate segments across a restart and missing readings", () => {
  const first = recordUsage([], reading, 1000, true);
  const second = recordUsage(first, reading, 2000, false);
  const resumed = recordUsage(second, reading, 3000, true);
  const missing = recordUsage(resumed, { ...reading, cpuPercent: null }, 4000, false);
  const latest = recordUsage(missing, reading, 5000, false);
  expect(usagePath(latest, "cpu").match(/[ML]/g)).toEqual(["M", "L", "M", "M"]);
});
