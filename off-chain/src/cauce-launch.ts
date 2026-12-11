import { randomBytes } from "node:crypto";

import { deserializeAddress, type MeshWallet } from "@meshsdk/core";

import {
  type Chain,
  depositToPool,
  fetchPool,
  fetchSettlement,
  largestAdaOnly,
  launchCauce,
  lockOrder,
  NO_BLUEPRINT,
  refundOrder,
} from "./cauce-deploy.js";
import { orderLockLovelace } from "./mandate-wallet.js";
import { type CauceDeployment, cauceDeployment, type CauceParams } from "./pool.js";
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
  /** The deployer's payment key hash: Settings' administrator. A resume must use the same wallet. */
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
  /**
   * What a step is about to send, saved before it sends. A resume looks for
   * it on chain before sending again, so a transaction that landed late is
   * recorded instead of sent twice.
   */
  inflight?: {
    settings?: { txHash: string; settingsPolicy: string; settingsAddress: string };
    lock?: { orderHash: string; deadline: string };
    deposit?: { sharesBefore: string };
  };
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

export type Progress = (step: Step | "inflight", tx: string, record: DeploymentRecord) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The treasury: a key address on the deployment's network. `pool` pays
 * Cauce's fees to it; a wrong-network address would make every PayTreasury
 * fail.
 */
export function checkTreasury(treasury: string, networkId: 0 | 1): string {
  let parsed: ReturnType<typeof deserializeAddress>;
  try {
    parsed = deserializeAddress(treasury);
  } catch {
    throw new Error(`The treasury "${treasury}" is not a Cardano address`);
  }
  if (!parsed.pubKeyHash) throw new Error(`The treasury ${treasury} must be a key address, not a script`);
  const testnet = treasury.startsWith("addr_test1");
  if (testnet !== (networkId === 0)) {
    throw new Error(`The treasury ${treasury} is for ${testnet ? "a test network" : "mainnet"}, not this network`);
  }
  return treasury;
}

