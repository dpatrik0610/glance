import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { useGeneral } from "../settings/GeneralSettings";
import { usageSample } from "../system/usageHistory";
import type { Snapshot } from "../system/useSystem";
import { collectUsage, minute, type AnalysisRange, type AnalysisSample } from "./usageAnalysis";

const retention = 30 * 24 * 60 * minute;
const store = "minutes";
const readBatchSize = 512;
let database: Promise<IDBDatabase> | undefined;
let syncing = Promise.resolve();
let prunedAt: number | undefined;
let settingsFailed = false;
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

async function write(rows: string) {
  const now = Date.now();
  const samples = rows.trim().split("\n").map(line => {
    const [at, snapshot]: [number, Snapshot] = JSON.parse(line);
    return usageSample(snapshot, at, false);
  });
  const db = await open();
  const prune = prunedAt === undefined || Math.abs(now - prunedAt) >= 24 * 60 * minute;
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(store, "readwrite");
    const records = transaction.objectStore(store);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    if (prune) records.delete(IDBKeyRange.upperBound(now - retention, true));
    for (const sample of samples) if (sample.at >= now - retention) records.put(sample);
  });
  if (prune) prunedAt = now;
}

async function importPending() {
  let saved: [number, number] | undefined;
  while (true) {
    const batch = await invoke<[number, string] | null>("pending_usage", { saved });
    if (!batch) return;
    const [hour, rows] = batch;
    await write(rows);
    saved = [hour, new TextEncoder().encode(rows).length];
  }
}

export function useUsageRecorder(historyEnabled: boolean) {
  const enabled = useGeneral().keepHistory && historyEnabled;
  useEffect(() => {
    if (!isTauri()) return;
    void invoke("set_usage_recording", { enabled }).then(
      () => { settingsFailed = false; },
      () => { settingsFailed = true; publishResult(true); },
    );
  }, [enabled]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    function sync() {
      if (!active || document.hidden) return;
      syncing = syncing.then(importPending).then(() => publishResult(false), () => publishResult(true));
    }
    const stop = listen<boolean>("usage-recorded", ({ payload }) => {
      if (payload) publishResult(true);
      else sync();
    });
    document.addEventListener("visibilitychange", sync);
    void stop.then(sync, () => publishResult(true));
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", sync);
      void stop.then(unlisten => unlisten(), () => {});
    };
  }, []);
}

function publishResult(failed: boolean) {
  writeFailed = failed;
  usageChanges.dispatchEvent(new Event("change"));
}

export async function readUsage(range: AnalysisRange) {
  await syncing;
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
  return { usage: usage.finish(), writeFailed: settingsFailed || writeFailed };
}
