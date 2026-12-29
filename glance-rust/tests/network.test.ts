import { expect, test } from "bun:test";
import { connectionsMatching, latencyStats, traffic } from "../src/network/metrics";

test("jitter compares consecutive replies while counting timeouts as loss", () => {
  expect(latencyStats([8, null, 12, 10])).toEqual({ jitter: 3, loss: 25 });
  expect(latencyStats([null])).toEqual({ jitter: 0, loss: 100 });
});

test("connections match partial names and addresses but only complete ports", () => {
  const rows = [{ pid: 3, process: "Browser", remote: "2001:db8::1", port: 443 }];
  for (const query of [" BROW ", "DB8", "443", ""]) expect(connectionsMatching(rows, query)).toEqual(rows);
  expect(connectionsMatching(rows, "44")).toEqual([]);
});

test("traffic totals exclude local-only adapters and keep pending rates unavailable", () => {
  const link = { id: 1, name: "LAN", detail: "", fields: [{ label: "Gateway", values: ["192.168.1.1"] }] };
  const counter = { id: 1, name: "LAN", receivedBytes: 100, sentBytes: 50, receivedBytesPerSecond: null, sentBytesPerSecond: 5 };
  expect(traffic([link, { ...link, id: 2, fields: [] }], [counter, { ...counter, id: 2 }]))
    .toEqual({ download: null, upload: 5, received: 100, sent: 50 });
  expect(traffic([link], [])).toBeNull();
});
