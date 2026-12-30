import { invoke } from "@tauri-apps/api/core";
import { bytes } from "../system/format";

export interface Account { id?: string; name?: string; legacy?: boolean }
export interface Deploy {
  status: string; date: string; message?: string; branch?: string; author?: string; commit?: string; url?: string;
}
export interface Project {
  name: string; date: string; domain?: string; latest?: Deploy; kind: "Worker" | "Pages";
}
interface Invocation {
  dimensions: { scriptName: string; datetimeHour: string };
  sum: { requests: number; errors: number };
  quantiles: { cpuTimeP50: number };
}
interface StorageGroup { dimensions: { bucketName: string }; max: { payloadSize: number; metadataSize: number } }
interface Database { uuid: string; name: string; file_size?: number; num_tables?: number }
interface Namespace { id: string; title: string }
interface Bucket { name: string; location: string }
export interface Zone { id: string; name_servers?: string[]; paused?: boolean; status: string; name: string; plan?: { name: string } }

export const dash = "https://dash.cloudflare.com/";
const permissions = ["workers_scripts", "page", "account_analytics", "d1", "workers_kv_storage", "workers_r2", "zone"];
export const template = dash + "profile/api-tokens?name=Glance&accountId=*&zoneId=all&permissionGroupKeys="
  + encodeURIComponent(JSON.stringify(permissions.map(key => ({ key, type: "read" }))));

export function cloud<T>(action: string, account?: string, name?: string, token?: string) {
  return invoke<T>("cloudflare", { action, account, name, token });
}

export function usage(groups: Invocation[], now = Date.now()) {
  const result = new Map<string, { requests: number; errors: number; cpu: number; hourly: number[] }>();
  for (const { dimensions, sum, quantiles } of groups) {
    const row = result.get(dimensions.scriptName) ?? { requests: 0, errors: 0, cpu: 0, hourly: Array(24).fill(0) };
    row.requests += sum.requests;
    row.errors += sum.errors;
    row.cpu += (quantiles?.cpuTimeP50 ?? 0) * sum.requests / 1000;
    const index = 23 + Math.floor(Date.parse(dimensions.datetimeHour) / 3600000) - Math.floor(now / 3600000);
    if (index >= 0 && index < 24) row.hourly[index] += sum.requests;
    result.set(dimensions.scriptName, row);
  }
  return result;
}

function sections(account: string) {
  const errors: string[] = [];
  function read<T>(action: string, fallback: T) {
    return cloud<T>(action, account).catch(reason => {
      errors.push(action + " · " + String(reason));
      return fallback;
    });
  }
  return { errors, read };
}

export async function apps(account: string) {
  const { errors, read } = sections(account);
  const [workers, pages, domain] = await Promise.all([
    read<Project[]>("workers", []), read<Project[]>("pages", []),
    cloud<{ subdomain: string }>("domain", account).catch(() => null),
  ]);
  const projects = [
    ...workers.map(p => ({ ...p, kind: "Worker" as const })),
    ...pages.map(p => ({ ...p, kind: "Pages" as const })),
  ].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return { projects, errors, domain: domain?.subdomain };
}

export async function storage(account: string) {
  const { errors, read } = sections(account);
  const [db, kv, r2] = await Promise.all([
    read<Database[]>("d1", []), read<Namespace[]>("kv", []),
    read<{ buckets: Bucket[] }>("r2", { buckets: [] }),
  ]);
  const stores = [
    ...db.map(d => ({ name: d.name, kind: "D1" as const, id: d.uuid, info: [d.num_tables != null && d.num_tables + " tables", bytes(d.file_size)].filter(Boolean).join(" · "), path: "workers/d1/databases/" + d.uuid })),
    ...kv.map(k => ({ name: k.title, kind: "KV" as const, id: k.id, info: "Key-value namespace", path: "workers/kv/namespaces/" + k.id })),
    ...r2.buckets.map(b => ({ name: b.name, kind: "R2" as const, info: b.location, id: b.name, path: "r2/default/buckets/" + encodeURIComponent(b.name) })),
  ];
  return { stores, errors };
}

export async function workerTraffic(account: string) {
  const data = await cloud<{ workersInvocationsAdaptive: Invocation[] }>("traffic", account);
  return usage(data?.workersInvocationsAdaptive ?? []);
}

export async function bucketSizes(account: string) {
  const data = await cloud<{ r2StorageAdaptiveGroups: StorageGroup[] }>("sizes", account);
  const sizes = new Map<string, number>();
  for (const { dimensions, max } of data?.r2StorageAdaptiveGroups ?? []) {
    if (!sizes.has(dimensions.bucketName)) sizes.set(dimensions.bucketName, max.payloadSize + max.metadataSize);
  }
  return sizes;
}
