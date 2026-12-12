import { describe, expect, it } from "vitest";
import { storesAdapterContract } from "./adapterContract";
import { createLiveStores } from "./live";

const NOW = Date.UTC(2026, 11, 10, 15, 0);
const PAY_TO = "0x" + "ab".repeat(20);
const h = (n: number) => n.toString(16).padStart(2, "0").repeat(32);

const catalog = () => [
  {
    storeId: "demo",
    name: "Demo store",
    payTo: PAY_TO,
    products: [
      { sku: "mug", name: "Mug", description: "A mug", priceUsd: "0.90", stock: 3, sold: 2 },
      { sku: "tote", name: "Tote", description: "A bag", priceUsd: "1", stock: 0, sold: 1 },
    ],
  },
  { storeId: "woo", name: "woo", payTo: PAY_TO, products: [{ sku: "pen", name: "Pen", description: "", priceUsd: "0.25", stock: 4, sold: 0 }] },
];

const receipt = (store: string, sku: string, name: string, priceUsd: string) => JSON.stringify({ store, sku, name, priceUsd, paidAt: "x" });
const entry = (n: number, state: string, response: string | undefined, updatedAt = NOW - n * 60_000) => ({ orderHash: h(n), state, amount: "1", utxo: "t#0", response, updatedAt });

const ledger = () => [
  entry(1, "released", receipt("demo", "mug", "Mug", "0.90")),
  entry(2, "released", receipt("demo", "mug", "Mug", "0.90")),
  entry(3, "paid", receipt("demo", "tote", "Tote", "1")),
  entry(4, "cancelled", receipt("demo", "mug", "Mug", "0.90")),
  entry(5, "released", JSON.stringify({ forecast: "sunny" })),
  entry(6, "released", "not json at all"),
  entry(7, "released", undefined),
  entry(8, "released", receipt("ghost", "x", "X", "1")),
];

function fake(parts: { stores?: () => unknown; status?: () => unknown; fail?: string } = {}) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(String(url));
    if (parts.fail && String(url).includes(parts.fail)) return new Response("nope", { status: 503 });
    if (String(url) === "http://seller/stores") return new Response(JSON.stringify((parts.stores ?? catalog)()));
    if (String(url) === "http://relayer/status") return new Response(JSON.stringify((parts.status ?? (() => ({ registered: 8, ledger: ledger() })))()));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, adapter: createLiveStores({ storesUrl: "http://seller", relayerUrl: "http://relayer", fetch: f, now: () => NOW }) };
}

storesAdapterContract("live (in-memory seller and relayer)", async () => fake().adapter);

describe("live stores", () => {
  it("reads the seller's /stores and the relayer's /status, and says it is live", async () => {
    const { adapter, calls } = fake();
    const r = await adapter.getStores();
    expect(r.source).toBe("live");
    expect(r.asOf).toBe(NOW);
    expect(calls.sort()).toEqual(["http://relayer/status", "http://seller/stores"]);
  });

  it("counts paid and released orders of a store, not cancelled ones, other APIs' answers or unreadable responses", async () => {
    const r = await fake().adapter.getStores();
    const demo = r.stores.find((s) => s.storeId === "demo")!;
    expect(demo.orders).toBe(3);
    expect(demo.revenueMicroUsd).toBe(2_800_000n);
    expect(demo.itemsLeft).toBe(3);
    expect(r.stores.find((s) => s.storeId === "woo")!.orders).toBe(0);
    expect(r.purchases.map((p) => p.orderHash)).toEqual([h(1), h(2), h(3)]);
  });

  it("keeps only the newest RECENT_LIMIT purchases but counts them all", async () => {
    const many = Array.from({ length: 30 }, (_, i) => entry(i + 1, "released", receipt("demo", "mug", "Mug", "0.90")));
    const r = await fake({ status: () => ({ ledger: many }) }).adapter.getStores();
    expect(r.purchases).toHaveLength(20);
    expect(r.stores[0]!.orders).toBe(30);
    expect(r.stores[0]!.revenueMicroUsd).toBe(27_000_000n);
  });

  it("shows a store's text as text: markup stays as characters, control characters go", async () => {
    const evil = "<img src=x onerror=alert(1)>\u0007bell";
    const r = await fake({
      stores: () => [{ ...catalog()[0]!, name: evil, products: [{ sku: "a", name: evil, description: evil, priceUsd: "1", stock: 1, sold: 0 }] }],
      status: () => ({ ledger: [entry(1, "released", receipt("demo", "a", evil, "1"))] }),
    }).adapter.getStores();
    expect(r.stores[0]!.name).toBe("<img src=x onerror=alert(1)> bell");
    expect(r.stores[0]!.products[0]!.name).not.toMatch(/\u0007/);
    expect(r.purchases[0]!.name).toBe("<img src=x onerror=alert(1)> bell");
  });

  it.each([
    ["a catalog that is not a list", { stores: () => ({}) }],
    ["a negative stock", { stores: () => [{ ...catalog()[0]!, products: [{ ...catalog()[0]!.products[0]!, stock: -1 }] }] }],
    ["a fractional sold", { stores: () => [{ ...catalog()[0]!, products: [{ ...catalog()[0]!.products[0]!, sold: 1.5 }] }] }],
    ["a stock sent as text", { stores: () => [{ ...catalog()[0]!, products: [{ ...catalog()[0]!.products[0]!, stock: "3" }] }] }],
    ["a price that is not dollars", { stores: () => [{ ...catalog()[0]!, products: [{ ...catalog()[0]!.products[0]!, priceUsd: "1e3" }] }] }],
    ["a payTo that is not an address", { stores: () => [{ ...catalog()[0]!, payTo: "somewhere" }] }],
    ["a store listed twice", { stores: () => [catalog()[0], catalog()[0]] }],
    ["a ledger that is not a list", { status: () => ({ ledger: "x" }) }],
    ["a status that is not an object", { status: () => 7 }],
  ])("refuses %s", async (_name, parts) => {
    await expect(fake(parts).adapter.getStores()).rejects.toThrow();
  });

  it("throws when the seller or the relayer doesn't answer", async () => {
    await expect(fake({ fail: "/stores" }).adapter.getStores()).rejects.toThrow(/503/);
    await expect(fake({ fail: "/status" }).adapter.getStores()).rejects.toThrow(/503/);
  });
});
