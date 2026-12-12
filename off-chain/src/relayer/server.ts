// The relayer's small HTTP face: whoever builds a lock (the MCP server, #19)
// tells the relayer the off-chain order first, so the relayer can match the
// lock's `order_hash` to something it is willing to pay.

import express, { type Express } from "express";

import type { Ledger } from "./ledger.js";
import { parseOffchainOrder } from "./order.js";
import type { OrderBook } from "./wire.js";

export function createIntake(book: OrderBook, ledger: Ledger): Express {
  const app = express();
  app.use(express.json({ limit: "8kb" }));

  // Register an order before locking it. Idempotent: the same order gives the same hash.
  app.post("/orders", (req, res) => {
    try {
      const order = parseOffchainOrder(req.body);
      res.status(201).json({ orderHash: book.register(order) });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // One order: has the relayer been told about it, and what is its state. The buyer's MCP polls this.
  app.get("/orders/:hash", (req, res) => {
    const hash = req.params.hash ?? "";
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      res.status(400).json({ error: "order hash must be 64 hex characters" });
      return;
    }
    res.json({ registered: book.has(hash), entry: ledger.get(hash) ?? null });
  });

  // What the relayer did, for the dashboard and for debugging. No CORS: it holds every note, utxo and API answer.
  app.get("/status", (_req, res) => {
    res.json({ registered: book.size, ledger: ledger.all() });
  });

  // The one thing a web page may read (the dashboard's Stores screen, #93): orders whose response is a store
  // receipt {store, sku, priceUsd, ...}, with only these fields. CORS for GET only; the value is fixed, so no Vary.
  app.get("/public/store-orders", (_req, res) => {
    res.set("access-control-allow-origin", "*");
    res.json(
      ledger.all().flatMap((e) => {
        if (typeof e.response !== "string") return [];
        try {
          const r = JSON.parse(e.response) as Record<string, unknown>;
          if (typeof r?.store !== "string" || typeof r.sku !== "string" || typeof r.priceUsd !== "string") return [];
        } catch {
          return [];
        }
        return [{ orderHash: e.orderHash, state: e.state, updatedAt: e.updatedAt, response: e.response }];
      }),
    );
  });

  return app;
}
