import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseStoreCsv } from "../mcp/store.js";
import { BASE_SEPOLIA, BASE_SEPOLIA_USDC } from "./config.js";
import { createSeller } from "./seller.js";
import { StockBook } from "./stock.js";

const PAY_TO = "0x000000000000000000000000000000000000dEaD";
const PAYER = "0x2222222222222222222222222222222222222222";
const TX = "0x" + "cd".repeat(32);

// A facilitator that approves everything and counts what it settled: the tests are about the seller, not the chain.
let facilitator: Server;
let facilitatorUrl: string;
const settled: { payTo: string; amount: string }[] = [];
beforeAll(async () => {
  facilitator = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/supported") {
        res.end(JSON.stringify({ kinds: [{ x402Version: 2, scheme: "exact", network: BASE_SEPOLIA }], extensions: [], signers: {} }));
      } else if (req.url === "/verify") {
        res.end(JSON.stringify({ isValid: true, payer: PAYER }));
      } else if (req.url === "/settle") {
        const { paymentRequirements } = JSON.parse(body);
        settled.push({ payTo: paymentRequirements.payTo, amount: paymentRequirements.amount });
        res.end(JSON.stringify({ success: true, transaction: TX, network: BASE_SEPOLIA, payer: PAYER }));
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

const csv = ["id,name,description,price_usd,stock", "mug,Mug,A mug (taza),12.5,1", "pen,Pen,A pen,0.001,2"].join("\n");

async function start() {
  const store = parseStoreCsv(csv, { storeId: "demo", payTo: PAY_TO, baseUrl: "http://x.test" });
  const stock = new StockBook();
  const server = createSeller({ payTo: PAY_TO, facilitatorUrl, stores: [{ storeId: "demo", payTo: PAY_TO, products: store.products, stock }] }).listen(0);
  await new Promise((r) => server.once("listening", r));
  return { server, stock, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

/** A payment the fake facilitator approves: the seller takes the requirements from its own 402. */
async function pay(url: string) {
  const first = await fetch(url);
  const required = JSON.parse(Buffer.from(first.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8"));
  const payload = { x402Version: 2, accepted: required.accepts[0], payload: {}, resource: required.resource };
  return fetch(url, { headers: { "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify(payload)).toString("base64") } });
}

describe("the store's x402 checkout", () => {
  it("asks the product's price, payable to the store, and takes no stock for asking", async () => {
    const { server, stock, base } = await start();
    try {
      const res = await fetch(`${base}/store/demo/products/mug`);
      expect(res.status).toBe(402);
      const accept = JSON.parse(Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8")).accepts[0];
      expect(accept.amount).toBe("12500000");
      expect(accept.payTo.toLowerCase()).toBe(PAY_TO.toLowerCase());
      expect(accept.asset.toLowerCase()).toBe(BASE_SEPOLIA_USDC.toLowerCase());
      expect(stock.left("demo", "mug")).toBe(1);
    } finally {
      server.close();
    }
  });

  it("charges the product's price to payTo and decrements the stock once the payment settles", async () => {
    const { server, stock, base } = await start();
    try {
      settled.length = 0;
      const res = await pay(`${base}/store/demo/products/pen`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ store: "demo", sku: "pen", name: "Pen", priceUsd: "0.001" });
      expect(settled).toEqual([{ payTo: PAY_TO, amount: "1000" }]);
      expect(stock.left("demo", "pen")).toBe(1);
    } finally {
      server.close();
    }
  });

  it("refuses an out-of-stock product with a clear error, before asking for any payment", async () => {
    const { server, stock, base } = await start();
    try {
      stock.set("demo", "mug", 0);
      settled.length = 0;
      const res = await fetch(`${base}/store/demo/products/mug`);
      expect(res.status).toBe(409);
      expect(res.headers.get("PAYMENT-REQUIRED")).toBeNull();
      expect(await res.json()).toMatchObject({ error: expect.stringMatching(/out of stock/i) });
      const paid = await pay(`${base}/store/demo/products/mug`).catch(() => undefined);
      expect(settled).toEqual([]);
      expect(paid).toBeUndefined();
    } finally {
      server.close();
    }
  });

  it("sells the last unit once: the second buyer is refused after the first one settled", async () => {
    const { server, stock, base } = await start();
    try {
      expect((await pay(`${base}/store/demo/products/mug`)).status).toBe(200);
      expect(stock.left("demo", "mug")).toBe(0);
      expect((await fetch(`${base}/store/demo/products/mug`)).status).toBe(409);
    } finally {
      server.close();
    }
  });

  it("answers 404 for an unknown store or product", async () => {
    const { server, base } = await start();
    try {
      expect((await fetch(`${base}/store/demo/products/nope`)).status).toBe(404);
      expect((await fetch(`${base}/store/other/products/mug`)).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe("GET /stores, the read-only catalog for the dashboard", () => {
  it("lists each store with its products, live stock and units sold, open to any page (CORS) and with no payment", async () => {
    const { server, base } = await start();
    try {
      const res = await fetch(`${base}/stores`);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(res.headers.get("PAYMENT-REQUIRED")).toBeNull();
      expect(await res.json()).toEqual([
        {
          storeId: "demo",
          name: "demo",
          payTo: PAY_TO,
          products: [
            { sku: "mug", name: "Mug", description: "A mug (taza)", priceUsd: "12.5", stock: 1, sold: 0 },
            { sku: "pen", name: "Pen", description: "A pen", priceUsd: "0.001", stock: 2, sold: 0 },
          ],
        },
      ]);
    } finally {
      server.close();
    }
  });

  it("follows the stock book: a settled purchase lowers stock and raises sold; a restock shows at once", async () => {
    const { server, stock, base } = await start();
    try {
      expect((await pay(`${base}/store/demo/products/pen`)).status).toBe(200);
      const pen = ((await (await fetch(`${base}/stores`)).json()) as { products: { sku: string; stock: number; sold: number }[] }[])[0]!.products.find((p) => p.sku === "pen");
      expect(pen).toMatchObject({ stock: 1, sold: 1 });
      stock.set("demo", "pen", 5);
      const after = ((await (await fetch(`${base}/stores`)).json()) as { products: { sku: string; stock: number }[] }[])[0]!.products.find((p) => p.sku === "pen");
      expect(after!.stock).toBe(5);
    } finally {
      server.close();
    }
  });

  it("lists nothing when the server has no stores, and refuses anything but GET", async () => {
    const server = createSeller({ payTo: PAY_TO, facilitatorUrl }).listen(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      expect(await (await fetch(`${base}/stores`)).json()).toEqual([]);
      expect((await fetch(`${base}/stores`, { method: "POST" })).status).not.toBe(200);
    } finally {
      server.close();
    }
  });
});

describe("stock book", () => {
  it("keeps the count, never goes below zero, and persists to a file when asked", async () => {
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const file = join(mkdtempSync(join(tmpdir(), "stock-")), "stock.json");
    const book = new StockBook({ file });
    book.set("s", "a", 1);
    expect(book.take("s", "a")).toBe(true);
    expect(book.take("s", "a")).toBe(false);
    expect(book.left("s", "a")).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "s/a": 0 });
    expect(new StockBook({ file }).left("s", "a")).toBe(0);
  });

  it("refuses a corrupt file instead of starting with an empty shop", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "stock-"));
    for (const bad of ["{not json", "[1,2]", '{"s/a":-1}', '{"s/a":"3"}']) {
      const file = join(dir, "bad.json");
      writeFileSync(file, bad);
      expect(() => new StockBook({ file })).toThrow(/corrupt/);
    }
  });

  it("writes through a temp file, leaving none behind", async () => {
    const { mkdtempSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const file = join(mkdtempSync(join(tmpdir(), "stock-")), "stock.json");
    new StockBook({ file }).set("s", "a", 2);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });
});
