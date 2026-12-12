import { readFileSync } from "node:fs";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";

import { BASE_SEPOLIA, BASE_SEPOLIA_USDC } from "../base/config.js";
import { orderHash } from "../relayer/order.js";
import { LAUNCH_SETTINGS } from "../settings.js";
import { parseCatalog, searchApis } from "./catalog.js";
import type { McpContext } from "./context.js";
import { QuoteStore } from "./quotes.js";
import { createMcpApp } from "./server.js";
import { parseStoreCsv } from "./store.js";

const PAY_TO = "0x000000000000000000000000000000000000dEaD";
const BASE_URL = "http://seller.test";
const HEADER = "id,name,description,price_usd,stock";
const opts = { storeId: "demo", payTo: PAY_TO, baseUrl: BASE_URL };
const csv = (...rows: string[]) => [HEADER, ...rows].join("\n");

describe("store CSV import", () => {
  it("turns each row into a product and a catalog entry", () => {
    const store = parseStoreCsv(csv('mug,Ceramic mug,"Blue mug (taza), 300 ml",12.5,7', "pen,Pen,A pen,1,0"), opts);
    expect(store.products).toEqual([
      { sku: "mug", name: "Ceramic mug", description: "Blue mug (taza), 300 ml", priceUsd: "12.5", stock: 7 },
      { sku: "pen", name: "Pen", description: "A pen", priceUsd: "1", stock: 0 },
    ]);
    const [mug] = store.apis;
    expect(mug).toMatchObject({
      id: "demo-mug",
      name: "Ceramic mug",
      resource: `${BASE_URL}/store/demo/products/mug`,
      payTo: PAY_TO,
      product: { storeId: "demo", sku: "mug", priceUsd: "12.5", stock: 7 },
    });
    // what the catalog accepts is what the importer produces
    expect(parseCatalog(store.apis)).toHaveLength(2);
  });

  it("handles CRLF, a trailing newline, quoted quotes and a quoted comma", () => {
    const store = parseStoreCsv(`${HEADER}\r\nmug,"The ""big"" mug","A mug, a taza",3,1\r\n`, opts);
    expect(store.products[0]).toMatchObject({ name: 'The "big" mug', description: "A mug, a taza" });
  });

  it("refuses a wrong header, an empty file and a header-only file", () => {
    expect(() => parseStoreCsv("", opts)).toThrow(/empty/i);
    expect(() => parseStoreCsv("id,name,price_usd,stock\nmug,Mug,1,1", opts)).toThrow(/header/i);
    expect(() => parseStoreCsv(HEADER, opts)).toThrow(/no products/i);
  });

  it.each([
    ["a bad id", "Bad Id,Mug,d,1,1", /line 2.*id/i],
    ["a missing column", "mug,Mug,d,1", /line 2.*5 columns/i],
    ["an extra column", "mug,Mug,d,1,1,9", /line 2.*5 columns/i],
    ["an empty name", "mug,,d,1,1", /line 2.*name/i],
    ["more than 6 decimals", "mug,Mug,d,1.1234567,1", /line 2.*price/i],
    ["a negative price", "mug,Mug,d,-1,1", /line 2.*price/i],
    ["a zero price", "mug,Mug,d,0,1", /line 2.*price/i],
    ["a price with a currency sign", "mug,Mug,d,$1,1", /line 2.*price/i],
    ["a fractional stock", "mug,Mug,d,1,1.5", /line 2.*stock/i],
    ["a negative stock", "mug,Mug,d,1,-1", /line 2.*stock/i],
    ["a stock in words", "mug,Mug,d,1,many", /line 2.*stock/i],
    ["an unterminated quote", 'mug,Mug,"oops,1,1', /quote/i],
    ["a quote in the middle of a field", 'mug,Mu"g,d,1,1', /line 2.*quote/i],
    ["a control character", "mug,Mug,d‮e,1,1", /line 2.*control/i],
  ])("refuses %s, naming the line", (_what, row, message) => {
    expect(() => parseStoreCsv(csv(row), opts)).toThrow(message);
  });

  it("refuses duplicate ids", () => {
    expect(() => parseStoreCsv(csv("mug,Mug,d,1,1", "mug,Mug 2,d,1,1"), opts)).toThrow(/line 3.*unique|duplicate/i);
  });

  it("refuses a bad store id or payTo", () => {
    expect(() => parseStoreCsv(csv("mug,Mug,d,1,1"), { ...opts, storeId: "Bad Store" })).toThrow(/store id/i);
    expect(() => parseStoreCsv(csv("mug,Mug,d,1,1"), { ...opts, payTo: "0x12" as `0x${string}` })).toThrow(/payTo/);
  });
});

