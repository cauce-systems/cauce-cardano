// Stores as the dashboard sees them. Screens talk only to `StoresAdapter`; the
// mock (mock.ts) and the adapter that reads the store seller and the relayer
// (live.ts) both implement it. See README.md in this folder.
//
// Where the numbers come from (#93):
//   - The catalog (products, price, stock left, units sold) is the store
//     seller's `GET /stores`: live from its stock book.
//   - A sale is a store order in the relayer's `GET /public/store-orders` (the
//     ledger's store orders only), paid on Base: its `response` is the JSON
//     receipt {store, sku, name, priceUsd}.
//
// Money is dollars (USD), as the store sets its prices. Prices are decimal
// strings ("0.90", at most 6 decimals); sums are micro-dollars (bigint), so
// nothing goes through a float.

export interface StoreProduct {
  sku: string;
  name: string;
  description: string;
  // Exact decimal USD, e.g. "0.90".
  priceUsd: string;
  // Units left right now.
  stock: number;
  // Units sold since the catalog was imported.
  sold: number;
}

export interface StoreSummary {
  storeId: string;
  name: string;
  // The 0x address the store is paid at on Base.
  payTo: string;
  products: StoreProduct[];
  // Paid orders in the relayer's ledger for this store, all time.
  orders: number;
  // What those orders paid, in micro-USD (1 USD = 1_000_000).
  revenueMicroUsd: bigint;
  // Sum of `stock` over the products.
  itemsLeft: number;
}

// One sale, from the relayer's ledger.
export interface Purchase {
  // The order's hash (64 hex): unique per purchase.
  orderHash: string;
  storeId: string;
  sku: string;
  name: string;
  priceUsd: string;
  // POSIX ms the relayer last touched the order.
  at: number;
}

export interface StoresReport {
  // "sample": invented numbers, labelled as such. "live": read from the seller and the relayer.
  source: "sample" | "live";
  // POSIX ms the report was read.
  asOf: number;
  // Products the seller listed that did not pass the checks and are left out.
  skipped: number;
  stores: StoreSummary[];
  // Newest first, at most RECENT_LIMIT, across all stores.
  purchases: Purchase[];
}

export const RECENT_LIMIT = 20;

export interface StoresAdapter {
  // Every store with its catalog and sales. Throws if the seller or the relayer can't be read.
  getStores(): Promise<StoresReport>;
}
