// Live stock for a WooCommerce shop. The import reads the shop once, but the shop keeps selling
// elsewhere, so before each quote of one of its products the stack re-reads the shop's stock
// (at most once every few seconds per shop: a burst of quotes shares one read) and puts it in the
// stock book the seller checks. A product sold out in the shop is then refused at quote time, and
// a product that sells out between the quote and the buy is refused by the seller with a 409
// before any payment (base/seller.ts), which the relayer turns into a refund.
//
// Two rules, written down so they can be checked:
//  - Cauce never writes to the shop (its key is read-only), so the shop's count does not include
//    what Cauce sold. We subtract what Cauce sold since the catalog was imported, so a refresh
//    never gives a sold unit back. If the shop owner also lowers the count by hand for a Cauce sale,
//    that unit is counted twice: we under-sell, never over-sell.
//  - If the shop can not be read, the last known stock stays and a line is logged: a shop that is
//    down (or answering with nothing) must not empty the shelf, and the seller's own book still stops a
//    double sale of the units Cauce knows about.
//  - A unit the shop sells elsewhere while a Cauce payment is in flight can still make that payment
//    settle on an empty shelf; the seller logs OVERSOLD (base/seller.ts) and it is refunded by hand.

import type { StockBook } from "../base/stock.js";
import type { StoreProduct } from "./store.js";

export const STOCK_REFRESH_MS = 5_000;

export type WooShop = {
  storeId: string;
  /** The products as imported at start-up: their stock is the baseline for what Cauce has sold. */
  imported: StoreProduct[];
  /** Read the shop's products now (e.g. fetchWooProducts). */
  read(): Promise<StoreProduct[]>;
};

export function wooStockSync(o: { book: StockBook; shops: WooShop[]; minIntervalMs?: number; now?: () => number; log?: (line: string) => void }) {
  const minIntervalMs = o.minIntervalMs ?? STOCK_REFRESH_MS;
  const now = o.now ?? Date.now;
  type State = { shop: WooShop; soldByCauce: Map<string, number>; lastSet: Map<string, number>; readAt?: number; inFlight?: Promise<void> };
  const states = new Map<string, State>();
  for (const shop of o.shops) {
    const soldByCauce = new Map<string, number>();
    const lastSet = new Map<string, number>();
    for (const p of shop.imported) {
      const left = o.book.left(shop.storeId, p.sku);
      lastSet.set(p.sku, left);
      soldByCauce.set(p.sku, Math.max(0, p.stock - left)); // a saved count below the shop's: sold before a restart
    }
    states.set(shop.storeId, { shop, soldByCauce, lastSet });
  }

  async function run(s: State) {
    let products: StoreProduct[];
    try {
      products = await s.shop.read();
    } catch (e) {
      o.log?.(`[store ${s.shop.storeId}] could not re-read the shop's stock, keeping the last known: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (products.length === 0 && s.shop.imported.length > 0) {
      o.log?.(`[store ${s.shop.storeId}] the shop answered with no products, keeping the last known stock`);
      return;
    }
    const inShop = new Map(products.map((p) => [p.sku, p.stock]));
    try {
    for (const imported of s.shop.imported) {
      const sku = imported.sku;
      // What left the book since we last set it was sold through Cauce.
      const sold = (s.soldByCauce.get(sku) ?? 0) + Math.max(0, (s.lastSet.get(sku) ?? 0) - o.book.left(s.shop.storeId, sku));
      s.soldByCauce.set(sku, sold);
      const next = Math.max(0, (inShop.get(sku) ?? 0) - sold); // gone from the shop: sold out
      o.book.set(s.shop.storeId, sku, next);
      s.lastSet.set(sku, next);
    }
    } catch (e) {
      o.log?.(`[store ${s.shop.storeId}] could not save the refreshed stock, keeping the last known: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return {
    /** Bring a shop's stock up to date. Resolves when done; never throws. A store that is not a shop is left alone. */
    async refresh(storeId: string): Promise<void> {
      const s = states.get(storeId);
      if (!s) return;
      if (s.inFlight) return s.inFlight;
      if (s.readAt !== undefined && now() - s.readAt < minIntervalMs) return;
      s.readAt = now();
      s.inFlight = run(s).finally(() => {
        s.inFlight = undefined;
      });
      return s.inFlight;
    },
  };
}
