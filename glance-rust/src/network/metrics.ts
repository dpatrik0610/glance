import { adapterRate } from "../system/usageHistory";
import type { Snapshot } from "../system/useSystem";

export interface Adapter {
  id: number;
  name: string;
  detail: string;
  fields: { label: string; values: string[] }[];
}

export interface Connection {
  pid: number;
  process: string;
  remote: string;
  port: number;
}

export function connectionsMatching(connections: Connection[], query: string) {
  const filter = query.trim().toLowerCase();
  return filter ? connections.filter(row => row.process.toLowerCase().includes(filter)
    || row.remote.toLowerCase().includes(filter) || String(row.port) === filter) : connections;
}

export function traffic(adapters: Adapter[], counters: Snapshot["adapters"] | undefined) {
  const online = adapters.filter(adapter => adapter.fields.some(field => field.label === "Gateway"));
  const rows = counters?.filter(row => online.some(adapter => adapter.id === row.id));
  if (!rows?.length || rows.length !== online.length) return null;
  return {
    download: adapterRate(rows, "receivedBytesPerSecond"),
    upload: adapterRate(rows, "sentBytesPerSecond"),
    received: rows.reduce((sum, row) => sum + row.receivedBytes, 0),
    sent: rows.reduce((sum, row) => sum + row.sentBytes, 0),
  };
}

export function latencyStats(pings: readonly (number | null)[]) {
  const replies = pings.filter(value => value !== null);
  const changes = replies.slice(1).reduce((sum, value, i) => sum + Math.abs(value - replies[i]), 0);
  return {
    jitter: replies.length > 1 ? Math.round(changes / (replies.length - 1)) : 0,
    loss: pings.length ? Math.round(100 * (pings.length - replies.length) / pings.length) : 0,
  };
}
