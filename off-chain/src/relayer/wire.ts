// Connects the relayer's rules to the real world: orders from the settlement
// address, payments on Base Sepolia through x402, Release and Cancel on
// Cardano. Nothing here decides anything; the rules are in relayer.ts.

import type { MeshWallet } from "@meshsdk/core";

import { type PayLimits, payX402 } from "../base/pay.js";
import { cancelOrder, type Chain, fetchPool, fetchSettlement, rebalancePool, releaseOrder } from "../cauce-deploy.js";
import { isKeyAddress, lovelaceOf } from "../mandate-wallet.js";
import type { CauceDeployment } from "../pool.js";
import { fetchSettings } from "../settings-deploy.js";
import type { Ledger } from "./ledger.js";
import { PoolKeeper, type PoolPort } from "./keeper.js";
import { type OffchainOrder, orderHash, usdToAtomic } from "./order.js";
import { Relayer, type RelayerConfig, type RelayerDeps } from "./relayer.js";

/** The quotes the relayer was told about, by `order_hash`. Whoever builds a lock registers its order first. */
export class OrderBook {
  private readonly orders = new Map<string, OffchainOrder>();
  register(order: OffchainOrder): string {
    usdToAtomic(order.amountUsd);
    const hash = orderHash(order);
    this.orders.set(hash, order);
    return hash;
  }
  get(hash: string): OffchainOrder | undefined {
    return this.orders.get(hash);
  }
  has(hash: string): boolean {
    return this.orders.has(hash);
  }
  get size(): number {
    return this.orders.size;
  }
}

export type WireOptions = {
  chain: Chain;
  deployment: CauceDeployment;
  /** Signs Release and Cancel and pays their fees. Its key hash is the deployment's `relayer`. */
  relayerWallet: MeshWallet;
  /** The Base Sepolia key that pays merchants. Hold only what the daily cap allows. */
  evmPrivateKey: `0x${string}`;
  book: OrderBook;
  ledger: Ledger;
  config: RelayerConfig;
  /** Keep the pool's books: front each order's price before paying it, and collect the payouts after. Off when omitted. */
  pool?: { fundChunk: bigint; minPayouts?: number };
  log?: (line: string) => void;
};

/** The pool as the keeper sees it, over the real Cardano builders. */
export function poolPort(o: Pick<WireOptions, "chain" | "deployment" | "relayerWallet">): PoolPort {
  const { chain, deployment } = o;
  return {
    read: async () => {
      const pool = await fetchPool(chain.provider, deployment);
      const { settings } = await fetchSettings(chain.provider, deployment.settingsPolicy, deployment.networkId);
      return {
        outside: pool.datum.outside,
        lovelace: pool.lovelace,
        cauceOwed: pool.datum.cauceOwed,
        outsideCap: settings.outsideCap,
        payouts: pool.payouts.map((p) => ({
          txHash: p.utxo.input.txHash,
          outputIndex: p.utxo.input.outputIndex,
          lovelace: lovelaceOf(p.utxo),
          cauceFee: p.cauceFee,
        })),
      };
    },
    sendOut: async (amount) => ({ txHash: (await rebalancePool({ chain, deployment, relayer: o.relayerWallet, sendOut: amount })).txHash }),
    collect: async (views, newOutside) => {
      const pool = await fetchPool(chain.provider, deployment);
      const wanted = new Set(views.map((v) => `${v.txHash}#${v.outputIndex}`));
      const collect = pool.payouts.filter((p) => wanted.has(`${p.utxo.input.txHash}#${p.utxo.input.outputIndex}`));
      if (collect.length !== views.length) throw new Error("A payout to collect is no longer at the pool address");
      return { txHash: (await rebalancePool({ chain, deployment, relayer: o.relayerWallet, collect, newOutside })).txHash };
    },
  };
}

export function wireRelayer(o: WireOptions): Relayer {
  const keeper = o.pool
    ? new PoolKeeper(poolPort(o), o.ledger, { fundChunk: o.pool.fundChunk, maxPayoutsPerPass: 10, ...(o.pool.minPayouts ? { minPayouts: o.pool.minPayouts } : {}) })
    : undefined;
  const deps: RelayerDeps = {
    now: () => Date.now(),
    listOrders: async () => {
      const { orders } = await fetchSettlement(o.chain.provider, o.deployment);
      return orders.map((x) => ({
        ref: { txHash: x.utxo.input.txHash, outputIndex: x.utxo.input.outputIndex },
        orderHash: x.order.orderHash,
        buyerIsKeyAddress: isKeyAddress(x.order.buyer),
        price: x.order.price,
        deadline: Number(x.order.deadline),
      }));
    },
    lookup: (hash) => o.book.get(hash),
    pay: async (order) => {
      const limits: PayLimits = {
        // never more than the buyer agreed to, and never more than the per-order cap
        maxAmount: usdToAtomic(order.amountUsd) < o.config.maxPerOrder ? usdToAtomic(order.amountUsd) : o.config.maxPerOrder,
        payTo: order.payTo,
      };
      // Throws a PayError, which says whether money may have left (maybePaid) and the tx if known.
      const r = await payX402(order.resource, o.evmPrivateKey, limits);
      return { txHash: r.txHash, response: typeof r.body === "string" ? r.body : JSON.stringify(r.body) };
    },
    release: (ref, baseTxHash) =>
      releaseOrder({ chain: o.chain, deployment: o.deployment, relayer: o.relayerWallet, order: ref, baseTxHash }),
    cancel: (ref) => cancelOrder({ chain: o.chain, deployment: o.deployment, relayer: o.relayerWallet, order: ref }),
    ledger: o.ledger,
    ...(keeper
      ? {
          fund: (price: bigint) => keeper.fund(price),
          afterPass: async () => {
            const r = await keeper.collect();
            if (r.collected > 0) o.log?.(`[relayer] collected ${r.collected} payout(s) into the pool: ${r.txHash}`);
          },
        }
      : {}),
    ...(o.log ? { log: o.log } : {}),
  };
  return new Relayer(deps, o.config);
}

/** Run `tick` every `intervalMs` until `signal` aborts. A tick that throws is logged, not fatal. */
export async function runLoop(relayer: Relayer, intervalMs: number, signal: AbortSignal, log: (l: string) => void) {
  while (!signal.aborted) {
    try {
      await relayer.tick();
    } catch (error) {
      log(`[relayer] tick failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((resolve) => {
      const t = setTimeout(resolve, intervalMs);
      signal.addEventListener("abort", () => (clearTimeout(t), resolve(undefined)), { once: true });
    });
  }
}

// Re-exported for callers that only need the type of a pass result.
export { orderHash };
