// Puts a catalog and the sales together: the one place that sums orders,
// revenue and items left, so the mock and the live adapter agree.
import { RECENT_LIMIT, type Purchase, type StoreProduct, type StoresReport } from "./types";
import { toMicro } from "./usd";

export interface CatalogStore {
  storeId: string;
  name: string;
  payTo: string;
  products: StoreProduct[];
}

// Sales for a store that isn't in the catalog are left out: there is nothing to
// show them under.
export function buildReport(source: StoresReport["source"], asOf: number, catalog: readonly CatalogStore[], sales: readonly Purchase[], skipped = 0): StoresReport {
  const known = new Set(catalog.map((s) => s.storeId));
  const mine = sales.filter((p) => known.has(p.storeId)).sort((a, b) => b.at - a.at || a.orderHash.localeCompare(b.orderHash));
  return {
    source,
    asOf,
    skipped,
    stores: catalog.map((s) => {
      const own = mine.filter((p) => p.storeId === s.storeId);
      return {
        ...s,
        orders: own.length,
        revenueMicroUsd: own.reduce((sum, p) => sum + toMicro(p.priceUsd), 0n),
        itemsLeft: s.products.reduce((sum, p) => sum + p.stock, 0),
      };
    }),
    purchases: mine.slice(0, RECENT_LIMIT),
  };
}
