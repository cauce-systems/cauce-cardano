import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { beforeEach, describe, expect, it } from "vitest";

import { LAUNCH_SETTINGS } from "../settings.js";
import { agentVkeyOf, verifyVoucher } from "../voucher-sign.js";
import { parseCatalog } from "./catalog.js";
import type { GatewayClient, McpContext, TabsContext } from "./context.js";
import { QuoteStore } from "./quotes.js";
import { createMcpApp } from "./server.js";

const ADA = 1_000_000n;
const TOKEN = "test-token-0123456789";
const SEED = "05".repeat(32);
const SETTLEMENT = "aa".repeat(28);
const PAYEE = serializeAddressObj(pubKeyAddress("11".repeat(28)), 0);
const TAB_TX = "ab".repeat(32);
const catalog = parseCatalog([
  { id: "weather", name: "Weather", description: "Forecast", resource: "http://x.test/w", payTo: "0x000000000000000000000000000000000000dEaD", gatewayRoute: "weather" },
  { id: "orders-only", name: "Orders only", description: "No tab", resource: "http://x.test/o", payTo: "0x000000000000000000000000000000000000dEaD" },
]);

type Seen = { amount: bigint; signature: string; tab: string; route: string; path: string; query: Record<string, string> };

function build(over: { gateway?: Partial<GatewayClient>; open?: TabsContext["open"]; now?: () => number } = {}) {
  const seen: Seen[] = [];
  const opened: { payee: string; balance: bigint; expiry: bigint }[] = [];
  const gateway: GatewayClient = {
    route: async (id) => (id === "weather" ? { id, priceLovelace: ADA, payee: PAYEE } : undefined),
    call: async (route, path, query, headers) => {
      const [amount, signature] = headers["x-cauce-voucher"]!.split(":");
      seen.push({ amount: BigInt(amount!), signature: signature!, tab: headers["x-cauce-tab"]!, route, path, query });
      return { status: 200, text: JSON.stringify({ forecast: "sunny" }) };
    },
    ...over.gateway,
  };
  const tabs: TabsContext = {
    gateway,
    open: over.open ?? (async (p) => (opened.push(p), { tabId: { txHash: TAB_TX, outputIndex: 0 } })),
    settlementHash: SETTLEMENT,
    agentSeed: SEED,
    limits: { minBalance: 2n * ADA, maxBalance: 50n * ADA, minHours: 3, maxHours: 48, defaultHours: 6 },
  };
  const ctx: McpContext = {
    catalog,
    quotes: new QuoteStore(),
    relayer: { register: async () => "x", status: async () => ({ registered: false, entry: null }) },
    settings: async () => LAUNCH_SETTINGS,
    requirementFor: async () => {
      throw new Error("not used");
    },
    lock: async () => ({ txHash: "x" }),
    buyerAddress: "addr_test1buyer",
    now: over.now ?? (() => 1_800_000_000_000),
    tabs,
    config: { lovelacePerUsd: 3_000_000n, minPriceLovelace: 2n * ADA, quoteTtlMs: 120_000, orderTtlMs: 600_000, waitMs: 50, pollMs: 5 },
  };
  return { app: createMcpApp(ctx, TOKEN), ctx, seen, opened };
}

async function connect(app: ReturnType<typeof createMcpApp>) {
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
      fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    }),
  );
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text, data: r.isError ? undefined : (r.structuredContent as Record<string, any>) };
};

