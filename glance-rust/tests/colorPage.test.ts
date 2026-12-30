import { expect, test } from "bun:test";
import { describeColor, grade, parseColor } from "../src/color/colors";

test("normalizes hex and RGB, rejecting invalid channels", () => {
  for (const input of ["#f60", "ff6600", "rgb(255, 102, 0)", "255 102 0"])
    expect(parseColor(input)).toBe("#FF6600");
  for (const input of ["#12345", "-1 2 3", "300 0 0", "hsl(1,2,3)"])
    expect(parseColor(input)).toBeUndefined();
});

test("primary color formats and palettes match legacy values", () => {
  const { formats, palettes } = describeColor("#FF0000");
  expect(formats.OKLCH).toBe("oklch(62.8% 0.258 29.2)");
  expect(formats.HSL).toBe("hsl(0, 100%, 50%)");
  expect(palettes.Triadic).toEqual(["#FF0000", "#00FF00", "#0000FF"]);
  expect(palettes.Analogous[0]).toBe("#FF00FF");
});

test("black and white contrast and WCAG thresholds", () => {
  const { formats, contrast } = describeColor("#000000");
  expect(formats.CMYK).toBe("cmyk(0%, 0%, 0%, 100%)");
  expect(contrast).toEqual({ white: 21, black: 1 });
  expect([7, 4.5, 3, 2.9].map(grade)).toEqual(["AAA", "AA", "AA large", "Fail"]);
});
