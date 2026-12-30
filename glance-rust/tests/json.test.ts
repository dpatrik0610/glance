import { expect, test } from "bun:test";
import { checkJson, formatJson } from "../src/json/json";

test("format and minify preserve raw strings, numbers, key order and duplicates", () => {
  const raw = String.raw`{"z":9007199254740993,"z":[-1.20e+8,{},[]],"a":"a b \" \u0020 ` + '😀"}';
  const pretty = formatJson(" " + raw + "\n", true);
  expect(pretty).toContain('\n  "z": [\n    -1.20e+8,\n    {},\n    []\n  ]');
  expect(formatJson(pretty, false)).toBe(raw);
  expect(checkJson(pretty).message).toContain("3 keys");
  expect(checkJson("[{},[1,2],null]").message).toContain("3 items");
});

test("strict validation reports UTF-16 caret offsets and limits nesting", () => {
  const input = '[\n  "😀",]';
  expect(checkJson(input).problem?.offset).toBe(input.indexOf("]"));
  expect(checkJson(input).message).toContain("Line 2, column 8");
  for (const text of ["// comment\n1", "01", "1e+", "[1,]", "true false", "[".repeat(65) + "]".repeat(65)])
    expect(checkJson(text).valid).toBe(false);
  expect(checkJson("  ").problem).toBeNull();
});
