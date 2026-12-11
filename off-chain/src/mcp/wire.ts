// Connects the MCP tools to the real world: the relayer over HTTP, the seller's
// 402 answer, the Settings on Cardano and the agent's mandate wallet.

import type { MeshWallet, NetworkInput } from "@meshsdk/core";
import { decodePaymentRequiredHeader } from "@x402/core/http";

import type { Chain } from "../cauce-deploy.js";
import { lockOrderFromMandate, type MandateWallet, openTabFromMandate } from "../mandate-wallet-deploy.js";
import type { ChainProvider } from "../node.js";
import type { CauceDeployment } from "../pool.js";
import { type OffchainOrder } from "../relayer/order.js";
import { fetchSettings } from "../settings-deploy.js";
import { agentVkeyOf } from "../voucher-sign.js";
import type { GatewayClient, McpContext, OrderStatus, RelayerClient, Requirement, TabsContext } from "./context.js";

/** The relayer's intake over HTTP (relayer/server.ts). */
export function relayerClient(baseUrl: string): RelayerClient {
  const url = (path: string) => new URL(path, baseUrl).toString();
  return {
    async register(order: OffchainOrder) {
      const res = await fetch(url("/orders"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(order),
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await res.json()) as { orderHash?: string; error?: string };
      if (!res.ok || !body.orderHash) throw new Error(body.error ?? `relayer answered HTTP ${res.status}`);
      return body.orderHash;
    },
    async status(orderHash: string): Promise<OrderStatus> {
      const res = await fetch(url(`/orders/${orderHash}`), { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`relayer answered HTTP ${res.status}`);
      return (await res.json()) as OrderStatus;
    },
  };
}

/** Ask a seller what it charges: an unpaid call that must answer 402 with x402 requirements. */
export async function requirementFromSeller(resource: string): Promise<Requirement> {
  const res = await fetch(resource, { signal: AbortSignal.timeout(10_000) });
  if (res.status !== 402) throw new Error(`the API answered HTTP ${res.status}, not 402 Payment Required`);
  const header = res.headers.get("PAYMENT-REQUIRED");
  if (!header) throw new Error("the 402 answer has no payment requirements");
  const first = decodePaymentRequiredHeader(header).accepts[0];
  if (!first) throw new Error("the 402 answer offers no way to pay");
  return {
    scheme: first.scheme,
    network: first.network,
    asset: first.asset,
    payTo: first.payTo,
    amountAtomic: BigInt(first.amount),
  };
}

export type McpWireOptions = {
  provider: ChainProvider;
  network: NetworkInput;
  deployment: CauceDeployment;
  /** The agent's mandate wallet and the key that spends it (the agent signs; the wallet's caps bind it). */
  mandate: MandateWallet;
  agent: MeshWallet;
  /** The key address refunds go to: the wallet owner's. */
  buyerAddress: string;
};

/** The parts of the context that need a chain; the caller adds catalog, quotes, relayer and config. */
export function chainParts(o: McpWireOptions): Pick<McpContext, "settings" | "lock" | "requirementFor" | "buyerAddress"> {
  return {
    settings: async () => (await fetchSettings(o.provider, o.deployment.settingsPolicy, o.deployment.networkId)).settings,
    requirementFor: requirementFromSeller,
    buyerAddress: o.buyerAddress,
    lock: async (order, lovelace) => {
      const done = await lockOrderFromMandate({
        wallet: o.mandate,
        agent: o.agent,
        provider: o.provider,
        network: o.network,
        settlementAddress: o.deployment.settlementAddress,
        order,
        lovelace,
        // The lock only has to land soon: a short window also fits a devnet's short time horizon.
        window: { ttlMs: 120_000 },
      });
      return { txHash: done.landedTxHash };
    },
  };
}

export type { Chain };

/** The gateway over HTTP: its routes (GET /routes) and calls (GET /g/<route>/<path>). */
export function gatewayClient(baseUrl: string): GatewayClient {
  return {
    async route(id) {
      const res = await fetch(new URL("/routes", baseUrl), { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`gateway answered HTTP ${res.status}`);
      const { routes } = (await res.json()) as { routes: { id: string; priceLovelace: string; payee: string }[] };
      const found = routes.find((r) => r.id === id);
      return found ? { id: found.id, priceLovelace: BigInt(found.priceLovelace), payee: found.payee } : undefined;
    },
    async call(routeId, path, query, headers) {
      const url = new URL(`/g/${routeId}${path ? `/${path}` : ""}`, baseUrl);
      for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
      return { status: res.status, text: await res.text() };
    },
  };
}

/** The agent's tabs: opened from its wallet (caps apply), called through the gateway, vouchers signed with `agentSeed`. */
export function tabsContext(
  o: McpWireOptions & { gatewayUrl: string; agentSeed: string; limits?: Partial<TabsContext["limits"]> },
): TabsContext {
  return {
    gateway: gatewayClient(o.gatewayUrl),
    settlementHash: o.deployment.settlementHash,
    agentSeed: o.agentSeed,
    limits: { minBalance: 2_000_000n, maxBalance: 50_000_000n, minHours: 3, maxHours: 48, defaultHours: 6, ...o.limits },
    open: async (p) => {
      const done = await openTabFromMandate({
        wallet: o.mandate,
        agent: o.agent,
        provider: o.provider,
        network: o.network,
        deployment: o.deployment,
        owner: o.buyerAddress,
        agentVkey: agentVkeyOf(o.agentSeed),
        payee: p.payee,
        balance: p.balance,
        expiry: p.expiry,
        window: { ttlMs: 120_000 },
      });
      return { tabId: done.tabId };
    },
  };
}
