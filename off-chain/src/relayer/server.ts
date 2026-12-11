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

  // What the relayer did, for the dashboard and for debugging.
  app.get("/status", (_req, res) => {
    res.json({ registered: book.size, ledger: ledger.all() });
  });

  return app;
}
