import { readFileSync, statSync, utimesSync } from "node:fs";

// Cargo tracks the timestamps of every file embedded by Tauri.
function outputs() {
  return Array.from(new Bun.Glob("dist/**/*").scanSync({ dot: true, onlyFiles: true }));
}

const previous = new Map(outputs().map(path => [
  path, { data: readFileSync(path), modified: statSync(path).mtime },
]));

const code = await Bun.spawn(["vite", "build", ...process.argv.slice(2)], {
  stdout: "inherit", stderr: "inherit",
}).exited;
if (code) process.exit(code);

const files = outputs();
if (files.length === previous.size && files.every(path => previous.get(path)?.data.equals(readFileSync(path)))) {
  for (const [path, { modified }] of previous) {
    utimesSync(path, statSync(path).atime, modified);
  }
}
