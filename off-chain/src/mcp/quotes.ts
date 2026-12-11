// Quotes are the "prepared purchase": the server fixes the price and the
// order, the agent confirms with `buy`. A quote is single-use and expires.

import { randomBytes } from "node:crypto";

import type { OffchainOrder } from "../relayer/order.js";
import type { PriceQuote } from "./pricing.js";

export type Quote = {
  id: string;
  apiId: string;
  /** The exact order the relayer will pay; its hash is what the lock carries. */
  order: OffchainOrder;
  price: PriceQuote;
  rate: bigint;
  expiresAt: number;
  state: "open" | "taken";
};

export class QuoteStore {
  private readonly quotes = new Map<string, Quote>();

  constructor(private readonly now: () => number = Date.now) {}

  create(p: Omit<Quote, "id" | "state" | "expiresAt" | "order"> & { order: Omit<OffchainOrder, "quoteId">; ttlMs: number }): Quote {
    this.sweep();
    const id = randomBytes(12).toString("hex");
    const quote: Quote = {
      id,
      apiId: p.apiId,
      order: { ...p.order, quoteId: id },
      price: p.price,
      rate: p.rate,
      expiresAt: this.now() + p.ttlMs,
      state: "open",
    };
    this.quotes.set(id, quote);
    return quote;
  }

  /** Take an open quote for a purchase: single use, so two `buy` calls can't spend one quote. */
  take(id: string): Quote {
    const quote = this.quotes.get(id);
    if (!quote) throw new Error("There is no such quote: ask for a new one");
    if (quote.state === "taken") throw new Error("This quote was already used");
    if (this.now() >= quote.expiresAt) throw new Error("This quote has expired: ask for a new one");
    quote.state = "taken";
    return quote;
  }

  /** Put a quote back when nothing was spent (the purchase failed before the lock). */
  giveBack(id: string): void {
    const quote = this.quotes.get(id);
    if (quote && this.now() < quote.expiresAt) quote.state = "open";
  }

  private sweep(): void {
    for (const [id, q] of this.quotes) if (this.now() >= q.expiresAt + 60_000) this.quotes.delete(id);
  }
}
