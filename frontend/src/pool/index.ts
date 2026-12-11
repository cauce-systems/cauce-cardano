// The one place that picks the pool adapter. Screens import `poolAdapter` from
// here and never a concrete implementation.
//
// The chain adapter when the chain the dashboard reads (config.ts) has a pool
// deployment recorded by off-chain/ and the bundled blueprint still builds
// it (deployment.ts). Otherwise the sample pool, so the screen degrades
// instead of breaking (golden rule 2). `?mockBusy=2` in the URL makes the
// sample pool's next two submissions lose the race for the pool UTxO, to see
// the retry and the Notice.
import preprodRecord from "cauce-cardano-off-chain/deployments/preprod.json";
import { chain } from "../env";
import { cardanoscanTx, createChainPool, createMeshProvider, KOIOS_PROXY } from "./chain";
import { type DeploymentRecord, resolvePoolDeployment } from "./deployment";
import { createMockPool } from "./mock";
import type { PoolAdapter } from "./types";

function mockBusyFromUrl(): number {
  if (typeof window === "undefined") return 0;
  const n = Number(new URLSearchParams(window.location.search).get("mockBusy") ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

const resolved = resolvePoolDeployment(chain, { preprod: preprodRecord as DeploymentRecord });

// Why the screen shows sample data, when it does (for the console and tests).
export const poolFallbackReason: string | undefined = "reason" in resolved ? resolved.reason : undefined;

export const poolAdapter: PoolAdapter =
  "deployment" in resolved
    ? createChainPool({
        deployment: resolved.deployment,
        provider: createMeshProvider(
          chain.provider,
          chain.network,
          typeof window === "undefined" ? undefined : KOIOS_PROXY(window.location.origin, chain.network),
        ),
        network: chain.network,
        explorerUrl: (txHash) => cardanoscanTx(chain.network, txHash),
      })
    : createMockPool({ busy: mockBusyFromUrl(), buildMs: 900 });

// Known before the first read, so the app offers the sample wallet only for
// sample data.
export const poolSource: "sample" | "chain" = "deployment" in resolved ? "chain" : "sample";

if (poolFallbackReason && typeof window !== "undefined") {
  console.info(`Pool: sample data. ${poolFallbackReason}`);
}

export * from "./amounts";
export * from "./errors";
export * from "./math";
export * from "./retry";
export type * from "./types";
