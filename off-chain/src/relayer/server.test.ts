import type { Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { MemoryLedger } from "./ledger.js";
import { createIntake } from "./server.js";
import { OrderBook } from "./wire.js";

let server: Server | undefined;
afterEach(() => server?.close());

describe("GET /status for the dashboard", () => {
  it("is readable from a browser page (CORS for GET) and shows the ledger", async () => {
    const ledger = new MemoryLedger();
    ledger.put({ orderHash: "a".repeat(64), state: "released", amount: "1000", utxo: "t#0", response: '{"store":"demo"}', updatedAt: 1 });
    server = createIntake(new OrderBook(), ledger).listen(0);
    await new Promise((r) => server!.once("listening", r));
    const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/status`);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({ registered: 0, ledger: [{ state: "released", response: '{"store":"demo"}' }] });
  });
});
