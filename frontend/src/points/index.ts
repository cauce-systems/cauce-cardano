// The one place that picks the points adapter. Screens import `pointsAdapter`
// from here and never a concrete implementation.
//
// The chain adapter needs the points policy (the settlement script hash) for
// the network the dashboard reads: VITE_POINTS_POLICY in .env.local, or the
// settlement hash in off-chain's preprod deployment record when reading
// preprod. Without one, the sample (golden rule 2: degrade, don't break).
//
// Koios sends no CORS headers, so a browser reads it through the dev and
// preview servers' relay (KOIOS_PROXY, vite.config.ts), like the pool does.
import preprodRecord from "cauce-cardano-off-chain/deployments/preprod.json";
import { chain } from "../env";
import { KOIOS_PROXY } from "../pool/chain";
import { createChainPoints } from "./chain";
import { createMockPoints } from "./mock";
import type { PointsAdapter } from "./types";

// The settlement script on preprod (README › Deployed scripts): its hash is
// also the points policy.
const preprodPolicy = (preprodRecord as { scripts?: { settlementHash?: string } }).scripts?.settlementHash ?? "";

function pick(): PointsAdapter {
  const fromEnv = (import.meta.env.VITE_POINTS_POLICY ?? "").trim();
  const policyId = fromEnv || (chain.label === "preprod" ? preprodPolicy : "");
  if (!/^[0-9a-f]{56}$/.test(policyId)) return createMockPoints({ delayMs: 300 });
  return createChainPoints({
    provider: chain.provider,
    policyId,
    koiosUrl: typeof window === "undefined" ? undefined : KOIOS_PROXY(window.location.origin, chain.network),
  });
}

export const pointsAdapter: PointsAdapter = pick();

export { rankHolders, shortAddress } from "./rank";
export * from "./types";
