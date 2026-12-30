import { expect, test } from "bun:test";
import { compareFiles } from "../src/compare/compare";

const file = (text: string) => new File([text], "test.txt");

test("distinguishes identical files, line endings and changed lines", async () => {
  expect((await compareFiles(file(""), file(""))).summary).toBe("Identical");
  expect((await compareFiles(file("a\r\n"), file("a\n"))).summary).toBe("Only line endings differ");
  const result = await compareFiles(file("same\nold\n"), file("same\nnew\n"));
  expect(result.summary).toBe("+1  −1 lines");
  expect(result.rows?.slice(-2)).toEqual([{ left: 2, text: "-old" }, { right: 2, text: "+new" }]);
  expect(result.patch).toContain("-old\n+new");
});

test("binary comparisons report the first byte mismatch, including a shorter file", async () => {
  expect((await compareFiles(file("\0a"), file("\0b"))).summary).toContain("byte 1 ");
  expect((await compareFiles(file("\0a"), file("\0ab"))).summary).toContain("byte 2 ");
});
