// How many of each product a store has left. In memory; with `file` it is also
// written to disk (the stack keeps it in off-chain/.stack/) so a restart does
// not sell what is already sold.
//
// Stock is decremented when the payment SETTLES (`take`), not when a price is
// asked. While a payment is in flight the unit is `hold`-ed, so two buyers
// cannot both pay for the last one.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class StockBook {
  private readonly counts = new Map<string, number>();
  private readonly held = new Map<string, number>();
  private readonly file: string | undefined;

  constructor(o: { file?: string } = {}) {
    this.file = o.file;
    if (this.file && existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, number>;
      for (const [key, n] of Object.entries(saved)) if (Number.isSafeInteger(n) && n >= 0) this.counts.set(key, n);
    }
  }

  private key = (storeId: string, sku: string) => `${storeId}/${sku}`;

  /** Set the starting stock, unless a saved count already exists for it. */
  init(storeId: string, sku: string, n: number) {
    if (!this.counts.has(this.key(storeId, sku))) this.set(storeId, sku, n);
  }

  set(storeId: string, sku: string, n: number) {
    this.counts.set(this.key(storeId, sku), n);
    this.save();
  }

  /** Units left, not counting payments in flight. */
  left(storeId: string, sku: string): number {
    return this.counts.get(this.key(storeId, sku)) ?? 0;
  }

  /** Reserve one unit for a payment that is about to settle. False if none is free. */
  hold(storeId: string, sku: string): boolean {
    const k = this.key(storeId, sku);
    const held = this.held.get(k) ?? 0;
    if (this.left(storeId, sku) - held <= 0) return false;
    this.held.set(k, held + 1);
    return true;
  }

  release(storeId: string, sku: string) {
    const k = this.key(storeId, sku);
    this.held.set(k, Math.max(0, (this.held.get(k) ?? 0) - 1));
  }

  /** Sell one unit: false if there is none. */
  take(storeId: string, sku: string): boolean {
    const n = this.left(storeId, sku);
    if (n <= 0) return false;
    this.counts.set(this.key(storeId, sku), n - 1);
    this.save();
    return true;
  }

  /** Is there a free unit right now (counting payments in flight)? */
  available(storeId: string, sku: string): boolean {
    return this.left(storeId, sku) - (this.held.get(this.key(storeId, sku)) ?? 0) > 0;
  }

  private save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.counts)));
  }
}
