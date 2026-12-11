// The relayer (#17): it watches the orders locked at the settlement address,
// pays the ones it should on Base through x402, and reports each payment on
// Cardano with a Release. An order it won't or can't pay is cancelled, so the
// buyer gets the money back without waiting for the deadline.
//
// All I/O comes in through `RelayerDeps`, so the rules here are tested without
// a chain. `wire.ts` connects them to the real Cardano builders and to Base.
//
// The order of work for one order, and why:
//   1. Look it up (we only pay quotes we know) and check it: a key-address
//      buyer, enough time before the deadline, a lock that covers the USD
//      amount at our rate, under the per-order and the daily caps. None of
//      this costs money.
//   2. Write "paying" to the ledger, THEN call Base. A crash in between leaves
//      "paying", which we never retry on our own: it may have paid.
//   3. Write "paid" with the Base tx hash, THEN release on Cardano.
//   4. If the payment certainly did not happen, cancel. If we can't tell (a
//      timeout after the signature went out), leave it "paying" for a human:
//      cancelling or paying again could be wrong. If it paid but the seller
//      then failed, cancel to protect the buyer; the loss stays on the ledger
//      and counts against the daily cap. If the release can't land before the
//      deadline the order is "lost": the buyer refunds and the pool absorbs it.

import { type Ledger, type LedgerEntry, RESPONSE_LIMIT, spentInLastDay } from "./ledger.js";
import { type OffchainOrder, usdToAtomic } from "./order.js";

export type OutRef = { txHash: string; outputIndex: number };

/** An order at the settlement address, reduced to what the relayer's rules need. */
export type SeenOrder = {
  ref: OutRef;
  /** `order_hash` from the datum, hex. */
  orderHash: string;
  buyerIsKeyAddress: boolean;
  /** What the lock says the relayer pays outside Cardano, in lovelace (the datum's `price`). */
  price: bigint;
  /** POSIX ms. */
  deadline: number;
};

export type RelayerDeps = {
  now(): number;
  listOrders(): Promise<SeenOrder[]>;
  /** The off-chain order behind an `order_hash`, if the relayer was told about it. */
  lookup(orderHash: string): OffchainOrder | undefined;
  /** Pay on Base. Throws if the payment didn't happen. `txHash` is 0x-prefixed; `response` is what the API answered. */
  pay(order: OffchainOrder): Promise<{ txHash: string; response?: string }>;
  /** Release on Cardano with the Base tx hash (64 hex chars, no 0x). */
  release(ref: OutRef, baseTxHash: string): Promise<{ txHash: string }>;
  cancel(ref: OutRef): Promise<{ txHash: string }>;
  ledger: Ledger;
  /**
   * Make sure the pool has `priceLovelace` fronted outside Cardano before the
   * relayer pays an order of that price. Throws if it can't: the order is then
   * left alone and retried next pass.
   */
  fund?(priceLovelace: bigint): Promise<void>;
  /** Runs at the end of every pass, inside the single-writer guard: collect payouts into the pool. */
  afterPass?(): Promise<void>;
  log?: (line: string) => void;
};

export type RelayerConfig = {
  /** USDC atomic units per order. */
  maxPerOrder: bigint;
  /** USDC atomic units per rolling 24 h. */
  maxPerDay: bigint;
  /**
   * The least lovelace the buyer must have locked per USD the relayer pays.
   * Without it, a lock priced at 1 ADA could ask for the whole per-order cap in
   * USDC. Set it from a recent ADA/USD price, a little on the safe side.
   */
  lovelacePerUsd: bigint;
  /**
   * Don't pay an order with less than this before its deadline. Preprod blocks
   * average 22 s and reach 106 s, and a Release needs a block before the
   * deadline, so this is minutes, not seconds.
   */
  minMarginMs: number;
  releaseAttempts: number;
  retryDelayMs: number;
};

/** USDC atomic units (6 decimals) to lovelace at `lovelacePerUsd`, rounded up. */
export function requiredLovelace(amount: bigint, lovelacePerUsd: bigint): bigint {
  const per = 1_000_000n;
  return (amount * lovelacePerUsd + per - 1n) / per;
}

