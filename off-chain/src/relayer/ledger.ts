// The relayer's own record of what it did. It is the double-pay guard: chain
// state alone can't stop a second payment while an order is unspent, and a
// crash between "paid on Base" and "released on Cardano" must not pay again.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export type OrderState =
  | "paying" //   about to call Base; if we find it after a crash we don't know if it paid
  | "paid" //     paid on Base, release not confirmed yet
  | "released" // paid and released: done
  | "cancelled" // not paid, buyer refunded by cancel
  | "failed" //   Base payment failed, cancel not confirmed yet (refund after the deadline covers it)
  | "lost"; //    paid on Base but the release never landed: the pool absorbs it

export type LedgerEntry = {
  /** order_hash: one payment per quote, however many locks name it. */
  orderHash: string;
  state: OrderState;
  /** Spent on Base, USDC atomic units. Counted against the daily cap once it is "paying" or beyond. */
  amount: string;
  /** The order UTxO this entry acted on, `txHash#index`. */
  utxo: string;
  baseTxHash?: string;
  /** The order's `price` in lovelace: what the pool must lower its "outside" balance by when this order's payout is collected. */
  priceLovelace?: string;
  /** The rebalance transaction that collected this order's payout into the pool. */
  collectedTx?: string;
  /** What the paid API answered (text, cut to RESPONSE_LIMIT): the buyer's purchase. Kept once paid. */
  response?: string;
  cardanoTxHash?: string;
  note?: string;
  updatedAt: number;
};

export interface Ledger {
  get(orderHash: string): LedgerEntry | undefined;
  put(entry: LedgerEntry): void;
  all(): LedgerEntry[];
}

export class MemoryLedger implements Ledger {
  protected entries = new Map<string, LedgerEntry>();
  get(orderHash: string) {
    return this.entries.get(orderHash);
  }
  put(entry: LedgerEntry) {
    this.entries.set(entry.orderHash, entry);
  }
  all() {
    return [...this.entries.values()];
  }
}

/** A JSON file, rewritten atomically on every change. */
export class FileLedger extends MemoryLedger {
  constructor(private readonly path: string) {
    super();
    if (existsSync(path)) {
      for (const e of JSON.parse(readFileSync(path, "utf8")) as LedgerEntry[]) this.entries.set(e.orderHash, e);
    }
  }
  override put(entry: LedgerEntry) {
    super.put(entry);
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.all(), null, 2));
    renameSync(tmp, this.path);
  }
}

/** Characters of an API response kept in the ledger. */
export const RESPONSE_LIMIT = 16_384;

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * USDC atomic units committed to Base in the last 24 h: anything that reached
 * "paying", plus any order with a known Base payment even if it was then
 * cancelled (the money is gone). A cancel that never paid doesn't count.
 */
export function spentInLastDay(ledger: Ledger, now: number): bigint {
  return ledger
    .all()
    .filter((e) => now - e.updatedAt < DAY_MS && (Boolean(e.baseTxHash) || (e.state !== "cancelled" && e.state !== "failed")))
    .reduce((sum, e) => sum + BigInt(e.amount), 0n);
}