describe("a store catalog in the MCP server", () => {
  const store = parseStoreCsv(
    csv("mug,Ceramic mug,A ceramic mug (taza de ceramica) for coffee,12.5,3", "lamp,Desk lamp,A small lamp,30,2"),
    opts,
  );

  it("is found by search, in English and in Spanish", () => {
    expect(searchApis(store.apis, "mug").map((a) => a.id)).toEqual(["demo-mug"]);
    expect(searchApis(store.apis, "taza").map((a) => a.id)).toEqual(["demo-mug"]);
    expect(searchApis(store.apis, "lamp").map((a) => a.id)).toEqual(["demo-lamp"]);
  });

  it("search shows the live stock when the server knows it", async () => {
    const live = new Map([["mug", 1]]);
    const a = app({ payTo: PAY_TO }, (_store, sku) => live.get(sku) ?? 0);
    const c = await connect(a);
    expect((await call(c, "search", { query: "mug" })).data.apis[0].product.stock).toBe(1);
    live.set("mug", 0);
    expect((await call(c, "search", { query: "mug" })).data.apis[0].product.stock).toBe(0);
  });

  function app(want: { payTo: string }, stockOf?: McpContext["stockOf"]) {
    const ctx: McpContext = {
      catalog: store.apis,
      quotes: new QuoteStore(),
      relayer: { register: async (o) => orderHash(o), status: async () => ({ registered: true, entry: null }) },
      settings: async () => LAUNCH_SETTINGS,
      requirementFor: async () => ({ scheme: "exact", network: BASE_SEPOLIA, asset: BASE_SEPOLIA_USDC, payTo: want.payTo, amountAtomic: 12_500_000n }),
      lock: async () => ({ txHash: "ab".repeat(32) }),
      buyerAddress: "addr_test1buyer",
      now: () => Date.now(),
      config: { lovelacePerUsd: 3_000_000n, minPriceLovelace: 2_000_000n, quoteTtlMs: 120_000, orderTtlMs: 600_000, waitMs: 50, pollMs: 5 },
      ...(stockOf ? { stockOf } : {}),
    };
    return createMcpApp(ctx, "test-token-0123456789");
  }
  async function connect(a: ReturnType<typeof app>) {
    const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
        fetch: (input, init) => Promise.resolve(a.fetch(new Request(input, init))),
        requestInit: { headers: { Authorization: "Bearer test-token-0123456789" } },
      }),
    );
    return client;
  }
  const call = async (c: Client, name: string, args: Record<string, unknown>) => {
    const r = await c.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as Record<string, any> };
  };

  it("search over MCP lists the product with its price and stock", async () => {
    const c = await connect(app({ payTo: PAY_TO }));
    const r = await call(c, "search", { query: "taza" });
    expect(r.data.apis).toHaveLength(1);
    expect(r.data.apis[0]).toMatchObject({ id: "demo-mug", product: { store: "demo", priceUsd: "12.5", stock: 3 }, payment: ["order"] });
  });

  it("a quote for a product goes through the normal flow, at the product's price", async () => {
    const c = await connect(app({ payTo: PAY_TO }));
    const q = await call(c, "quote", { apiId: "demo-mug" });
    expect(q.isError).toBe(false);
    expect(q.data.amountUsd).toBe("12.5");
  });

  it("a quote is refused when the seller asks to be paid somewhere else than the store registered", async () => {
    const c = await connect(app({ payTo: "0x1111111111111111111111111111111111111111" }));
    const q = await call(c, "quote", { apiId: "demo-mug" });
    expect(q.isError).toBe(true);
    expect(q.text).toMatch(/other than the one its provider registered/);
  });
});

describe("the demo store", () => {
  it("loads, and both \"mug\" and \"taza\" find the mug", () => {
    const text = readFileSync(new URL("../../stores/demo-store.csv", import.meta.url), "utf8");
    const store = parseStoreCsv(text, opts);
    expect(store.products.length).toBeGreaterThanOrEqual(3);
    expect(searchApis(store.apis, "mug").map((a) => a.id)).toEqual(["demo-mug"]);
    expect(searchApis(store.apis, "taza").map((a) => a.id)).toEqual(["demo-mug"]);
  });
});
