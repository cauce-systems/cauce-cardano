import { randomBytes } from "node:crypto";

import { deserializeAddress, type MeshWallet } from "@meshsdk/core";

import {
  type Chain,
  depositToPool,
  launchCauce,
  lockOrder,
  NO_BLUEPRINT,
  refundOrder,
  type TxResult,
} from "./cauce-deploy.js";
import { orderLockLovelace } from "./mandate-wallet.js";
import { cauceDeployment, type CauceParams } from "./pool.js";
import { deploySettings, waitForSettings } from "./settings-deploy.js";
import { LAUNCH_SETTINGS } from "./settings.js";

// Deploying one Cauce instance end to end (#16): Settings, then share, pool
// and settlement, then one real transaction through each validator. Every
// step is written to a record as soon as it lands, so a run that stops half
// way resumes where it stopped instead of launching a second instance.
//
// The record's first fields are the `CauceParams`, the same JSON the relayer
// reads from RELAYER_CONFIG (src/relayer/cli.ts): the record file is that
// config.

const ADA = 1_000_000n;

/** What the pool starts with; the deployer gets this many shares. */
export const LAUNCH_D0 = 10n * ADA;
/** The proof deposit into the pool. */
export const PROOF_DEPOSIT = 5n * ADA;
/** The proof order's price: what the relayer would pay outside Cardano. */
export const PROOF_PRICE = 2n * ADA;
/** The proof order expires right away, so it can be refunded. */
export const PROOF_DEADLINE_MS = 5_000;
/** How long after the proof order's deadline the refund starts. */
export const REFUND_LAG_MS = 60_000;

export type Step = "settings" | "launch" | "lock" | "refund" | "deposit";
export const STEPS: Step[] = ["settings", "launch", "lock", "refund", "deposit"];

/** Which validator each step runs, for the README. */
export const STEP_PROVES: Record<Step, string> = {
  settings: "Settings: mint the NFT and lock the launch values",
  launch: "share: mint the pool NFT and the first shares; pool: first state",
  lock: "settlement: an order locked (paid in)",
  refund: "settlement: the order spent by Refund after its deadline",
  deposit: "pool: spent by Deposit; share: minted for the deposit",
};

export type DeploymentRecord = Partial<CauceParams> & {
  network: string;
  settingsAddress?: string;
  settingsAdmin?: string;
  scripts?: {
    settlementHash: string;
    settlementAddress: string;
    poolHash: string;
    poolAddress: string;
    sharePolicy: string;
  };
  /** The proof order, kept between `lock` and `refund`. */
  proofOrder?: { txHash: string; outputIndex: number; deadline: string };
  txs: Partial<Record<Step, string>>;
};

export function emptyRecord(network: string): DeploymentRecord {
  return { network, txs: {} };
}

/** The steps still to run, in order. */
export function pendingSteps(record: DeploymentRecord): Step[] {
  return STEPS.filter((s) => record.txs[s] === undefined);
}

const HEX56 = /^[0-9a-f]{56}$/;

/** A relayer key hash: 28 bytes of lowercase hex. */
export function parseKeyHash(raw: string | undefined, name: string): string {
  const value = (raw ?? "").trim().toLowerCase();
  if (!HEX56.test(value)) {
    throw new Error(`${name} must be a payment key hash: 56 hex characters, got "${raw ?? ""}"`);
  }
  return value;
}

/**
 * Check a record against the blueprint: rebuild every script from its
 * parameters and compare. Catches a hand edit, or a blueprint that changed
 * since the deploy (then the addresses in the README would be wrong).
 * Returns the problems, empty when the record holds.
 */
export function checkRecord(record: DeploymentRecord): string[] {
  const { networkId, settingsPolicy, shareSeed, relayer, treasury, scripts } = record;
  if (networkId === undefined || !settingsPolicy || !shareSeed || !relayer || !treasury || !scripts) {
    return ["The record has no launched instance yet"];
  }
  const d = cauceDeployment({ networkId, settingsPolicy, shareSeed, relayer, treasury });
  if (d === null) return [NO_BLUEPRINT];
  const problems: string[] = [];
  const expect: Array<[keyof NonNullable<DeploymentRecord["scripts"]>, string]> = [
    ["settlementHash", d.settlementHash],
    ["settlementAddress", d.settlementAddress],
    ["poolHash", d.poolHash],
    ["poolAddress", d.poolAddress],
    ["sharePolicy", d.sharePolicy],
  ];
  for (const [key, value] of expect) {
    if (scripts[key] !== value) problems.push(`${key}: the record says ${scripts[key]}, the blueprint gives ${value}`);
  }
  return problems;
}

/** The README's "Deployed scripts" table, with explorer links. */
export function readmeTable(record: DeploymentRecord, explorer: (kind: "address" | "tokenPolicy" | "transaction", id: string) => string): string {
  const s = record.scripts;
  if (!s || !record.settingsPolicy) throw new Error("Nothing deployed yet");
  const link = (kind: "address" | "tokenPolicy" | "transaction", id: string) => `[\`${id}\`](${explorer(kind, id)})`;
  const rows = [
    "| Script | Purpose | Address or policy ID |",
    "|---|---|---|",
    `| \`settlement\` | Orders and tabs | ${link("address", s.settlementAddress)} (script hash \`${s.settlementHash}\`) |`,
    `| \`pool\` | Pool state and Cardano balance | ${link("address", s.poolAddress)} (script hash \`${s.poolHash}\`) |`,
    `| \`share\` | Pool NFT and share tokens (policy ID) | ${link("tokenPolicy", s.sharePolicy)} |`,
    `| Settings instance | Fees and caps (\`settings_policy\`) | ${link("tokenPolicy", record.settingsPolicy)} |`,
  ];
  const txs = [
    "",
    "| Transaction | What it proves | Tx |",
    "|---|---|---|",
    ...STEPS.filter((st) => record.txs[st]).map(
      (st) => `| ${st} | ${STEP_PROVES[st]} | ${link("transaction", record.txs[st]!)} |`,
    ),
  ];
  return [...rows, ...txs].join("\n");
}

