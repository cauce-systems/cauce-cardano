// The behaviour every StoresAdapter must have, as a reusable vitest suite. The
// mock runs it in mock.test.ts and the live adapter in live.test.ts (against an
// in-memory seller and relayer). Against a running stack, live.devnet.test.ts.
import { describe, expect, it } from "vitest";
import { RECENT_LIMIT, type StoresAdapter } from "./types";
import { isPrice, toMicro } from "./usd";

export function storesAdapterContract(name: string, setup: () => Promise<StoresAdapter>) {
  describe(`StoresAdapter contract: ${name}`, () => {
    it("lists stores with unique ids and a read time", async () => {
      const r = await (await setup()).getStores();
      expect(r.stores.length).toBeGreaterThan(0);
      expect(new Set(r.stores.map((s) => s.storeId)).size).toBe(r.stores.length);
      expect(r.asOf).toBeGreaterThan(0);
      expect(Number.isSafeInteger(r.skipped) && r.skipped >= 0).toBe(true);
      expect(["sample", "live"]).toContain(r.source);
    });

    it("every product has a unique sku, an exact dollar price and whole-number stock and sold", async () => {
      const { stores } = await (await setup()).getStores();
      for (const s of stores) {
        expect(new Set(s.products.map((p) => p.sku)).size).toBe(s.products.length);
        for (const p of s.products) {
          expect(isPrice(p.priceUsd)).toBe(true);
          expect(Number.isSafeInteger(p.stock) && p.stock >= 0).toBe(true);
          expect(Number.isSafeInteger(p.sold) && p.sold >= 0).toBe(true);
          expect(p.name.length).toBeGreaterThan(0);
        }
      }
    });

    it("items left is the sum of the stock", async () => {
      const { stores } = await (await setup()).getStores();
      for (const s of stores) expect(s.itemsLeft).toBe(s.products.reduce((n, p) => n + p.stock, 0));
    });

    it("purchases are newest first, at most RECENT_LIMIT, each of a listed store with a valid hash and price", async () => {
      const { stores, purchases } = await (await setup()).getStores();
      expect(purchases.length).toBeLessThanOrEqual(RECENT_LIMIT);
      expect(purchases.every((p, i) => i === 0 || purchases[i - 1]!.at >= p.at)).toBe(true);
      expect(new Set(purchases.map((p) => p.orderHash)).size).toBe(purchases.length);
      for (const p of purchases) {
        expect(stores.some((s) => s.storeId === p.storeId)).toBe(true);
        expect(p.orderHash).toMatch(/^[0-9a-f]{64}$/);
        expect(isPrice(p.priceUsd)).toBe(true);
      }
    });

    it("orders and revenue count every paid order; the purchases list is the newest of them", async () => {
      const { stores, purchases } = await (await setup()).getStores();
      for (const s of stores) {
        const own = purchases.filter((p) => p.storeId === s.storeId);
        expect(s.orders).toBeGreaterThanOrEqual(own.length);
        if (s.orders === own.length) expect(s.revenueMicroUsd).toBe(own.reduce((n, p) => n + toMicro(p.priceUsd), 0n));
        else expect(s.revenueMicroUsd).toBeGreaterThan(0n);
      }
      expect(stores.reduce((n, s) => n + s.orders, 0)).toBeGreaterThanOrEqual(purchases.length);
    });
  });
}
