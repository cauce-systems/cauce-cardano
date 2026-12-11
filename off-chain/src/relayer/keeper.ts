// The relayer's other job: keep the pool's books straight (spec/pool.md ›
// Rebalance). Its money works like this.
//
//   fund     Before the relayer pays an order on Base, the pool sends the
//            order's price out to the relayer (`outside` goes up by it; the
//            pool's value V = B + O - F doesn't move).
//   collect  After the order is released, its payout (price + both fees) sits
//            at the pool address. The relayer collects it and lowers `outside`
//            by the price. B rises by the whole payout, O falls by the price
//            and F rises by Cauce's fee, so V rises by exactly the pool fee:
//            that is the shareholders' yield.
//
// The ledger links an order to its payout (the release transaction is the
// payout's transaction) and holds each order's price.

import type { Ledger } from "./ledger.js";

export type PayoutView = { txHash: string; outputIndex: number; lovelace: bigint; cauceFee: bigint };

export type PoolSnapshot = {
  /** The recorded outside-Cardano balance, lovelace. */
  outside: bigint;
  /** The pool UTxO's lovelace. */
  lovelace: bigint;
  cauceOwed: bigint;
  /** Settings' cap on `outside`. */
  outsideCap: bigint;
  payouts: PayoutView[];
};

export interface PoolPort {
  read(): Promise<PoolSnapshot>;
  /** Outbound rebalance: send `amount` to the relayer. */
  sendOut(amount: bigint): Promise<{ txHash: string }>;
  /** Inbound rebalance: collect these payouts and set `outside` to `newOutside`. */
  collect(payouts: PayoutView[], newOutside: bigint): Promise<{ txHash: string }>;
}

export type KeeperConfig = {
  /** Send at least this much out at a time, so most orders need no transaction of their own. */
  fundChunk: bigint;
  /** The pool contract collects at most 10 per rebalance. */
  maxPayoutsPerPass: number;
  /** Don't collect until this many payouts are waiting (default 1). */
  minPayouts?: number;
};

/** The pool must keep this much besides Cauce's fees (spec/pool.md). */
const POOL_MIN_ADA = 2_000_000n;

export class PoolKeeper {
  constructor(
    private readonly port: PoolPort,
    private readonly ledger: Ledger,
    private readonly config: KeeperConfig,
  ) {}

  /** Lovelace of outside balance that orders still hold: paid or being paid, payout not collected yet. */
  private held(): bigint {
    return this.ledger
      .all()
      .filter((e) => e.priceLovelace && !e.collectedTx && ["paying", "paid", "released"].includes(e.state))
      .reduce((sum, e) => sum + BigInt(e.priceLovelace!), 0n);
  }

  /** Make sure `price` lovelace is fronted and free before an order of that price is paid. */
  async fund(price: bigint): Promise<void> {
    const pool = await this.port.read();
    const free = pool.outside - this.held();
    if (free >= price) return;
    const missing = price - free;
    const amount = missing > this.config.fundChunk ? missing : this.config.fundChunk;
    if (pool.outside + amount > pool.outsideCap) {
      // Try the exact amount before giving up: the chunk is a convenience, not a need.
      if (pool.outside + missing > pool.outsideCap) throw new Error(`Fronting ${missing} lovelace would pass the outside cap of ${pool.outsideCap}`);
      return this.sendOut(pool, missing);
    }
    if (pool.lovelace - amount < pool.cauceOwed + POOL_MIN_ADA) {
      if (pool.lovelace - missing < pool.cauceOwed + POOL_MIN_ADA) throw new Error("The pool doesn't hold enough to front this order");
      return this.sendOut(pool, missing);
    }
    return this.sendOut(pool, amount);
  }

  private async sendOut(_pool: PoolSnapshot, amount: bigint): Promise<void> {
    await this.port.sendOut(amount);
  }

  /** Collect what is waiting, in one rebalance of at most `maxPayoutsPerPass` payouts. */
  async collect(): Promise<{ collected: number; txHash?: string }> {
    const pool = await this.port.read();
    if (pool.payouts.length < (this.config.minPayouts ?? 1)) return { collected: 0 };

    const byTx = new Map(
      this.ledger
        .all()
        .filter((e) => e.state === "released" && e.cardanoTxHash && e.priceLovelace && !e.collectedTx)
        .map((e) => [e.cardanoTxHash!, e] as const),
    );
    let outside = pool.outside;
    const take: PayoutView[] = [];
    const orders: string[] = [];
    for (const p of pool.payouts) {
      if (take.length >= this.config.maxPayoutsPerPass) break;
      const order = byTx.get(p.txHash);
      if (order) {
        const price = BigInt(order.priceLovelace!);
        if (price > outside) continue; // can't lower outside below zero: it waits
        outside -= price;
        orders.push(order.orderHash);
      }
      take.push(p);
    }
    if (take.length === 0) return { collected: 0 };

    const { txHash } = await this.port.collect(take, outside);
    for (const hash of orders) {
      const e = this.ledger.get(hash)!;
      this.ledger.put({ ...e, collectedTx: txHash });
    }
    return { collected: take.length, txHash };
  }
}
