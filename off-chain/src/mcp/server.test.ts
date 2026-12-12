import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it } from "vitest";

import { BASE_SEPOLIA, BASE_SEPOLIA_USDC } from "../base/config.js";
import type { OrderDatum } from "../mandate-wallet.js";
import { type OffchainOrder, orderHash } from "../relayer/order.js";
import { LAUNCH_SETTINGS } from "../settings.js";
import { parseCatalog } from "./catalog.js";
import type { McpContext, OrderStatus, Requirement } from "./context.js";
import { QuoteStore } from "./quotes.js";
import { createMcpApp } from "./server.js";

const TOKEN = "test-token-0123456789";
const PAY_TO = "0x000000000000000000000000000000000000dEaD";
const catalog = parseCatalog([
  { id: "weather", name: "Weather", description: "Forecast for a city", resource: "http://seller.test/quote", payTo: PAY_TO },
]);

type Spy = { events: string[]; locked: { datum: OrderDatum; lovelace: bigint }[]; registered: OffchainOrder[] };

function build(over: Partial<McpContext> = {}, want: Partial<Requirement> = {}, statuses: OrderStatus[] = []) {
  const spy: Spy = { events: [], locked: [], registered: [] };
  let polled = 0;
  const ctx: McpContext = {
    catalog,
    quotes: new QuoteStore(),
    relayer: {
      register: async (o) => {
        spy.events.push("register");
        spy.registered.push(o);
        return orderHash(o);
      },
      status: async () => statuses[Math.min(polled++, statuses.length - 1)] ?? { registered: true, entry: null },
    },
    settings: async () => LAUNCH_SETTINGS,
    requirementFor: async () => ({
      scheme: "exact",
      network: BASE_SEPOLIA,
      asset: BASE_SEPOLIA_USDC,
      payTo: PAY_TO,
      amountAtomic: 1_000_000n, // $1
      ...want,
    }),
    lock: async (datum, lovelace) => {
      spy.events.push("lock");
      spy.locked.push({ datum, lovelace });
      return { txHash: "ab".repeat(32) };
    },
    buyerAddress: "addr_test1buyer",
    now: () => Date.now(),
    config: { lovelacePerUsd: 3_000_000n, minPriceLovelace: 2_000_000n, quoteTtlMs: 120_000, orderTtlMs: 600_000, waitMs: 50, pollMs: 5 },
    ...over,
  };
  const app = createMcpApp(ctx, TOKEN);
  return { ctx, spy, app };
}

async function connect(app: ReturnType<typeof createMcpApp>, token = TOKEN) {
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
  const fetchInApp = (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    return Promise.resolve(app.fetch(req));
  };
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
      fetch: fetchInApp,
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0]!.text;
  return { isError: Boolean(r.isError), text, data: r.isError ? undefined : (r.structuredContent as Record<string, any>) };
};

const released: OrderStatus = {
  registered: true,
  entry: { state: "released", baseTxHash: "b".repeat(64), response: '{"item":"coffee","price":"$1"}' },
};

