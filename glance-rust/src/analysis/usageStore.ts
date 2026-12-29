import { usageSample } from "../system/usageHistory";
import type { Snapshot } from "../system/useSystem";
import { collectUsage, minute, type AnalysisRange, type AnalysisSample } from "./usageAnalysis";

const retention = 30 * 24 * 60 * minute;
const store = "minutes";
const readBatchSize = 512;
let database: Promise<IDBDatabase> | undefined;
let capturedAt: number | undefined;
let prunedAt: number | undefined;
let writeFailed = false;
export const usageChanges = new EventTarget();

function open(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("glance-usage", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store, { keyPath: "at" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

async function write(sample: AnalysisSample) {
  const db = await open();
  const prune = prunedAt === undefined || Math.abs(sample.at - prunedAt) >= 24 * 60 * minute;
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(store, "readwrite");
    const records = transaction.objectStore(store);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    if (prune) records.delete(IDBKeyRange.upperBound(sample.at - retention, true));
    records.put(sample);
  });
  if (prune) prunedAt = sample.at;
}

export function captureUsage(snapshot: Snapshot, now: number) {
  const at = Math.floor(now / minute) * minute;
  if (at === capturedAt) return;
  const sample = usageSample(snapshot, at, false);
  if (!sample.top && [sample.cpu, sample.gpu, sample.memory, sample.disk, sample.download, sample.upload,
    sample.cpuTemperature, sample.gpuTemperature].every(value => value === null)) return;
  capturedAt = at;
  void write(sample).then(
    () => publishResult(false),
    () => publishResult(true),
  );
}

function publishResult(failed: boolean) {
  writeFailed = failed;
  usageChanges.dispatchEvent(new Event("change"));
}

export async function readUsage(range: AnalysisRange) {
  const usage = collectUsage(range, Date.now());
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(store);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    const records = transaction.objectStore(store);

    function readBatch(from: number, exclusive: boolean) {
      const request = records.getAll(IDBKeyRange.bound(from, usage.to, exclusive, true), readBatchSize);
      request.onsuccess = () => {
        const batch = request.result as AnalysisSample[];
        for (const sample of batch) usage.add(sample);
        if (batch.length === readBatchSize) readBatch(batch[batch.length - 1].at, true);
      };
    }

    readBatch(usage.from, false);
  });
  return { usage: usage.finish(), writeFailed };
}
