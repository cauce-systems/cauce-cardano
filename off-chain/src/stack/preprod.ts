// The stack on preprod, on the Cauce instance that is already deployed there
// (off-chain/deployments/preprod.json, #16). Nothing is deployed: the relayer is
// the wallet in off-chain/.env.local, whose key hash is that file's `relayer`.
// What the stack adds are throwaway test wallets (the human owner, the agent,
// the provider) and the agent's wallet, launched once and remembered in
// off-chain/.stack/preprod.json (gitignored, mode 600, test keys only) so the
// next run reuses them.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { deserializeAddress, MeshWallet, output } from "@meshsdk/core";

import { type Chain, submitAndWait } from "../cauce-deploy.js";
import { fetchMandate, launchMandateWallet, type MandateWallet } from "../mandate-wallet-deploy.js";
import { DEMO_CAPS } from "../mandate-wallet.js";
import { createWalletFromEnv, loadEnv } from "../node.js";
import { cauceDeployment } from "../pool.js";
import { PREPROD_TIMING, type Provisioned, type StackOptions } from "./stack.js";

const ADA = 1_000_000n;

type Saved = {
  owner: string[];
  agent: string[];
  provider: string[];
  /** The agent's wallet, as `reviveMandate` reads it. */
  mandate?: unknown;
};

/** A mandate wallet as JSON: lovelace amounts as strings. */
export function serializeMandate(m: MandateWallet): string {
  return JSON.stringify(m, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
}

export function reviveMandate(text: string): MandateWallet {
  return JSON.parse(text, (_k, v) => (typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v)) as MandateWallet;
}

/** Whether the agent's wallet may pay this settlement script: a wallet launched before a redeploy may not. */
export function allowsSettlement(mandate: MandateWallet, settlementHash: string): boolean {
  return (mandate.allowed ?? []).some((c) => c.kind === "script" && c.hash === settlementHash);
}

function load(path: string): Saved {
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as Saved;
  return { owner: MeshWallet.brew() as string[], agent: MeshWallet.brew() as string[], provider: MeshWallet.brew() as string[] };
}

function save(path: string, saved: Saved): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(saved, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
}

export type PreprodOptions = Pick<StackOptions, "say"> & {
  /** The deployment record (default `deployments/preprod.json`). */
  deploymentFile?: string;
  /** Where the test wallets are remembered (default `.stack/preprod.json`). */
  stateFile?: string;
};

export async function provisionPreprod(o: PreprodOptions = {}): Promise<Provisioned> {
  const say = o.say ?? (() => {});
  // Preprod's nodes lag the clock by a block or more (22 s on average, up to 100 s): start every
  // transaction's validity well before "now", or the node sees it as not yet valid. And wait longer for blocks.
  process.env.CAUCE_VALIDITY_SLACK_MS ??= "150000";
  process.env.CAUCE_TX_WAIT_MS ??= "300000";
  const stateFile = o.stateFile ?? ".stack/preprod.json";

  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing environment: ${env.missing.join(", ")}`);
  if (env.env.network !== "preprod") throw new Error(`CARDANO_NETWORK is ${env.env.network}: this stack runs on preprod`);
  if (env.env.provider.kind === "yaci") throw new Error("A devnet is configured (INDEXER_URL): stop it, or use the devnet stack");

  const { wallet: relayerWallet, provider, network } = await createWalletFromEnv({ env: env.env });
  const chain: Chain = { provider, network };
  const params = JSON.parse(readFileSync(o.deploymentFile ?? "deployments/preprod.json", "utf8"));
  const deployment = cauceDeployment(params);
  if (deployment === null) throw new Error("No blueprint: run `just build` first");
  const mine = deserializeAddress(await relayerWallet.getChangeAddress()).pubKeyHash;
  if (mine !== deployment.relayer) {
    throw new Error(`The MNEMONIC in .env.local is key ${mine}, but the deployment's relayer is ${deployment.relayer}`);
  }
  say(`Preprod: Cauce is already deployed (settlement ${deployment.settlementAddress.slice(0, 24)}…); the relayer is the wallet in .env.local`);

  const saved = load(stateFile);
  const wallet = async (words: string[]) => {
    const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
    await w.init();
    return w;
  };
  const owner = await wallet(saved.owner);
  const agent = await wallet(saved.agent);
  const providerWallet = await wallet(saved.provider);
  save(stateFile, saved);

  // Top up the test wallets from the relayer wallet, in one transaction, only what they lack.
  const lovelaceAt = async (address: string) =>
    (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);
  const targets: [MeshWallet, string, bigint][] = [
    [owner, "owner", 160n * ADA], // the agent's wallet (100) and the transactions that launch it
    [agent, "agent", 30n * ADA], // fees and collateral for its spends
    [providerWallet, "provider", 20n * ADA], // the API provider: receives the tab's claims
  ];
  const parts = [];
  for (const [w, name, want] of targets) {
    const address = await w.getChangeAddress();
    const have = await lovelaceAt(address);
    // Top up only when a real amount is missing: an output under about 1 ADA is below the ledger's minimum.
    if (have + 5n * ADA < want) {
      say(`Funding the ${name} test wallet with ${(want - have) / ADA} ADA`);
      parts.push(output({ address, value: { lovelace: want - have } }));
    }
  }
  if (parts.length > 0) {
    await submitAndWait(chain, relayerWallet, parts);
    for (const [w, , want] of targets) {
      for (let i = 0; i < 90 && (await lovelaceAt(await w.getChangeAddress())) < want / 2n; i++) await new Promise((r) => setTimeout(r, 2_000));
    }
  }

  let mandate: MandateWallet;
  const remembered = saved.mandate ? reviveMandate(JSON.stringify(saved.mandate)) : undefined;
  if (remembered && !allowsSettlement(remembered, deployment.settlementHash)) {
    say("The agent's wallet from the last run only pays an older settlement script (Cauce was deployed again since): launching a new one");
  }
  if (remembered && allowsSettlement(remembered, deployment.settlementHash)) {
    mandate = remembered;
    await fetchMandate(provider, mandate); // throws if the wallet isn't there any more
    say("The agent's wallet from the last run is still there: reusing it");
  } else {
    say("Launching the agent's wallet on preprod (100 ADA, the demo caps, only this settlement contract allowed). This takes a few minutes");
    const launched = await launchMandateWallet({
      owner,
      agentAddress: await agent.getChangeAddress(),
      provider,
      network,
      networkId: 0,
      caps: DEMO_CAPS,
      settlementHash: deployment.settlementHash,
      fund: 100n * ADA,
    });
    mandate = launched.wallet;
    saved.mandate = JSON.parse(serializeMandate(mandate));
    save(stateFile, saved);
  }

  return { label: "preprod", provider, network, chain, deployment, mandate, owner, agent, relayerWallet, providerWallet, claimer: owner, timing: PREPROD_TIMING, ledgerFile: stateFile.replace(/[^/]*$/, "ledger-preprod.json") };
}