describe("the MCP server", () => {
  let t: ReturnType<typeof build>;
  beforeEach(() => {
    t = build({}, {}, [released]);
  });

  it("refuses a request without the right bearer token", async () => {
    const res = await t.app.fetch(new Request("http://mcp.test/mcp", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(401);
    const wrong = await t.app.fetch(new Request("http://mcp.test/mcp", { method: "POST", body: "{}", headers: { authorization: "Bearer nope" } }));
    expect(wrong.status).toBe(401);
  });

  it("will not start with a short token", () => {
    expect(() => createMcpApp(t.ctx, "short")).toThrow(/at least 16/);
  });

  it("lists search, quote, buy and order_status, and none lets the agent set a price", async () => {
    const c = await connect(t.app);
    const tools = (await c.listTools()).tools;
    expect(tools.map((x) => x.name).sort()).toEqual(["buy", "order_status", "quote", "search"]);
    for (const tool of tools) {
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/price|amount|lovelace|payTo|resource/i);
    }
    const buy = tools.find((x) => x.name === "buy")!;
    expect(buy.annotations?.destructiveHint).toBe(true);
    expect(buy.annotations?.readOnlyHint).toBe(false);
    expect(tools.find((x) => x.name === "search")!.annotations?.readOnlyHint).toBe(true);
  });

  it("search returns names and descriptions, not addresses or URLs", async () => {
    const c = await connect(t.app);
    const r = await call(c, "search", { query: "forecast" });
    expect(r.data!.apis).toEqual([{ id: "weather", name: "Weather", description: "Forecast for a city", payment: ["order"] }]);
    expect(r.text).not.toContain(PAY_TO);
  });

  it("quote prices in ADA at the fixed rate with the 2% on top, and states its price source", async () => {
    const c = await connect(t.app);
    const r = await call(c, "quote", { apiId: "weather", params: { item: "coffee" } });
    expect(r.isError).toBe(false);
    expect(r.data!.price.lovelace).toBe("3000000"); // $1 at 3 ADA per USD
    expect(r.data!.total.lovelace).toBe("3060000"); // + 1% pool + 1% Cauce
    expect(r.data!.priceSource).toMatch(/fixed operator rate/);
    expect(r.data!.quoteId).toMatch(/^[0-9a-f]{24}$/);
  });

  it("quote refuses an unknown API, a seller that changed its address, an unsupported payment and a too-cheap call", async () => {
    const c = await connect(t.app);
    expect((await call(c, "quote", { apiId: "nope" })).isError).toBe(true);

    const moved = await connect(build({}, { payTo: "0x1111111111111111111111111111111111111111" }).app);
    expect((await call(moved, "quote", { apiId: "weather" })).text).toMatch(/address other than the one its provider registered/);

    const other = await connect(build({}, { network: "eip155:8453" }).app);
    expect((await call(other, "quote", { apiId: "weather" })).text).toMatch(/don't support/);

    const cheap = await connect(build({}, { amountAtomic: 1000n }).app);
    expect((await call(cheap, "quote", { apiId: "weather" })).text).toMatch(/prepaid tab/);
  });

  it("re-reads a shop's stock before it quotes one of its products, and not for a plain API", async () => {
    const shop = parseCatalog([
      { id: "woo-mug", name: "Mug", description: "A mug", resource: "http://seller.test/store/woo/products/mug", payTo: PAY_TO, product: { storeId: "woo", sku: "mug", priceUsd: "1", stock: 1 } },
      ...catalog,
    ]);
    const refreshed: string[] = [];
    const order: string[] = [];
    const t2 = build({
      catalog: shop,
      refreshStock: async (storeId, sku) => void refreshed.push(`${storeId}/${sku}`),
      requirementFor: async () => (order.push("price"), { scheme: "exact", network: BASE_SEPOLIA, asset: BASE_SEPOLIA_USDC, payTo: PAY_TO, amountAtomic: 1_000_000n }),
    });
    const origRefresh = t2.ctx.refreshStock!;
    t2.ctx.refreshStock = async (a, b) => (order.push("refresh"), origRefresh(a, b));
    const c = await connect(t2.app);
    expect((await call(c, "quote", { apiId: "woo-mug" })).isError).toBe(false);
    expect(refreshed).toEqual(["woo/mug"]);
    expect(order).toEqual(["refresh", "price"]); // the stock is current before the seller is asked
    await call(c, "quote", { apiId: "weather" });
    expect(refreshed).toEqual(["woo/mug"]);
  });

  it("quote refuses parameters with control characters or odd names", async () => {
    const c = await connect(t.app);
    expect((await call(c, "quote", { apiId: "weather", params: { item: "a\nb" } })).isError).toBe(true);
    expect((await call(c, "quote", { apiId: "weather", params: { "bad key!": "x" } })).isError).toBe(true);
  });

  it("buy registers the order BEFORE locking, locks the quoted total, and returns the API's response", async () => {
    const c = await connect(t.app);
    const q = await call(c, "quote", { apiId: "weather", params: { item: "coffee" } });
    const r = await call(c, "buy", { quoteId: q.data!.quoteId });
    expect(r.isError).toBe(false);
    expect(t.spy.events).toEqual(["register", "lock"]);
    expect(r.data).toMatchObject({ status: "completed", baseTxHash: "b".repeat(64), response: { item: "coffee" } });

    const { datum, lovelace } = t.spy.locked[0]!;
    expect(lovelace).toBe(3_060_000n);
    expect(datum.price).toBe(3_000_000n);
    expect(datum.buyer).toBe("addr_test1buyer");
    expect(datum.orderHash).toBe(orderHash(t.spy.registered[0]!)); // what is locked is what was registered
    expect(t.spy.registered[0]!.resource).toBe("http://seller.test/quote?item=coffee");
    expect(t.spy.registered[0]!.quoteId).toBe(q.data!.quoteId);
  });

  it("a quote buys once", async () => {
    const c = await connect(t.app);
    const q = await call(c, "quote", { apiId: "weather" });
    expect((await call(c, "buy", { quoteId: q.data!.quoteId })).isError).toBe(false);
    const again = await call(c, "buy", { quoteId: q.data!.quoteId });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/already used/);
    expect(t.spy.locked).toHaveLength(1);
  });

  it("buy refuses a made-up quote and an expired one", async () => {
    let now = 1_000_000;
    const timed = build({ now: () => now, quotes: new QuoteStore(() => now) }, {}, [released]);
    const c = await connect(timed.app);
    expect((await call(c, "buy", { quoteId: "deadbeef" })).text).toMatch(/no such quote/);
    const q = await call(c, "quote", { apiId: "weather" });
    now += 121_000;
    expect((await call(c, "buy", { quoteId: q.data!.quoteId })).text).toMatch(/expired/);
    expect(timed.spy.locked).toHaveLength(0);
  });

  it("if the relayer is down nothing is locked and the quote can be used again", async () => {
    let down = true;
    const flaky = build({}, {}, [released]);
    const register = flaky.ctx.relayer.register;
    flaky.ctx.relayer.register = async (o) => {
      if (down) throw new Error("connection refused");
      return register(o);
    };
    const c = await connect(flaky.app);
    const q = await call(c, "quote", { apiId: "weather" });
    const first = await call(c, "buy", { quoteId: q.data!.quoteId });
    expect(first.text).toMatch(/nothing was spent/);
    expect(flaky.spy.locked).toHaveLength(0);
    down = false;
    expect((await call(c, "buy", { quoteId: q.data!.quoteId })).isError).toBe(false);
  });

  it("if the lock fails the quote stays used: we can't tell whether it landed", async () => {
    const bad = build({ lock: async () => { throw new Error("tx rejected"); } }, {}, [released]);
    const c = await connect(bad.app);
    const q = await call(c, "quote", { apiId: "weather" });
    const first = await call(c, "buy", { quoteId: q.data!.quoteId });
    expect(first.text).toMatch(/lock failed/);
    expect(first.text).toMatch(/Order hash: [0-9a-f]{64}/);
    expect((await call(c, "buy", { quoteId: q.data!.quoteId })).text).toMatch(/already used/);
  });

  it("tells the buyer when the relayer cancelled and the money came back", async () => {
    const c = await connect(build({}, {}, [{ registered: true, entry: { state: "cancelled", note: "payment-failed" } }]).app);
    const q = await call(c, "quote", { apiId: "weather" });
    const r = await call(c, "buy", { quoteId: q.data!.quoteId });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/money was returned/);
  });

  it("answers 'pending' with the order hash when the relayer is slow, and order_status completes it later", async () => {
    const slow = build();
    let done = false;
    slow.ctx.relayer.status = async () => (done ? released : { registered: true, entry: null });
    const c = await connect(slow.app);
    const q = await call(c, "quote", { apiId: "weather" });
    const r = await call(c, "buy", { quoteId: q.data!.quoteId });
    expect(r.data!.status).toBe("pending");
    expect(r.data!.orderHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await call(c, "order_status", { orderHash: r.data!.orderHash })).data!.status).toBe("pending");
    done = true;
    expect((await call(c, "order_status", { orderHash: r.data!.orderHash })).data!.status).toBe("completed");
  });

  it("order_status says so for an order the relayer never heard of", async () => {
    const none = build({}, {}, [{ registered: false, entry: null }]);
    const c = await connect(none.app);
    expect((await call(c, "order_status", { orderHash: "a".repeat(64) })).text).toMatch(/knows no order/);
  });
});
