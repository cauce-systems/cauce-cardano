// The one place that picks the points adapter. Screens import `pointsAdapter`
// from here and never a concrete implementation.
//
// The chain adapter needs the points policy (the settlement script hash) for
// the network the dashboard reads: VITE_POINTS_POLICY in .env.local, or the
// preprod deployment below when reading preprod through a public provider.
// Without one, the sample (golden rule 2: degrade, don't break).
import { chain } from "../env";
import { createChainPoints } from "./chain";
import { createMockPoints } from "./mock";
import type { PointsAdapter } from "./types";

// The settlement script on preprod (README › Deployed scripts). Its hash is
// also the points policy.
export const PREPROD_SETTLEMENT = {
  hash: "",
  address: "",
};

function pick(): PointsAdapter {
  const fromEnv = (import.meta.env.VITE_POINTS_POLICY ?? "").trim();
  const preprod = chain.label === "preprod" && PREPROD_SETTLEMENT.hash !== "";
  const policyId = fromEnv || (preprod ? PREPROD_SETTLEMENT.hash : "");
  if (!/^[0-9a-f]{56}$/.test(policyId)) return createMockPoints({ delayMs: 300 });
  return createChainPoints({
    provider: chain.provider,
    policyId,
    settlementAddress: policyId === PREPROD_SETTLEMENT.hash ? PREPROD_SETTLEMENT.address : undefined,
  });
}

export const pointsAdapter: PointsAdapter = pick();

export { rankHolders, shortAddress } from "./rank";
export * from "./types";
