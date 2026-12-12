// Runs against a real WooCommerce store, only when WC_URL, WC_CONSUMER_KEY and WC_CONSUMER_SECRET are set
// (for the local test store: see the PR for #32). Skipped otherwise, so CI does not need a store.
import { describe, expect, it } from "vitest";

import { importWooStore } from "./woocommerce.js";

const { WC_URL, WC_CONSUMER_KEY, WC_CONSUMER_SECRET } = process.env;

describe.skipIf(!WC_URL || !WC_CONSUMER_KEY || !WC_CONSUMER_SECRET)("WooCommerce test store", () => {
  it("imports the store's products, prices and stock from its REST API", async () => {
    const store = await importWooStore({
      url: WC_URL!,
      consumerKey: WC_CONSUMER_KEY!,
      consumerSecret: WC_CONSUMER_SECRET!,
      storeId: "woo",
      payTo: "0x000000000000000000000000000000000000dEaD",
      baseUrl: "http://seller.test",
    });
    console.log(store.warnings.length ? `warnings: ${store.warnings.join("; ")}` : "no warnings");
    console.table(store.products.map((p) => ({ sku: p.sku, name: p.name, priceUsd: p.priceUsd, stock: p.stock })));
    expect(store.products.length).toBeGreaterThan(0);
    for (const p of store.products) {
      expect(Number(p.priceUsd)).toBeGreaterThan(0);
      expect(Number.isInteger(p.stock) && p.stock >= 0).toBe(true);
    }
  });
});
