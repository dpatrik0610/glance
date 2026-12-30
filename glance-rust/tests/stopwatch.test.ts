import { expect, test } from "bun:test";
import { elapsed, emptyWatch, formatTime, restoreWatch, updateWatch } from "../src/timer/stopwatch";

test("stopwatch keeps running through reload and excludes stopped time", () => {
  let watch = updateWatch(emptyWatch, "toggle", 100);
  watch = updateWatch(watch, "lap", 1250);
  watch = restoreWatch(JSON.parse(JSON.stringify(watch)));
  watch = updateWatch(watch, "toggle", 2100);
  expect(elapsed(watch, 9000)).toBe(2000);
  expect(updateWatch(watch, "lap", 9100)).toBe(watch);
  watch = updateWatch(watch, "toggle", 10000);
  watch = updateWatch(watch, "lap", 10300);
  expect(watch.laps).toEqual([1150, 2300]);
  expect(updateWatch(watch, "reset", 10400)).toEqual(emptyWatch);
});

test("stopwatch rejects malformed and out-of-order lap records", () => {
  expect(restoreWatch({ ...emptyWatch, started: "now" })).toEqual(emptyWatch);
  expect(restoreWatch({ ...emptyWatch, accumulated: 300, laps: [200, 100] })).toEqual(emptyWatch);
});

test("stopwatch displays tenths and keeps hours after a full day", () => {
  expect(formatTime(3599999)).toBe("59:59.9");
  expect(formatTime(3600000)).toBe("1:00:00.0");
  expect(formatTime(90000100, false)).toBe("25:00:00");
});
