// What the tools need from the outside. Everything that touches a network or a
// chain comes in through here, so the tools are tested without either.

import type { CauceSettings } from "../settings.js";
import type { OrderDatum } from "../mandate-wallet.js";
import type { OffchainOrder } from "../relayer/order.js";
import type { Api } from "./catalog.js";
import type { QuoteStore } from "./quotes.js";

/** What an x402 seller asked for in its 402 answer. */
export type Requirement = {
  scheme: string;
  network: string;
  asset: string;
  payTo: string;
  /** USDC atomic units. */
  amountAtomic: bigint;
};

/** The relayer's view of one order (GET /orders/:hash). */
export type OrderStatus = {
  registered: boolean;
  entry: null | {
    state: "paying" | "paid" | "released" | "cancelled" | "failed" | "lost";
    baseTxHash?: string;
    cardanoTxHash?: string;
    response?: string;
    note?: string;
  };
};

export interface RelayerClient {
  /** Tell the relayer about an order before it is locked. Returns its `order_hash`. */
  register(order: OffchainOrder): Promise<string>;
  status(orderHash: string): Promise<OrderStatus>;
}

export type McpContext = {
  catalog: Api[];
  quotes: QuoteStore;
  relayer: RelayerClient;
  /** The live Settings: fees and the cap on an order's price. */
  settings(): Promise<CauceSettings>;
  /** Ask the seller what it charges, without paying. */
  requirementFor(resource: string): Promise<Requirement>;
  /** Lock the order from the agent's mandate wallet. Resolves once the lock has landed. */
  lock(order: OrderDatum, lovelace: bigint): Promise<{ txHash: string }>;
  /** The address refunds go to: the mandate wallet's key-address owner. */
  buyerAddress: string;
  now(): number;
  config: {
    /** Lovelace per US dollar: the one fixed price source (see pricing.ts). */
    lovelacePerUsd: bigint;
    minPriceLovelace: bigint;
    quoteTtlMs: number;
    /** How long the relayer has to pay and release before the buyer can refund. */
    orderTtlMs: number;
    /** How long `buy` waits for the relayer before it answers "pending". */
    waitMs: number;
    pollMs: number;
  };
};
