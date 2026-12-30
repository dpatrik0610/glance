import { expect, test } from "bun:test";
import { defaults, generate, groups } from "../src/password/generate";

test("generator covers every selected group and excludes look-alikes", () => {
  for (let mask = 1; mask < 16; mask++) {
    const enabled = groups.map((_, i) => Boolean(mask & (1 << i)));
    for (const length of [8, 64]) {
      const { value } = generate({ length, enabled, avoidSimilar: true });
      expect(value).toHaveLength(length);
      expect(value).not.toMatch(/[Il1O0o]/);
      expect(groups.map(({ chars }) => [...value].some(c => chars.includes(c)))).toEqual(enabled);
    }
  }
});

test("generator defaults to 20 characters and rejects impossible options", () => {
  expect(generate(defaults).value).toHaveLength(20);
  expect(() => generate({ ...defaults, enabled: [] })).toThrow(RangeError);
  expect(() => generate({ ...defaults, length: 0 })).toThrow(RangeError);
});
