import { expect, test } from "bun:test";
import { restoreFolders } from "../src/terminal/folders";

test("missing and damaged storage start with no custom folders", () => {
  expect(restoreFolders(null)).toEqual([]);
  expect(restoreFolders("{bad")).toEqual([]);
});

test("saved folders reopen in order without duplicate or empty entries", () => {
  const project = "C:\\Work Space";
  const tools = "D:\\Tools";
  expect(restoreFolders(JSON.stringify([project, null, "", project, tools]))).toEqual([project, tools]);
});