export type Progress = (step: Step, tx: string, record: DeploymentRecord) => void;

/**
 * Run every step still pending in `record`, saving through `progress` after
 * each one lands. `relayer` is fixed into `pool` and `settlement` at launch:
 * a record that already has a different one is refused.
 */
export async function deployCauce(options: {
  chain: Chain;
  deployer: MeshWallet;
  networkId: 0 | 1;
  relayer: string;
  treasury: string;
  record: DeploymentRecord;
  applyDelayMs?: number;
  progress: Progress;
  /** Waits for the wallet's UTxO cache between steps (10 s). Tests may shorten it. */
  settle?: () => Promise<void>;
  /** Overrides REFUND_LAG_MS (a devnet makes a block every second). */
  refundLagMs?: number;
}): Promise<DeploymentRecord> {
  const { chain, deployer, networkId } = options;
  const settle = options.settle ?? (() => new Promise((r) => setTimeout(r, 11_000)));
  const record: DeploymentRecord = { ...options.record, txs: { ...options.record.txs } };
  if (record.relayer !== undefined && record.relayer !== options.relayer) {
    throw new Error(
      `This record was launched with relayer ${record.relayer}, not ${options.relayer}. ` +
        "The relayer is fixed into the scripts: archive the record to launch a new instance.",
    );
  }
  if (record.treasury !== undefined && record.treasury !== options.treasury) {
    throw new Error(`This record was launched with treasury ${record.treasury}, not ${options.treasury}.`);
  }
  const done = (step: Step, tx: TxResult | { txHash: string }) => {
    record.txs[step] = tx.txHash;
    options.progress(step, tx.txHash, record);
  };

  if (record.txs.settings === undefined) {
    const s = await deploySettings({
      wallet: deployer,
      provider: chain.provider,
      network: chain.network,
      networkId,
      settings: LAUNCH_SETTINGS,
      applyDelayMs: options.applyDelayMs,
    });
    await waitForSettings(chain.provider, s.settingsPolicy, networkId);
    record.networkId = networkId;
    record.settingsPolicy = s.settingsPolicy;
    record.settingsAddress = s.settingsAddress;
    record.settingsAdmin = s.adminKeyHash;
    done("settings", s);
    await settle();
  }

  const deploymentOf = () => {
    const d = cauceDeployment({
      networkId,
      settingsPolicy: record.settingsPolicy!,
      shareSeed: record.shareSeed!,
      relayer: options.relayer,
      treasury: options.treasury,
    });
    if (d === null) throw new Error(NO_BLUEPRINT);
    return d;
  };

  if (record.txs.launch === undefined) {
    const { deployment, tx } = await launchCauce({
      chain,
      launcher: deployer,
      networkId,
      settingsPolicy: record.settingsPolicy!,
      relayer: options.relayer,
      treasury: options.treasury,
      d0: LAUNCH_D0,
    });
    record.shareSeed = { txHash: deployment.shareSeed.txHash, outputIndex: Number(deployment.shareSeed.outputIndex) };
    record.relayer = options.relayer;
    record.treasury = options.treasury;
    record.scripts = {
      settlementHash: deployment.settlementHash,
      settlementAddress: deployment.settlementAddress,
      poolHash: deployment.poolHash,
      poolAddress: deployment.poolAddress,
      sharePolicy: deployment.sharePolicy,
    };
    done("launch", tx);
    await settle();
  }
  const deployment = deploymentOf();

  if (record.txs.lock === undefined) {
    const order = {
      buyer: await deployer.getChangeAddress(),
      orderHash: randomBytes(32).toString("hex"),
      price: PROOF_PRICE,
      deadline: BigInt(Date.now() + PROOF_DEADLINE_MS),
    };
    const lovelace = orderLockLovelace(order.price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps);
    const locked = await lockOrder({ chain, deployment, buyer: deployer, order, lovelace });
    record.proofOrder = { ...locked.order, deadline: order.deadline.toString() };
    done("lock", locked);
    await settle();
  }

  if (record.txs.refund === undefined) {
    const order = record.proofOrder;
    if (!order) throw new Error("The record has a lock but no proof order: archive it and start over");
    // Refund needs the deadline behind the chain's tip, which lags the clock
    // (on preprod a block comes about every 20 s): start a minute after it.
    const wait = Number(order.deadline) + (options.refundLagMs ?? REFUND_LAG_MS) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    for (let attempt = 1; ; attempt++) {
      try {
        const tx = await refundOrder({ chain, deployment, payer: deployer, order });
        done("refund", tx);
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (attempt >= 6 || !/Too early|OutsideValidityInterval|validity/i.test(message)) throw err;
        await new Promise((r) => setTimeout(r, 20_000));
      }
    }
    await settle();
  }

  if (record.txs.deposit === undefined) {
    const tx = await depositToPool({ chain, deployment, investor: deployer, lovelace: PROOF_DEPOSIT });
    done("deposit", tx);
  }
  return record;
}

/** The deployer's payment key hash. */
export async function paymentKeyHash(wallet: MeshWallet): Promise<string> {
  return deserializeAddress(await wallet.getChangeAddress()).pubKeyHash;
}
