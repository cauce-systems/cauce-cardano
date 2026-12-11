// Connects the gateway to the real world: tabs and claims on Cardano, the
// provider's API over HTTP.

import type { MeshWallet } from "@meshsdk/core";
import { Hono } from "hono";

import { type Chain, claimTab, fetchSettlement } from "../cauce-deploy.js";
import type { CauceDeployment } from "../pool.js";
import { fetchSettings } from "../settings-deploy.js";
import { settingsAddress } from "../settings.js";
import { Gateway, type GatewayConfig, type TabView } from "./gateway.js";
import type { TabStore } from "./store.js";

/** How long the provider's API has to answer. */
export const UPSTREAM_TIMEOUT_MS = 15_000;

/** The spec's claim batching (spec/settlement.md › Claim batching), as defaults. */
export const BATCHING = {
  claimThreshold: 5_000_000n,
  claimEarlyMs: 60 * 60_000,
  feeEnvelope: 1_500_000n,
  minExpiryMs: 2 * 60 * 60_000,
} as const;

export type WireGatewayOptions = {
  chain: Chain;
  deployment: CauceDeployment;
  /** Pays the fee of each claim. Anyone may submit a claim: the payee is paid whoever does. */
  claimer: MeshWallet;
  store: TabStore;
  routes: GatewayConfig["routes"];
  config?: Partial<Omit<GatewayConfig, "routes">>;
  log?: (line: string) => void;
};

const idOf = (tabId: { txHash: string; outputIndex: number | bigint }) => `${tabId.txHash}#${tabId.outputIndex}`;

export function wireGateway(o: WireGatewayOptions): Gateway {
  const { provider } = o.chain;
  return new Gateway(
    {
      now: () => Date.now(),
      settlementHash: o.deployment.settlementHash,
      poolAddress: o.deployment.poolAddress,
      cauceFeeBps: async () => (await fetchSettings(provider, o.deployment.settingsPolicy, o.deployment.networkId)).settings.cauceFeeBps,
      lookupTab: async (tabId): Promise<TabView | undefined> => {
        const { tabs } = await fetchSettlement(provider, o.deployment);
        const found = tabs.find((t) => idOf(t.tab.tabId) === tabId);
        if (!found) return undefined;
        return {
          tab: found.tab,
          lovelace: found.lovelace,
          ref: { txHash: found.utxo.input.txHash, outputIndex: found.utxo.input.outputIndex },
        };
      },
      forward: (req) => fetch(req, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }),
      claim: async (view, amount, signature) => {
        const done = await claimTab({ chain: o.chain, deployment: o.deployment, payer: o.claimer, tab: view.ref, amount, signature });
        return { txHash: done.txHash };
      },
      store: o.store,
      chainInfo: {
        networkId: o.deployment.networkId,
        settlementAddress: o.deployment.settlementAddress,
        settlementHash: o.deployment.settlementHash,
        settingsAddress: settingsAddress(o.deployment.settingsPolicy, o.deployment.networkId),
        settingsPolicy: o.deployment.settingsPolicy,
      },
      ...(o.log ? { log: o.log } : {}),
    },
    { routes: o.routes, ...BATCHING, ...o.config },
  );
}

/** The HTTP app: every request goes to the gateway. */
export function createGatewayApp(gateway: Gateway): Hono {
  return new Hono().all("*", (c) => gateway.handle(c.req.raw));
}

/** Claim what is due every `intervalMs` until `signal` aborts. A failed pass is logged, not fatal. */
export async function runClaimLoop(gateway: Gateway, intervalMs: number, signal: AbortSignal, log: (l: string) => void) {
  while (!signal.aborted) {
    try {
      for (const r of await gateway.claimDue()) log(`[gateway] ${r.tabId} ${r.outcome}`);
    } catch (error) {
      log(`[gateway] claim pass failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((resolve) => {
      const t = setTimeout(resolve, intervalMs);
      signal.addEventListener("abort", () => (clearTimeout(t), resolve(undefined)), { once: true });
    });
  }
}
