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
    if (String(url) === "http://relayer/public/store-orders") return new Response(JSON.stringify((parts.status ?? ledger)()));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, adapter: createLiveStores({ storesUrl: "http://seller", relayerUrl: "http://relayer", fetch: f, now: () => NOW }) };
}

storesAdapterContract("live (in-memory seller and relayer)", async () => fake().adapter);

describe("live stores", () => {
  it("reads the seller's /stores and the relayer's /public/store-orders, and says it is live", async () => {
    const { adapter, calls } = fake();
    const r = await adapter.getStores();
    expect(r.source).toBe("live");
    expect(r.asOf).toBe(NOW);
    expect(calls.sort()).toEqual(["http://relayer/public/store-orders", "http://seller/stores"]);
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
    const r = await fake({ status: () => many }).adapter.getStores();
    expect(r.purchases).toHaveLength(20);
    expect(r.stores[0]!.orders).toBe(30);
    expect(r.stores[0]!.revenueMicroUsd).toBe(27_000_000n);
  });

  it("shows a store's text as text: markup stays as characters, control characters go", async () => {
    const evil = "<img src=x onerror=alert(1)>\u0007bell";
    const r = await fake({
      stores: () => [{ ...catalog()[0]!, name: evil, products: [{ sku: "a", name: evil, description: evil, priceUsd: "1", stock: 1, sold: 0 }] }],
      status: () => [entry(1, "released", receipt("demo", "a", evil, "1"))],
    }).adapter.getStores();
    expect(r.stores[0]!.name).toBe("<img src=x onerror=alert(1)> bell");
    expect(r.stores[0]!.products[0]!.name).not.toMatch(/\u0007/);
    expect(r.purchases[0]!.name).toBe("<img src=x onerror=alert(1)> bell");
  });

  it.each([
    ["a catalog that is not a list", { stores: () => ({}) }],
    ["a payTo that is not an address", { stores: () => [{ ...catalog()[0]!, payTo: "somewhere" }] }],
    ["a store listed twice", { stores: () => [catalog()[0], catalog()[0]] }],
    ["store orders that are not a list", { status: () => ({ ledger: [] }) }],
  ])("refuses %s", async (_name, parts) => {
    await expect(fake(parts).adapter.getStores()).rejects.toThrow();
  });

  it("leaves out a bad product and counts it, but keeps the good ones", async () => {
    const good = catalog()[0]!.products[0]!;
    const r = await fake({
      stores: () => [
        { ...catalog()[0]!, products: [good, { ...good, sku: "a", stock: -1 }, { ...good, sku: "b", sold: 1.5 }, { ...good, sku: "c", stock: "3" }, { ...good, sku: "d", priceUsd: "1e3" }, "junk"] },
      ],
    }).adapter.getStores();
    expect(r.stores[0]!.products.map((p) => p.sku)).toEqual(["mug"]);
    expect(r.skipped).toBe(5);
    expect((await fake().adapter.getStores()).skipped).toBe(0);
  });

  it("counts a purchase whose release never landed (lost): Base was paid", async () => {
    const r = await fake({ status: () => [entry(1, "lost", receipt("demo", "mug", "Mug", "0.90"))] }).adapter.getStores();
    expect(r.stores[0]!.orders).toBe(1);
  });

  it("throws when the seller or the relayer doesn't answer", async () => {
    await expect(fake({ fail: "/stores" }).adapter.getStores()).rejects.toThrow(/503/);
    await expect(fake({ fail: "/public/store-orders" }).adapter.getStores()).rejects.toThrow(/503/);
  });
});
