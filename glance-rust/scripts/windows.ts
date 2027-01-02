import { copyFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import config from "../src-tauri/tauri.conf.json";

const mode = process.argv[2];
if (process.platform !== "win32" || process.arch !== "x64" || !["dev", "release"].includes(mode)) {
  throw new Error("Run bun run build:dev or build:release on Windows x64.");
}
const dev = mode === "dev";
const target = `src-tauri/target/${dev ? "debug" : "release"}`;
const out = `src-tauri/target/artifacts/${mode}`;
const args = ["bun", "run", "tauri", "build", "--ci"];
const env = { ...process.env };
if (dev) {
  args.push("--debug", "--no-bundle", "--features", "tauri/devtools", "--config", JSON.stringify({ productName: "Glance Dev" }));
} else {
  const key = join(homedir(), ".tauri", "glance-rust", "updater.key");
  if (!env.TAURI_SIGNING_PRIVATE_KEY && !await Bun.file(key).exists()) {
    throw new Error(`Restore the original signing key at ${key} or set TAURI_SIGNING_PRIVATE_KEY.`);
  }
  env.TAURI_SIGNING_PRIVATE_KEY ||= key;
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";
  args.push("--config", JSON.stringify({ bundle: { createUpdaterArtifacts: true } }));
}
const code = await Bun.spawn(args, { env, stdout: "inherit", stderr: "inherit" }).exited;
if (code) process.exit(code);

await mkdir(out, { recursive: true });
await copyFile(`${target}/glance-rust.exe`, `${out}/${dev ? "Glance-Dev" : "glance-rust"}.exe`);
if (!dev) {
  const { version, productName } = config;
  const installer = `${target}/bundle/nsis/${productName}_${version}_x64-setup.exe`;
  const name = `Glance-Rust-${version}-x64-setup.exe`;
  const signature = (await Bun.file(installer + ".sig").text()).trim();
  const url = new URL(config.plugins.updater.endpoints[0]);
  url.pathname = url.pathname.replace(/latest\.json$/, name);
  await copyFile(installer, `${out}/${name}`);
  await copyFile(installer + ".sig", `${out}/${name}.sig`);
  const manifest = { version, platforms: { "windows-x86_64": { signature, url: url.href } } };
  await Bun.write(`${out}/latest.json`, JSON.stringify(manifest, null, 2));
}
console.log(`Built ${out}`);
