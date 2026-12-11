// Which pool, if any, the dashboard can use on the chain it reads. Pure, so it
// is unit-tested; index.ts calls it once with the committed records.
//
// The deployment record (off-chain/deployments/<network>.json, written by
// `just -f off-chain/Justfile deploy-cauce`, #16) names the parameters every
// script was built from. The scripts themselves are rebuilt here from the
// blueprint the off-chain library bundles (golden rule 1), and must hash to
// what the record says was deployed. Anything missing or different falls back
// to the sample pool instead of breaking the screen (golden rule 2).
import { type CauceDeployment, type CauceParams, cauceDeployment } from "cauce-cardano-off-chain";
import type { ChainConfig, Network } from "../config";

// The fields of a deployment record the dashboard reads.
export interface DeploymentRecord {
  network: string;
  networkId: number;
  settingsPolicy: string;
  shareSeed: { txHash: string; outputIndex: number };
  relayer: string;
  treasury: string;
  scripts?: { poolHash?: string; poolAddress?: string; sharePolicy?: string };
}

export type PoolDeployment = { deployment: CauceDeployment } | { reason: string };

export function resolvePoolDeployment(
  chain: Pick<ChainConfig, "network" | "label">,
  records: Partial<Record<Network, DeploymentRecord>>,
  build: (params: CauceParams) => CauceDeployment | null = cauceDeployment,
): PoolDeployment {
  if (chain.label === "devnet") {
    return { reason: "No pool is recorded for the local devnet." };
  }
  const record = records[chain.network];
  if (!record?.scripts?.poolAddress || !record.scripts.poolHash || !record.scripts.sharePolicy) {
    return { reason: `No pool is deployed on ${chain.network}.` };
  }
  if (record.network !== chain.network || (record.networkId !== 0 && record.networkId !== 1)) {
    return { reason: `The pool record is for ${record.network}, not ${chain.network}.` };
  }
  const deployment = build({
    networkId: record.networkId,
    settingsPolicy: record.settingsPolicy,
    shareSeed: record.shareSeed,
    relayer: record.relayer,
    treasury: record.treasury,
  });
  if (deployment === null) {
    return { reason: "The off-chain library was built without a blueprint (build on-chain/ first)." };
  }
  const { poolHash, poolAddress, sharePolicy } = record.scripts;
  if (deployment.poolHash !== poolHash || deployment.poolAddress !== poolAddress || deployment.sharePolicy !== sharePolicy) {
    return {
      reason: `The bundled blueprint no longer builds the pool deployed on ${chain.network}: the validators changed since.`,
    };
  }
  return { deployment };
}
