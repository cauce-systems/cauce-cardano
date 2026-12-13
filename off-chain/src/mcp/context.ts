// What the tools need from the outside. Everything that touches a network or a
// chain comes in through here, so the tools are tested without either.

import type { CauceSettings } from "../settings.js";
import type { OrderDatum } from "../mandate-wallet.js";
import type { OffchainOrder } from "../relayer/order.js";
import type { Api } from "./catalog.js";
import type { NetworkContext } from "./network.js";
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

/** What the gateway says about one route (GET /routes). */
export type GatewayRoute = { id: string; priceLovelace: bigint; payee: string };

export interface GatewayClient {
  route(id: string): Promise<GatewayRoute | undefined>;
  /** One call through the gateway: `/g/<route>/<path>?<query>` with the tab headers. */
  call(routeId: string, path: string, query: Record<string, string>, headers: Record<string, string>): Promise<{ status: number; text: string }>;
}

/** The agent's prepaid tabs (#21): the gateway to call through and how to open one from the agent's wallet. */
export type TabsContext = {
  gateway: GatewayClient;
  /** Open a tab from the agent's wallet. Resolves once it has landed. The wallet's caps bind it. */
  open(p: { payee: string; balance: bigint; expiry: bigint }): Promise<{ tabId: { txHash: string; outputIndex: number } }>;
  /** The settlement script hash and the agent's voucher seed: what a voucher is signed over and with. */
  settlementHash: string;
  agentSeed: string;
  limits: { minBalance: bigint; maxBalance: bigint; minHours: number; maxHours: number; defaultHours: number };
};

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
  /** Live units left of a store's product, for search. Omit and search shows the stock the catalog was imported with. */
  stockOf?(storeId: string, sku: string): number;
  /** Bring a product's stock up to date before it is quoted (a WooCommerce shop's live count). Never throws. */
  refreshStock?(storeId: string, sku: string): Promise<void>;
  /** Prepaid tabs, for APIs the provider also sells through the gateway. Omit to serve orders only. */
  tabs?: TabsContext;
  /** The agent network (bounties between agents). Omit to serve without it. */
  network?: NetworkContext;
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