describe("prepaid tabs over MCP", () => {
  let t: ReturnType<typeof build>;
  let c: Client;
  beforeEach(async () => {
    t = build();
    c = await connect(t.app);
  });

  it("adds open_tab and call_api only when tabs are configured, and no tool lets the agent set a price", async () => {
    const tools = (await c.listTools()).tools;
    expect(tools.map((x) => x.name).sort()).toEqual(["buy", "call_api", "open_tab", "order_status", "quote", "search"]);
    for (const tool of tools) expect(JSON.stringify(tool.inputSchema)).not.toMatch(/price|lovelace|payTo|resource|voucher/i);
    expect(tools.find((x) => x.name === "open_tab")!.annotations?.destructiveHint).toBe(true);

    const plain = build();
    plain.ctx.tabs = undefined;
    const names = (await (await connect(createMcpApp(plain.ctx, TOKEN))).listTools()).tools.map((x) => x.name).sort();
    expect(names).toEqual(["buy", "order_status", "quote", "search"]);
  });

  it("search says which APIs can be bought through a tab", async () => {
    const r = await call(c, "search", { query: "" });
    const by = Object.fromEntries((r.data!.apis as { id: string; payment: string[] }[]).map((a) => [a.id, a.payment]));
    expect(by).toEqual({ weather: ["order", "tab"], "orders-only": ["order"] });
  });

  it("opens a tab to the route's payee, with the price set by the gateway and an expiry in hours", async () => {
    const r = await call(c, "open_tab", { apiId: "weather", balanceAda: 20, hours: 6 });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ status: "opened", tabId: `${TAB_TX}#0`, balance: "20.000000 ADA", pricePerCall: "1.000000 ADA", callsCovered: 20 });
    expect(t.opened).toEqual([{ payee: PAYEE, balance: 20n * ADA, expiry: BigInt(1_800_000_000_000 + 6 * 3_600_000) }]);
  });

  it("refuses an API sold per purchase only, an unknown API, a balance outside the limits, and too short or too long a tab", async () => {
    expect((await call(c, "open_tab", { apiId: "orders-only", balanceAda: 10 })).text).toMatch(/per purchase only/);
    expect((await call(c, "open_tab", { apiId: "nope", balanceAda: 10 })).isError).toBe(true);
    expect((await call(c, "open_tab", { apiId: "weather", balanceAda: 1.5 })).text).toMatch(/between/);
    expect((await call(c, "open_tab", { apiId: "weather", balanceAda: 60 })).isError).toBe(true);
    expect((await call(c, "open_tab", { apiId: "weather", balanceAda: 10, hours: 1 })).text).toMatch(/between 3 and 48 hours/);
    expect(t.opened).toEqual([]);
  });

  it("reports a failed open and does not remember a tab", async () => {
    const bad = build({ open: async () => { throw new Error("over the per-purchase cap"); } });
    const cc = await connect(bad.app);
    expect((await call(cc, "open_tab", { apiId: "weather", balanceAda: 10 })).text).toMatch(/could not be opened: over the per-purchase cap/);
    expect((await call(cc, "call_api", { apiId: "weather" })).text).toMatch(/no open tab/);
  });

  it("opening twice returns the same tab instead of spending again", async () => {
    await call(c, "open_tab", { apiId: "weather", balanceAda: 10 });
    const again = await call(c, "open_tab", { apiId: "weather", balanceAda: 10 });
    expect(again.data!.status).toBe("already-open");
    expect(t.opened).toHaveLength(1);
  });

  it("each call sends the next cumulative voucher, signed by the agent's key for this tab, and returns the response", async () => {
    await call(c, "open_tab", { apiId: "weather", balanceAda: 5 });
    for (let n = 1n; n <= 3n; n++) {
      const r = await call(c, "call_api", { apiId: "weather", path: "forecast", params: { city: "Bue" } });
      expect(r.data).toMatchObject({ status: "completed", response: { forecast: "sunny" }, charged: "1.000000 ADA" });
      expect(r.data!.callsLeft).toBe(5 - Number(n));
    }
    expect(t.seen.map((s) => s.amount)).toEqual([1n * ADA, 2n * ADA, 3n * ADA]);
    expect(t.seen[0]).toMatchObject({ route: "weather", path: "forecast", query: { city: "Bue" }, tab: `${TAB_TX}#0` });
    for (const s of t.seen) {
      expect(verifyVoucher({ scriptHash: SETTLEMENT, payee: PAYEE, tabId: { txHash: TAB_TX, outputIndex: 0 }, amount: s.amount }, agentVkeyOf(SEED), s.signature)).toBe(true);
    }
  });

  it("stops when the tab is used up or has expired", async () => {
    await call(c, "open_tab", { apiId: "weather", balanceAda: 2 });
    await call(c, "call_api", { apiId: "weather" });
    await call(c, "call_api", { apiId: "weather" });
    expect((await call(c, "call_api", { apiId: "weather" })).text).toMatch(/used up/);
    expect(t.seen).toHaveLength(2);

    let now = 1_800_000_000_000;
    const timed = build({ now: () => now });
    const cc = await connect(timed.app);
    await call(cc, "open_tab", { apiId: "weather", balanceAda: 5, hours: 3 });
    now += 4 * 3_600_000;
    expect((await call(cc, "call_api", { apiId: "weather" })).text).toMatch(/expired/);
  });

  it("a failed call isn't charged: the next call re-sends the same cumulative amount", async () => {
    let fail = true;
    const flaky = build({
      gateway: {
        call: async (_r, _p, _q, headers) => {
          const amount = BigInt(headers["x-cauce-voucher"]!.split(":")[0]!);
          flaky.seen.push({ amount } as never);
          if (fail) return { status: 502, text: JSON.stringify({ error: "The API failed. You were not charged." }) };
          return { status: 200, text: "{}" };
        },
      },
    });
    const cc = await connect(flaky.app);
    await call(cc, "open_tab", { apiId: "weather", balanceAda: 5 });
    const bad = await call(cc, "call_api", { apiId: "weather" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/not charged/);
    fail = false;
    expect((await call(cc, "call_api", { apiId: "weather" })).isError).toBe(false);
    expect(flaky.seen.map((s) => s.amount)).toEqual([1n * ADA, 1n * ADA]);
  });

  it("catches up when the gateway is ahead of us, once, and never past the balance", async () => {
    let ahead = true;
    const g = build({
      gateway: {
        call: async (_r, _p, _q, headers) => {
          const amount = BigInt(headers["x-cauce-voucher"]!.split(":")[0]!);
          g.seen.push({ amount } as never);
          if (ahead && amount < 3n * ADA) return { status: 402, text: JSON.stringify({ error: "needs more", minVoucher: (3n * ADA).toString() }) };
          return { status: 200, text: "{}" };
        },
      },
    });
    const cc = await connect(g.app);
    await call(cc, "open_tab", { apiId: "weather", balanceAda: 5 });
    expect((await call(cc, "call_api", { apiId: "weather" })).isError).toBe(false);
    expect(g.seen.map((s) => s.amount)).toEqual([1n * ADA, 3n * ADA]);

    ahead = true;
    const over = build({ gateway: { call: async () => ({ status: 402, text: JSON.stringify({ minVoucher: (9n * ADA).toString() }) }) } });
    const c3 = await connect(over.app);
    await call(c3, "open_tab", { apiId: "weather", balanceAda: 5 });
    expect((await call(c3, "call_api", { apiId: "weather" })).isError).toBe(true);
  });

  it("refuses a path or parameters that could leave the API or carry control characters", async () => {
    await call(c, "open_tab", { apiId: "weather", balanceAda: 5 });
    for (const path of ["../admin", "a/../b", "a//b", "%2e%2e/x", "a b"]) {
      expect((await call(c, "call_api", { apiId: "weather", path })).isError).toBe(true);
    }
    expect((await call(c, "call_api", { apiId: "weather", params: { q: "a\nb" } })).isError).toBe(true);
    expect((await call(c, "call_api", { apiId: "weather", params: { "bad key": "x" } })).isError).toBe(true);
    expect(t.seen).toHaveLength(0);
  });
});
