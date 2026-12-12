import type { Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { MemoryLedger } from "./ledger.js";
import { createIntake } from "./server.js";
import { OrderBook } from "./wire.js";

let server: Server | undefined;
afterEach(() => server?.close());

async function start() {
  const ledger = new MemoryLedger();
  ledger.put({ orderHash: "a".repeat(64), state: "released", amount: "1000", utxo: "t#0", note: "secret note", response: '{"store":"demo","sku":"mug","name":"Mug","priceUsd":"0.9"}', updatedAt: 1 });
  ledger.put({ orderHash: "b".repeat(64), state: "released", amount: "1000", utxo: "t#1", response: '{"forecast":"sunny"}', updatedAt: 2 });
  ledger.put({ orderHash: "c".repeat(64), state: "cancelled", amount: "1000", utxo: "t#2", updatedAt: 3 });
  ledger.put({ orderHash: "d".repeat(64), state: "released", amount: "1000", utxo: "t#3", response: "not json", updatedAt: 4 });
  server = createIntake(new OrderBook(), ledger).listen(0);
  await new Promise((r) => server!.once("listening", r));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe("what a web page may read", () => {
  it("/public/store-orders: only store receipts, only four fields, CORS for GET", async () => {
    const res = await fetch(`${await start()}/public/store-orders`);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toEqual([
      { orderHash: "a".repeat(64), state: "released", updatedAt: 1, response: '{"store":"demo","sku":"mug","name":"Mug","priceUsd":"0.9"}' },
    ]);
  });

  it("/status stays closed to web pages: no CORS header", async () => {
    const res = await fetch(`${await start()}/status`);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(((await res.json()) as { ledger: unknown[] }).ledger).toHaveLength(4);
  });
});
