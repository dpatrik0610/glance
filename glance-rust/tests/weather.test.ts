import { expect, test } from "bun:test";
import { condition, degrees, nextHours, validCity } from "../src/weather/weather";

test("the 24-hour chart starts at the city's current hour and crosses midnight", () => {
  const time = Array.from({ length: 48 }, (_, i) =>
    new Date(Date.UTC(2026, 11, 30, i)).toISOString().slice(0, 16));
  const hours = nextHours({ time, temperature_2m: time.map((_, i) => i),
    precipitation_probability: time.map((_, i) => i) }, "2026-12-30T23:45", true);
  expect(hours).toHaveLength(24);
  expect(hours[0]).toEqual({ time: "2026-12-30T23:00", temp: 73, rain: 23 });
  expect(hours.at(-1)?.time).toBe("2026-12-31T22:00");
});

test("weather handles freezing temperatures, nighttime and bad coordinates", () => {
  expect(degrees(-2.5, false)).toBe(-3);
  expect(degrees(0, true)).toBe(32);
  expect(condition(0, false)).toEqual(["☾", "Clear"]);
  expect(condition(95)[1]).toBe("Thunderstorm");
  expect(validCity({ name: "Invalid", latitude: 91, longitude: 0 })).toBe(false);
});