/**
 * Run every step still pending in `record`, saving through `progress`
 * before each send (what is about to go out) and after each one lands.
 * `relayer` is fixed into `pool` and `settlement` at launch: a record that
 * already has a different one is refused, and so is another deployer.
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
  /** How long to look for a transaction that may still land, on a resume. */
  landTimeoutMs?: number;
}): Promise<DeploymentRecord> {
  const { chain, deployer, networkId } = options;
  const settle = options.settle ?? (() => sleep(11_000));
  const landTimeoutMs = options.landTimeoutMs ?? 180_000;
  const record: DeploymentRecord = structuredClone(options.record);
  record.inflight ??= {};
  const inflight = record.inflight;
  if (record.relayer !== undefined && record.relayer !== options.relayer) {
    throw new Error(
      `This record was launched with relayer ${record.relayer}, not ${options.relayer}. ` +
        "The relayer is fixed into the scripts: archive the record to launch a new instance.",
    );
  }
  if (record.treasury !== undefined && record.treasury !== options.treasury) {
    throw new Error(`This record was launched with treasury ${record.treasury}, not ${options.treasury}.`);
  }
  checkTreasury(options.treasury, networkId);
  const admin = await paymentKeyHash(deployer);
  if (record.settingsAdmin !== undefined && record.settingsAdmin !== admin) {
    throw new Error(`This record was deployed by ${record.settingsAdmin}, not by this MNEMONIC (${admin}).`);
  }
  const save = () => options.progress("inflight", "", record);
  const done = (step: Step, txHash: string) => {
    record.txs[step] = txHash;
    options.progress(step, txHash, record);
  };

  // ---- Settings
  if (record.txs.settings === undefined) {
    if (inflight.settings === undefined) {
      const s = await deploySettings({
        wallet: deployer,
        provider: chain.provider,
        network: chain.network,
        networkId,
        settings: LAUNCH_SETTINGS,
        applyDelayMs: options.applyDelayMs,
      });
      inflight.settings = { txHash: s.txHash, settingsPolicy: s.settingsPolicy, settingsAddress: s.settingsAddress };
      record.settingsAdmin = s.adminKeyHash;
      save();
    }
    const s = inflight.settings;
    await waitForSettings(chain.provider, s.settingsPolicy, networkId, landTimeoutMs).catch((err: unknown) => {
      throw new Error(
        `Settings ${s.txHash} was sent but its UTxO hasn't appeared. Look it up in the explorer: if it ` +
          `never landed, delete inflight.settings from the record and run again. (${err instanceof Error ? err.message : err})`,
      );
    });
    record.networkId = networkId;
    record.settingsPolicy = s.settingsPolicy;
    record.settingsAddress = s.settingsAddress;
    record.settingsAdmin = admin;
    delete inflight.settings;
    done("settings", s.txHash);
    await settle();
  }

  // ---- share, pool and settlement. The seed is chosen and saved first: the
  // scripts follow from it, so a resume knows where to look.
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
    if (record.shareSeed === undefined) {
      const seed = await largestAdaOnly(deployer);
      record.shareSeed = { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex };
      record.relayer = options.relayer;
      record.treasury = options.treasury;
      const d = deploymentOf();
      record.scripts = {
        settlementHash: d.settlementHash,
        settlementAddress: d.settlementAddress,
        poolHash: d.poolHash,
        poolAddress: d.poolAddress,
        sharePolicy: d.sharePolicy,
      };
      save();
    }
    const d = deploymentOf();
    const landed = await poolLanded(chain, d, 0);
    if (landed) {
      done("launch", landed);
    } else {
      const seedUtxo = (await deployer.getUtxos()).find(
        (u) => u.input.txHash === record.shareSeed!.txHash && u.input.outputIndex === Number(record.shareSeed!.outputIndex),
      );
      if (!seedUtxo) {
        // Spent: either our launch, not indexed yet, or something else.
        const late = await poolLanded(chain, d, landTimeoutMs);
        if (!late) {
          throw new Error(
            `The share seed ${record.shareSeed.txHash}#${record.shareSeed.outputIndex} is spent but no pool appeared. ` +
              "Check the explorer; if no launch landed, archive the record and start over.",
          );
        }
        done("launch", late);
      } else {
        const { tx } = await launchCauce({
          chain,
          launcher: deployer,
          networkId,
          settingsPolicy: record.settingsPolicy!,
          relayer: options.relayer,
          treasury: options.treasury,
          d0: LAUNCH_D0,
          seedUtxo,
        });
        done("launch", tx.txHash);
      }
    }
    await settle();
  }
  const deployment = deploymentOf();

  // ---- settlement: lock an order. Its hash is saved first.
  if (record.txs.lock === undefined) {
    const find = async (orderHash: string) =>
      (await fetchSettlement(chain.provider, deployment)).orders.find((o) => o.order.orderHash === orderHash);
    let found = inflight.lock ? await find(inflight.lock.orderHash) : undefined;
    if (inflight.lock && !found) {
      const until = Date.now() + landTimeoutMs;
      while (!found && Date.now() < until) {
        await sleep(5_000);
        found = await find(inflight.lock.orderHash);
      }
    }
    if (found) {
      record.proofOrder = { ...found.utxo.input, deadline: found.order.deadline.toString() };
      delete inflight.lock;
      done("lock", found.utxo.input.txHash);
    } else {
      const order = {
        buyer: await deployer.getChangeAddress(),
        orderHash: randomBytes(32).toString("hex"),
        price: PROOF_PRICE,
        deadline: BigInt(Date.now() + PROOF_DEADLINE_MS),
      };
      inflight.lock = { orderHash: order.orderHash, deadline: order.deadline.toString() };
      save();
      const lovelace = orderLockLovelace(order.price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps);
      const locked = await lockOrder({ chain, deployment, buyer: deployer, order, lovelace });
      record.proofOrder = { ...locked.order, deadline: order.deadline.toString() };
      delete inflight.lock;
      done("lock", locked.txHash);
    }
    await settle();
  }

  // ---- settlement: refund it after its deadline.
  if (record.txs.refund === undefined) {
    const order = record.proofOrder;
    if (!order) throw new Error("The record has a lock but no proof order: archive it and start over");
    const ref = { txHash: order.txHash, outputIndex: order.outputIndex };
    const spentBy = async () => {
      const { orders } = await fetchSettlement(chain.provider, deployment);
      if (orders.some((o) => o.utxo.input.txHash === ref.txHash && o.utxo.input.outputIndex === ref.outputIndex)) return null;
      return (await spendingTx(chain, ref)) ?? "unknown";
    };
    // Refund needs the deadline behind the chain's tip, which lags the clock
    // (on preprod a block comes about every 20 s): start a while after it.
    const wait = Number(order.deadline) + (options.refundLagMs ?? REFUND_LAG_MS) - Date.now();
    if (wait > 0) await sleep(wait);
    for (let attempt = 1; ; attempt++) {
      const already = await spentBy();
      if (already !== null) {
        if (already === "unknown") {
          throw new Error(
            `The proof order ${ref.txHash}#${ref.outputIndex} was already spent, but the indexer doesn't say by which ` +
              "transaction. Find it in the explorer and put its hash in txs.refund.",
          );
        }
        done("refund", already);
        break;
      }
      try {
        const tx = await refundOrder({ chain, deployment, payer: deployer, order: ref });
        done("refund", tx.txHash);
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (attempt >= 6 || !/Too early|OutsideValidityInterval|validity|hasn't landed/i.test(message)) throw err;
        await sleep(20_000);
      }
    }
    await settle();
  }

  // ---- pool and share: deposit. The pool's shares are saved first; more
  // shares on a resume means the deposit landed.
  if (record.txs.deposit === undefined) {
    const pool = await fetchPool(chain.provider, deployment);
    if (inflight.deposit && pool.datum.shares > BigInt(inflight.deposit.sharesBefore)) {
      delete inflight.deposit;
      done("deposit", pool.utxo.input.txHash);
    } else {
      inflight.deposit = { sharesBefore: pool.datum.shares.toString() };
      save();
      const tx = await depositToPool({ chain, deployment, investor: deployer, lovelace: PROOF_DEPOSIT });
      delete inflight.deposit;
      done("deposit", tx.txHash);
    }
  }
  if (Object.keys(inflight).length === 0) {
    delete record.inflight;
    save();
  }
  return record;
}

/** The transaction that created the pool's UTxO, if the pool is there; polls up to `timeoutMs`. */
async function poolLanded(chain: Chain, deployment: CauceDeployment, timeoutMs: number): Promise<string | null> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const pool = await fetchPool(chain.provider, deployment);
      // The launch made the pool's first UTxO; a later step would have moved it.
      return pool.utxo.input.txHash;
    } catch {
      if (Date.now() >= until) return null;
      await sleep(5_000);
    }
  }
}

/** The hash of the transaction that spent `ref`, when the indexer says (Blockfrost's consumed_by_tx). */
async function spendingTx(chain: Chain, ref: { txHash: string; outputIndex: number }): Promise<string | null> {
  try {
    const utxos = (await chain.provider.get(`txs/${ref.txHash}/utxos`)) as {
      outputs?: { output_index: number; consumed_by_tx?: string | null }[];
    };
    return utxos.outputs?.find((o) => o.output_index === ref.outputIndex)?.consumed_by_tx ?? null;
  } catch {
    return null;
  }
}

/** The deployer's payment key hash. */
export async function paymentKeyHash(wallet: MeshWallet): Promise<string> {
  return deserializeAddress(await wallet.getChangeAddress()).pubKeyHash;
}
