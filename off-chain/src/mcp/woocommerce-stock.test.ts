import { describe, expect, it } from "vitest";

import { StockBook } from "../base/stock.js";
import type { StoreProduct } from "./store.js";
import { wooStockSync } from "./woocommerce-stock.js";

const mug = (stock: number): StoreProduct => ({ sku: "mug", name: "Mug", description: "A mug", priceUsd: "1", stock });
const pen = (stock: number): StoreProduct => ({ sku: "pen", name: "Pen", description: "A pen", priceUsd: "1", stock });

function setup(start: StoreProduct[], o: { minIntervalMs?: number } = {}) {
  const book = new StockBook();
  for (const p of start) book.init("woo", p.sku, p.stock);
  let shop: StoreProduct[] = start;
  let reads = 0;
  let fail: Error | undefined;
  let clock = 0;
  const logs: string[] = [];
  const sync = wooStockSync({
    book,
    shops: [{ storeId: "woo", imported: start, read: async () => (reads++, fail ? Promise.reject(fail) : shop) }],
    now: () => clock,
    log: (l) => logs.push(l),
    ...o,
  });
  return { book, sync, logs, reads: () => reads, setShop: (p: StoreProduct[]) => (shop = p), failWith: (e?: Error) => (fail = e), tick: (ms: number) => (clock += ms) };
}

describe("WooCommerce stock re-read at quote time", () => {
  it("takes the shop's new count: a product sold out in the shop stops being sold", async () => {
    const t = setup([mug(3)]);
    t.setShop([mug(0)]);
    await t.sync.refresh("woo");
    expect(t.book.left("woo", "mug")).toBe(0);
    expect(t.book.available("woo", "mug")).toBe(false);
  });

  it("picks up a restock too", async () => {
    const t = setup([mug(0)]);
    t.setShop([mug(5)]);
    await t.sync.refresh("woo");
    expect(t.book.left("woo", "mug")).toBe(5);
  });

  it("does not give back units Cauce sold, which the shop does not know about", async () => {
    const t = setup([mug(3)]);
    t.book.take("woo", "mug"); // sold through Cauce: 2 left here, the shop still says 3
    await t.sync.refresh("woo");
    expect(t.book.left("woo", "mug")).toBe(2);
    t.book.take("woo", "mug");
    t.tick(60_000);
    t.setShop([mug(4)]); // the shop restocked by 1 (and still has not heard of our 2 sales)
    await t.sync.refresh("woo");
    expect(t.book.left("woo", "mug")).toBe(2);
  });

  it("counts a unit Cauce sold before a restart (the saved stock is below what the shop says)", async () => {
    const book = new StockBook();
    book.init("woo", "mug", 3);
    book.take("woo", "mug"); // saved file: 2
    const sync = wooStockSync({ book, shops: [{ storeId: "woo", imported: [mug(3)], read: async () => [mug(3)] }], now: () => 0 });
    await sync.refresh("woo");
    expect(book.left("woo", "mug")).toBe(2);
  });

  it("treats a product that left the shop as sold out, and ignores products that are not in the catalog", async () => {
    const t = setup([mug(3), pen(2)]);
    t.setShop([pen(2), { ...mug(1), sku: "new-thing" }]);
    await t.sync.refresh("woo");
    expect(t.book.left("woo", "mug")).toBe(0);
    expect(t.book.left("woo", "pen")).toBe(2);
    expect(t.book.left("woo", "new-thing")).toBe(0);
  });

  it("reads the shop once for a burst of quotes, then again after the interval", async () => {
    const t = setup([mug(3)], { minIntervalMs: 5_000 });
    await Promise.all([t.sync.refresh("woo"), t.sync.refresh("woo"), t.sync.refresh("woo")]);
    expect(t.reads()).toBe(1);
    t.tick(1_000);
    await t.sync.refresh("woo");
    expect(t.reads()).toBe(1);
    t.tick(5_000);
    t.setShop([mug(1)]);
    await t.sync.refresh("woo");
    expect(t.reads()).toBe(2);
    expect(t.book.left("woo", "mug")).toBe(1);
  });

  it("keeps the last known stock, and says so, when the shop can not be read", async () => {
    const t = setup([mug(3)]);
    t.failWith(new Error("Could not read products from the shop (ECONNREFUSED)"));
    await expect(t.sync.refresh("woo")).resolves.toBeUndefined();
    expect(t.book.left("woo", "mug")).toBe(3);
    expect(t.logs.join("\n")).toMatch(/ECONNREFUSED/);
  });

  it("does nothing for a store that is not a shop", async () => {
    const t = setup([mug(3)]);
    await t.sync.refresh("demo");
    expect(t.reads()).toBe(0);
  });
});
