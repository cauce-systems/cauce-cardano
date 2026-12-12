// A product that sells out between the quote and the buy (#95). The pieces are covered one by one
// (the seller answers 409 before any payment: base/store-seller.test.ts; a failed payment is cancelled:
// relayer.test.ts); this runs them together: the real seller, the real x402 payer and the real relayer,
// with only the chain and the facilitator faked.
import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generatePrivateKey } from "viem/accounts";

import { BASE_SEPOLIA, BASE_SEPOLIA_USDC } from "../base/config.js";
import { payX402 } from "../base/pay.js";
import { createSeller } from "../base/seller.js";
import { StockBook } from "../base/stock.js";
import { parseStoreCsv } from "../mcp/store.js";
import { MemoryLedger } from "./ledger.js";
import { orderHash, usdToAtomic } from "./order.js";
import { Relayer, type SeenOrder } from "./relayer.js";

const NOW = 1_800_000_000_000;
const STORE = "0x000000000000000000000000000000000000dEaD" as const;
const TX = "0x" + "cd".repeat(32);

let facilitator: Server;
let facilitatorUrl: string;
const settled: string[] = [];
beforeAll(async () => {
  facilitator = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/supported") res.end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: "exact", network: BASE_SEPOLIA }], extensions: [], signers: {} }));
      else if (req.url === "/verify") res.end(JSON.stringify({ isValid: true, payer: "0x2222222222222222222222222222222222222222" }));
      else if (req.url === "/settle") {
        settled.push(body);
        res.end(JSON.stringify({ success: true, transaction: TX, network: BASE_SEPOLIA, payer: "0x2222222222222222222222222222222222222222" }));
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
  }).listen(0);
  await new Promise((r) => facilitator.once("listening", r));
  facilitatorUrl = `http://127.0.0.1:${(facilitator.address() as { port: number }).port}`;
});
afterAll(() => facilitator.close());

async function run(stockAfterQuote: number) {
  const csv = "id,name,description,price_usd,stock\nmug,Mug,A mug,0.9,1";
  const store = parseStoreCsv(csv, { storeId: "demo", payTo: STORE, baseUrl: "http://x.test" });
  const stock = new StockBook();
  const server = createSeller({ payTo: STORE, facilitatorUrl, stores: [{ storeId: "demo", payTo: STORE, products: store.products, stock }] }).listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const resource = `http://127.0.0.1:${(server.address() as { port: number }).port}/store/demo/products/mug`;
    // The quote: the agent asks the price while the mug is in stock.
    const asked = await fetch(resource);
    expect(asked.status).toBe(402);
    // Then the shelf empties (another buyer, or the shop sold it elsewhere), before the agent buys.
    stock.set("demo", "mug", stockAfterQuote);

    const off = { resource, payTo: STORE, amountUsd: "0.9", quoteId: "q1" };
    const order: SeenOrder = { ref: { txHash: "aa".repeat(32), outputIndex: 0 }, orderHash: orderHash(off), buyerIsKeyAddress: true, price: 100_000_000n, deadline: NOW + 10 * 60_000 };
    const key = generatePrivateKey(); // a throwaway key: this test never touches a chain
    const calls = { cancel: 0, release: 0 };
    const ledger = new MemoryLedger();
    const relayer = new Relayer(
      {
        now: () => NOW,
        listOrders: async () => [order],
        lookup: (h) => (h === order.orderHash ? off : undefined),
        pay: async (o) => {
          const r = await payX402(o.resource, key, { maxAmount: usdToAtomic(o.amountUsd), payTo: o.payTo });
          return { txHash: r.txHash, response: JSON.stringify(r.body) };
        },
        release: async () => ((calls.release += 1), { txHash: "c".repeat(64) }),
        cancel: async () => ((calls.cancel += 1), { txHash: "d".repeat(64) }),
        ledger,
      },
      { maxPerOrder: usdToAtomic("2"), maxPerDay: usdToAtomic("10"), lovelacePerUsd: 3_000_000n, minMarginMs: 3 * 60_000, releaseAttempts: 1, retryDelayMs: 0 },
    );
    settled.length = 0;
    const outcome = (await relayer.tick())[0]?.outcome;
    return { outcome, calls, settled: [...settled], state: ledger.get(order.orderHash)?.state, asset: BASE_SEPOLIA_USDC };
  } finally {
    server.close();
  }
}

describe("a product that sold out between the quote and the buy", () => {
  it("is cancelled and refunded by the relayer, and nothing is paid on Base", async () => {
    const r = await run(0);
    expect(r.outcome).toBe("cancelled:payment-failed");
    expect(r.calls).toEqual({ cancel: 1, release: 0 });
    expect(r.state).toBe("cancelled");
    expect(r.settled).toEqual([]); // the facilitator never saw a payment
  });

  it("control: with the unit still on the shelf the same order is paid and released", async () => {
    const r = await run(1);
    expect(r.outcome).toMatch(/released|paid/);
    expect(r.calls).toEqual({ cancel: 0, release: 1 });
    expect(r.settled).toHaveLength(1);
  });
});
