import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

test("Vite preserves embedded asset timestamps only for identical builds", () => {
  const cwd = mkdtempSync(join(tmpdir(), "glance-build-"));
  const input = join(cwd, "index.html");
  const output = join(cwd, "dist", "index.html");
  const build = () => {
    const result = Bun.spawnSync([process.execPath, resolve("scripts/frontend.ts")], {
      cwd,
      env: { ...process.env, PATH: [resolve("node_modules/.bin"), process.env.PATH].join(delimiter) },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return statSync(output).mtimeMs;
  };
  try {
    writeFileSync(input, "<p>before</p>");
    build();
    utimesSync(output, 1000, 1000);
    expect(build()).toBe(1_000_000);
    writeFileSync(input, "<p>after</p>");
    expect(build()).toBeGreaterThan(1_000_000);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 15_000);
