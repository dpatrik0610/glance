import { expect, test } from "bun:test";
import { temperature } from "../src/system/format";

test("temperature rounds only after converting the Celsius reading", () => {
  expect(temperature(42.4, false)).toBe("42 °C");
  expect(temperature(42.4, true)).toBe("108 °F");
  expect(temperature(0, true)).toBe("32 °F");
});
