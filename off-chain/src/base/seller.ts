// A tiny x402 seller on Base Sepolia: the API the demo buys from (#18).
// GET /quote?item=<name> costs PRICE in test USDC and returns a JSON receipt.
// A call without a valid payment gets HTTP 402 plus the payment requirements.

import express, { type Express } from "express";
import { paymentMiddleware } from "@x402/express";
import { x402ResourceServer, HTTPFacilitatorClient, type RouteConfig } from "@x402/core/server";
import { registerExactEvmScheme } from "@x402/evm/exact/server";
import type { StoreProduct } from "../mcp/store.js";
import { BASE_SEPOLIA, DEFAULT_FACILITATOR_URL } from "./config.js";
import { StockBook } from "./stock.js";

/** A store that sells its products through x402: GET /store/<storeId>/products/<sku>, one paid route per product. */
export interface StoreSellerOptions {
  storeId: string;
  /** What the dashboard calls the store. Defaults to the store id. */
  name?: string;
  /** EVM address the store is paid at. */
  payTo: `0x${string}`;
  products: StoreProduct[];
  /** Units left per product. Defaults to a fresh in-memory book started from each product's stock. */
  stock?: StockBook;
}

export interface SellerOptions {
  /** EVM address that receives the USDC. */
  payTo: `0x${string}`;
  /** Dollar price, e.g. "$0.001". */
  price?: string;
  facilitatorUrl?: string;
  /** Stores that sell products on this same server, next to GET /quote. */
  stores?: StoreSellerOptions[];
}

export function createSeller(opts: SellerOptions): Express {
  const price = opts.price ?? "$0.001";
  const facilitator = new HTTPFacilitatorClient({
    url: opts.facilitatorUrl ?? DEFAULT_FACILITATOR_URL,
  });
  const server = registerExactEvmScheme(new x402ResourceServer(facilitator), {
    networks: [BASE_SEPOLIA],
  });

  const productRoutes: Record<string, RouteConfig> = {};
  const lookup = new Map<string, { store: StoreSellerOptions; product: StoreProduct; stock: StockBook }>();
  const books = new Map<string, StockBook>();
  for (const store of opts.stores ?? []) {
    const stock = store.stock ?? new StockBook();
    books.set(store.storeId, stock);
    for (const product of store.products) {
      stock.init(store.storeId, product.sku, product.stock);
      lookup.set(`${store.storeId}/${product.sku}`, { store, product, stock });
      productRoutes[`GET /store/${store.storeId}/products/${product.sku}`] = {
        accepts: { scheme: "exact", price: `$${product.priceUsd}`, network: BASE_SEPOLIA, payTo: store.payTo },
        description: `${product.name} (store ${store.storeId})`,
        mimeType: "application/json",
      };
    }
  }

  const app = express();
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });
  // The catalog for the dashboard (#93): read-only, no payment, no secrets (payTo is public on every 402 anyway).
  // Stock is live from the book; "sold" is what has left it since the catalog was imported.
  app.get("/stores", (_req, res) => {
    res.set({ "access-control-allow-origin": "*", "cache-control": "no-store" });
    res.json(
      (opts.stores ?? []).map((store) => {
        const stock = books.get(store.storeId)!;
        return {
          storeId: store.storeId,
          name: store.name ?? store.storeId,
          payTo: store.payTo,
          products: store.products.map((p) => {
            const left = stock.left(store.storeId, p.sku);
            return { sku: p.sku, name: p.name, description: p.description, priceUsd: p.priceUsd, stock: left, sold: Math.max(0, p.stock - left) };
          }),
        };
      }),
    );
  });
  // Before any payment is asked: an unknown product is a 404, a sold-out one a clear 409. Nothing is charged for either.
  app.get("/store/:storeId/products/:sku", (req, res, next) => {
    const item = lookup.get(`${req.params.storeId}/${req.params.sku}`);
    if (!item) return void res.status(404).json({ error: "No such store or product" });
    if (!item.stock.available(item.store.storeId, item.product.sku)) {
      return void res.status(409).json({ error: `Out of stock: ${item.product.name} is sold out. No payment was taken.` });
    }
    next();
  });
  app.use(
    paymentMiddleware(
      {
        ...productRoutes,
        "GET /quote": {
          accepts: { scheme: "exact", price, network: BASE_SEPOLIA, payTo: opts.payTo },
          description: "Cauce demo API: a priced quote for an item",
          mimeType: "application/json",
        },
      },
      server,
    ),
  );
  app.get("/quote", (req, res) => {
    // Echo what was asked (string parameters only), so a caller sees its own question answered.
    const asked = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === "string"));
    const item = typeof req.query.item === "string" ? req.query.item : "unknown";
    res.json({ item, ...asked, price, paidAt: new Date().toISOString() });
  });
  // Runs once the payment is verified, before it settles. The unit is held while the payment settles; the stock
  // goes down only if the facilitator confirms it (the PAYMENT-RESPONSE header), and a failed one frees the unit.
  app.get("/store/:storeId/products/:sku", (req, res) => {
    const item = lookup.get(`${req.params.storeId}/${req.params.sku}`)!;
    const { storeId } = item.store;
    const { sku } = item.product;
    if (!item.stock.hold(storeId, sku)) {
      return void res.status(409).json({ error: `Out of stock: ${item.product.name} is sold out. No payment was taken.` });
    }
    res.once("close", () => {
      item.stock.release(storeId, sku);
      if (res.statusCode === 200 && res.getHeader("PAYMENT-RESPONSE") && !item.stock.take(storeId, sku)) {
        // Should not happen (the unit was held). If it does, money was taken for something we no longer have.
        console.error(`[store ${storeId}] OVERSOLD: a payment for "${sku}" settled but the stock was already 0. Refund the buyer by hand.`);
      }
    });
    res.json({ store: storeId, sku, name: item.product.name, description: item.product.description, priceUsd: item.product.priceUsd, paidAt: new Date().toISOString() });
  });
  return app;
}