export type TickOutcome = { orderHash: string; outcome: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const key = (r: OutRef) => `${r.txHash}#${r.outputIndex}`;
const strip0x = (h: string) => (h.startsWith("0x") ? h.slice(2) : h);

export class Relayer {
  private running = false;

  constructor(
    private readonly deps: RelayerDeps,
    private readonly config: RelayerConfig,
  ) {}

  private log(line: string) {
    this.deps.log?.(line);
  }

  /** One pass over the open orders. Returns [] if a pass is already running: one writer at a time. */
  async tick(): Promise<TickOutcome[]> {
    if (this.running) return [];
    this.running = true;
    try {
      const orders = [...(await this.deps.listOrders())].sort((a, b) => a.deadline - b.deadline);
      const results: TickOutcome[] = [];
      for (const order of orders) {
        let outcome: string;
        try {
          outcome = await this.handle(order);
        } catch (error) {
          outcome = `error:${error instanceof Error ? error.message : String(error)}`;
        }
        this.log(`[relayer] ${key(order.ref)} ${outcome}`);
        results.push({ orderHash: order.orderHash, outcome });
      }
      if (this.deps.afterPass) {
        try {
          await this.deps.afterPass();
        } catch (error) {
          this.log(`[relayer] pool pass failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return results;
    } finally {
      this.running = false;
    }
  }

  private entry(order: SeenOrder, state: LedgerEntry["state"], amount: bigint, extra: Partial<LedgerEntry> = {}) {
    const previous = this.deps.ledger.get(order.orderHash);
    const next: LedgerEntry = {
      orderHash: order.orderHash,
      state,
      amount: amount.toString(),
      utxo: key(order.ref),
      ...(previous?.baseTxHash ? { baseTxHash: previous.baseTxHash } : {}),
      ...(previous?.priceLovelace ? { priceLovelace: previous.priceLovelace } : {}),
      ...(previous?.collectedTx ? { collectedTx: previous.collectedTx } : {}),
      ...(previous?.response !== undefined ? { response: previous.response } : {}),
      ...extra,
      updatedAt: this.deps.now(),
    };
    this.deps.ledger.put(next);
    return next;
  }

  private async handle(order: SeenOrder): Promise<string> {
    const { deps, config } = this;
    const known = deps.ledger.get(order.orderHash);

    if (known) {
      // The same quote locked a second time is never paid a second time.
      if (known.utxo !== key(order.ref)) {
        await deps.cancel(order.ref);
        return "cancelled:duplicate-quote";
      }
      switch (known.state) {
        case "paid":
          return this.releaseWithRetry(order, BigInt(known.amount), known.baseTxHash!);
        case "paying":
          return "skipped:needs-manual-check";
        case "failed":
          return this.cancelAfterFailure(order, BigInt(known.amount), known.baseTxHash ? "paid-but-seller-failed" : "payment-failed");
        default:
          return "skipped:already-done";
      }
    }

    const off = deps.lookup(order.orderHash);
    if (!off) return "skipped:unknown-order";
    if (!order.buyerIsKeyAddress) return "skipped:buyer-not-key-address";

    const amount = usdToAtomic(off.amountUsd);
    const now = deps.now();
    if (order.deadline - now < config.minMarginMs) return "skipped:too-close-to-deadline";
    if (amount > config.maxPerOrder) {
      const { txHash } = await deps.cancel(order.ref);
      this.entry(order, "cancelled", 0n, { cardanoTxHash: txHash, note: "over-order-cap" });
      return "cancelled:over-order-cap";
    }
    if (order.price < requiredLovelace(amount, config.lovelacePerUsd)) {
      const { txHash } = await deps.cancel(order.ref);
      this.entry(order, "cancelled", 0n, { cardanoTxHash: txHash, note: "price-too-low" });
      return "cancelled:price-too-low";
    }
    if (spentInLastDay(deps.ledger, now) + amount > config.maxPerDay) return "skipped:daily-cap";

    if (deps.fund) {
      try {
        await deps.fund(order.price);
      } catch (error) {
        this.log(`[relayer] cannot front ${order.price} lovelace for ${key(order.ref)}: ${error instanceof Error ? error.message : String(error)}`);
        return "skipped:cannot-fund";
      }
    }
    this.entry(order, "paying", amount, { priceLovelace: order.price.toString() });
    let baseTx: string;
    let response: string | undefined;
    try {
      const paid = await deps.pay(off);
      baseTx = strip0x(paid.txHash);
      response = paid.response?.slice(0, RESPONSE_LIMIT);
    } catch (error) {
      const note = error instanceof Error ? error.message : String(error);
      const { maybePaid, txHash } = error as { maybePaid?: boolean; txHash?: string };
      if (maybePaid && !txHash) {
        // A signed payment went out and we don't know the result. Stay "paying".
        this.entry(order, "paying", amount, { note });
        return "stuck:payment-unknown";
      }
      // Either nothing was paid, or it paid and the seller failed afterwards (txHash): the
      // buyer is refunded either way, and a known payment stays on the ledger as spent.
      this.entry(order, "failed", amount, { note, ...(txHash ? { baseTxHash: strip0x(txHash) } : {}) });
      return this.cancelAfterFailure(order, amount, txHash ? "paid-but-seller-failed" : "payment-failed");
    }
    this.entry(order, "paid", amount, { baseTxHash: baseTx, ...(response !== undefined ? { response } : {}) });
    return this.releaseWithRetry(order, amount, baseTx);
  }

  private async cancelAfterFailure(order: SeenOrder, amount: bigint, why: string): Promise<string> {
    try {
      const { txHash } = await this.deps.cancel(order.ref);
      const cause = this.deps.ledger.get(order.orderHash)?.note;
      this.entry(order, "cancelled", amount, { cardanoTxHash: txHash, note: cause ? `${why}: ${cause}` : why });
      return `cancelled:${why}`;
    } catch {
      // Still "failed": the buyer refunds after the deadline, and the next tick tries again.
      return `failed:${why}`;
    }
  }

  private async releaseWithRetry(order: SeenOrder, amount: bigint, baseTx: string): Promise<string> {
    let last = "";
    for (let attempt = 1; attempt <= this.config.releaseAttempts; attempt++) {
      try {
        const { txHash } = await this.deps.release(order.ref, strip0x(baseTx));
        this.entry(order, "released", amount, { cardanoTxHash: txHash });
        return "released";
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
        // The order is gone when we retry: our own earlier attempt most likely landed and only our
        // view of it failed (a slow indexer). It is paid on Base, so calling it lost would be wrong.
        if (attempt > 1 && /No order at/.test(last)) {
          this.entry(order, "released", amount, { note: "the order was gone on retry: an earlier release attempt most likely landed; check the chain" });
          return "released:unverified";
        }
        if (attempt < this.config.releaseAttempts) await sleep(this.config.retryDelayMs);
      }
    }
    this.entry(order, "lost", amount, { note: `release failed: ${last}` });
    return "lost:release-failed";
  }
}
