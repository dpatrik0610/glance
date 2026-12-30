import { expect, test } from "bun:test";
import { clockText, nextDeadline, parseDuration, parseSetting, type Schedule } from "../src/timer/schedule";

test("timer input accepts minutes, minutes and seconds, or hours", () => {
  expect(parseDuration("25")).toBe(1500000);
  expect(parseDuration(" 1:30 ")).toBe(90000);
  expect(parseDuration("1:00:00")).toBe(3600000);
  for (const invalid of ["0", "-1", "", "2:", "1::1", "2.5", "1:1:1:1", "9".repeat(20)]) {
    expect(parseDuration(invalid)).toBeNull();
  }
  expect(clockText(1)).toBe("00:01");
  expect(clockText(59999)).toBe("01:00");
  expect(clockText(-1)).toBe("00:00");
});

test("Pomodoro accepts decimal minutes and integral round counts", () => {
  expect(parseSetting("work", "1,5")).toBe(90000);
  expect(parseSetting("short", ".5")).toBe(30000);
  expect(parseSetting("long", "601")).toBeNull();
  expect(parseSetting("every", "99")).toBe(99);
  for (const value of ["-1", "0", "100", "3.5", ""]) expect(parseSetting("every", value)).toBeNull();
});

test("sidebar prefers the first running deadline and ignores paused clocks", () => {
  const schedule: Schedule = {
    pomo: { work: 60000, short: 30000, long: 90000, every: 4, done: 0, phase: "work", clock: { ends: 9000, left: 0 } },
    timers: [{ id: "1", name: "Tea", length: 3000, clock: { ends: 5000, left: 0 } }],
  };
  expect(nextDeadline(schedule)).toBe(5000);
  schedule.timers[0].clock = { ends: null, left: 1000 };
  expect(nextDeadline(schedule)).toBe(9000);
  schedule.pomo.clock.ends = null;
  expect(nextDeadline(schedule)).toBeNull();
});
