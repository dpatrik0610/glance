import { formatPatch, structuredPatch } from "diff";
import { bytes } from "../system/format";

type Row = { left?: number; right?: number; text: string };
export type Comparison = { summary: string; rows?: Row[]; patch?: string };

const chunkSize = 1024 * 1024;

async function firstDifference(left: File, right: File) {
  const size = Math.min(left.size, right.size);
  for (let offset = 0; offset < size; offset += chunkSize) {
    const end = Math.min(size, offset + chunkSize);
    const [a, b] = await Promise.all([left, right].map(async file =>
      new Uint8Array(await file.slice(offset, end).arrayBuffer())));
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return offset + i;
    }
  }
  return left.size === right.size ? -1 : size;
}

async function readText(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  if (data.subarray(0, 8000).includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return null;
  }
}

export async function compareFiles(left: File, right: File): Promise<Comparison> {
  const offset = await firstDifference(left, right);
  if (offset < 0) return { summary: "Identical" };
  const difference = "First difference at byte " + offset.toLocaleString() + " · " + bytes(left.size) + " vs " + bytes(right.size);
  if (Math.max(left.size, right.size) > 2 * chunkSize) return { summary: difference + " · Preview limited to 2 MiB per file" };
  const [a, b] = await Promise.all([readText(left), readText(right)]);
  if (a === null || b === null) return { summary: difference + " · Binary or non-UTF-8" };
  const patch = structuredPatch(left.name, right.name, a, b, "", "", { stripTrailingCr: true, timeout: 1000 });
  if (!patch) return { summary: difference + " · Line comparison timed out" };
  if (!patch.hunks.length) return { summary: "Only line endings differ" };

  let added = 0, removed = 0;
  const rows: Row[] = [];
  const limit = 2000;
  let total = 0;
  for (const hunk of patch.hunks) {
    let l = hunk.oldStart, r = hunk.newStart;
    if (rows.length < limit) rows.push({ text: "@@ -" + l + " +" + r + " @@" });
    total++;
    for (const text of hunk.lines) {
      if (text.startsWith("+")) added++;
      if (text.startsWith("-")) removed++;
      total++;
      if (rows.length >= limit) continue;
      rows.push({
        left: " -".includes(text[0]) ? l++ : undefined,
        right: " +".includes(text[0]) ? r++ : undefined,
        text,
      });
    }
  }
  const summary = "+" + added + "  −" + removed + " lines" + (total > limit ? " · First 2,000 rows shown" : "");
  return { summary, rows, patch: formatPatch(patch) };
}
