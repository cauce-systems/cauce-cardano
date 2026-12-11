import { type LeaderboardEntry, POINTS_MIN_PRICE, POINTS_OUTPUT_LOVELACE, pointsUnit, rankHolders } from "./points.js";
import {
  deserializeAddress,
  type MeshWallet,
  type NetworkInput,
  type PartEntry,
  resolveTxHash,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";

import { txWaitMs } from "./wait.js";
import { inlineOnly, type TxStats } from "./mandate-wallet-deploy.js";
import { lovelaceOf, type OrderDatum } from "./mandate-wallet.js";
import type { ChainProvider, ProviderConfig } from "./node.js";
import {
  type CauceDeployment,
  type CauceParams,
  cauceDeployment,
  depositParts,
  launchPoolParts,
  MAX_PAYOUTS_PER_REBALANCE,
  payTreasuryParts,
  type PoolPayout,
  type PoolState,
  readPool,
  rebalanceParts,
  redeemParts,
} from "./pool.js";
import { fetchSettings as fetchSettingsRaw } from "./settings-deploy.js";
import {
  cancelParts,
  claimParts,
  closeParts,
  lockParts,
  openTabParts,
  type OrderUtxo,
  readSettlementUtxos,
  refundParts,
  releaseParts,
  type TabUtxo,
} from "./settlement.js";
import { verifyVoucher } from "./voucher-sign.js";

// Submitting the settlement and pool transactions (Node). Each function reads
// what it spends fresh from the chain, builds with src/settlement.ts or
// src/pool.ts, has `payer` sign and pay the fee, and returns once the
// transaction has landed. The chain comes from the caller (the .env seam,
// src/node.ts).

/** Where to submit and who pays: the payer signs, pays the fee and gets the change. */
export type Chain = { provider: ChainProvider; network: NetworkInput };

export type TxResult = TxStats & { inputs: { txHash: string; outputIndex: number }[] };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Thrown when there is no blueprint to build the scripts from. */
export const NO_BLUEPRINT =
  "No blueprint was bundled into this build. Build the on-chain component (its `just build` " +
  "writes ../blueprint/plutus.json), then run the off-chain `just build`.";

/** Thrown when another transaction spent one of ours first: nothing of ours landed. */
export class BusyError extends Error {}

/**
 * Build, sign with the payer, submit, and wait until every input of the
 * transaction is spent. A transaction lands whole or not at all, so when all
 * of them are gone ours landed; when one is gone (say the pool UTxO, taken by
 * someone else's deposit) and the payer's own inputs stay, another transaction
 * won the race and ours never will: `BusyError`. Waiting on inputs instead of
 * the hash: on the yano devnet a transaction can be filed under another id
 * than the hash we submitted (see `waitForWalletMove`).
 */
export async function submitAndWait(
  chain: Chain,
  payer: MeshWallet,
  parts: PartEntry[],
  timeoutMs = txWaitMs(),
): Promise<TxResult> {
  const builder = new TxBuilder({ network: chain.network, provider: chain.provider });
  const built = await builder.build(parts, { payer });
  await built.sign();
  await built.submit().catch((error: unknown) => {
    const cause = (error as { cause?: unknown }).cause;
    const reason = cause instanceof Error ? cause.message : JSON.stringify(cause ?? "");
    throw new Error(`${(error as Error).message} Ledger: ${reason}`, { cause: error });
  });
  const signed = built.signedTx;
  if (!signed) throw new Error("The transaction is missing a signature");
  const deadline = Date.now() + timeoutMs;
  const addresses = [...new Set(built.inputs.map((i) => i.address))];
  let partlySince: number | undefined;
  for (;;) {
    const answers = await Promise.all(addresses.map((a) => chain.provider.fetchAddressUTxOs(a).catch(() => null)));
    if (answers.every((a) => a !== null)) {
      const live = (answers as UTxO[][]).flat();
      const left = built.inputs.filter((i) => live.some((u) => u.input.txHash === i.txHash && u.input.outputIndex === i.outputIndex));
      if (left.length === 0) break;
      if (left.length < built.inputs.length) {
        partlySince ??= Date.now();
        // Indexers show a block's spends together; give them a few seconds anyway. On preprod each
        // address can lag the others by much longer, so the patience grows with the wait we allow
        // (a third of it, at least 20 s), and before giving up we ask the chain whether OUR
        // transaction is there: the inputs' view is the thing that lags.
        if (Date.now() - partlySince > Math.max(20_000, Math.floor(timeoutMs / 3))) {
          const ours = await chain.provider.fetchTxInfo(built.txHash).then(
            () => true,
            () => false,
          );
          if (ours) break;
          const taken = built.inputs.find((i) => !left.includes(i));
          throw new BusyError(
            `Another transaction spent ${taken?.txHash}#${taken?.outputIndex} first, so ${built.txHash} never landed: retry`,
          );
        }
      }
    }
    if (Date.now() > deadline) throw new Error(`Submitted ${built.txHash}, but it hasn't landed after ${timeoutMs / 1000} s`);
    await sleep(1_000);
  }
  return {
    txHash: built.txHash,
    signedHash: resolveTxHash(signed),
    size: signed.length / 2,
    fee: built.fee,
    exUnits: built.exUnits,
    redeemers: built.redeemers.length,
    inputs: built.inputs.map((i) => ({ txHash: i.txHash, outputIndex: i.outputIndex })),
  };
}

function keyHashOf(address: string): string {
  const hash = deserializeAddress(address).pubKeyHash;
  if (!hash) throw new Error(`${address} is not a key address`);
  return hash;
}

/** The payer's largest ADA-only UTxO. */
export async function largestAdaOnly(wallet: MeshWallet): Promise<UTxO> {
  const utxo = (await wallet.getUtxos())
    .filter((u) => u.output.amount.length === 1)
    .sort((a, b) => (lovelaceOf(b) > lovelaceOf(a) ? 1 : -1))[0];
  if (!utxo) throw new Error("The wallet has no ADA-only UTxO: fund it first");
  return utxo;
}

// ------------------------------------------------------------ reading

/**
 * Our Settings instance, its UTxO cleaned of the `dataHash` Yaci Store
 * reports for inline datums (see `inlineOnly`), so MeshJS accepts it as a
 * reference input.
 */
async function fetchSettings(provider: ChainProvider, settingsPolicy: string, networkId: 0 | 1) {
  const read = await fetchSettingsRaw(provider, settingsPolicy, networkId);
  return { ...read, utxo: inlineOnly(read.utxo) };
}

/** The orders, tabs and unreadable UTxOs at the settlement address. */
export async function fetchSettlement(provider: ChainProvider, deployment: CauceDeployment) {
  const utxos = (await provider.fetchAddressUTxOs(deployment.settlementAddress)).map(inlineOnly);
  return readSettlementUtxos(utxos, deployment.settlementHash, deployment.networkId);
}

/**
 * The points leaderboard (#30): who holds the most points now, read from the
 * indexer's `assets/{unit}/addresses`. Points waiting inside orders at the
 * settlement address are left out.
 *
 * Reads the endpoint itself rather than through MeshJS: Yaci Store numbers
 * its pages from 0 and Blockfrost from 1, and MeshJS' YaciProvider asks for
 * page 1 first, so it never sees the first page on a devnet.
 */
export async function fetchPointsLeaderboard(
  source: ProviderConfig,
  deployment: CauceDeployment,
  fetchFn: typeof fetch = fetch,
): Promise<LeaderboardEntry[]> {
  const unit = pointsUnit(deployment.settlementHash);
  const base = source.url.replace(/\/$/, "");
  const first = source.kind === "yaci" ? 0 : 1;
  const count = 100;
  const holders: { address: string; quantity: string }[] = [];
  for (let page = first; page < first + 100; page++) {
    const res = await fetchFn(`${base}/assets/${unit}/addresses?page=${page}&count=${count}`);
    // An asset nobody minted yet.
    if (res.status === 404) break;
    if (!res.ok) throw new Error(`Reading the points' holders failed: HTTP ${res.status}`);
    const body = (await res.json()) as { address: string; quantity: string }[];
    holders.push(...body);
    if (body.length < count) break;
  }
  return rankHolders(holders, [deployment.settlementAddress]);
}

/** The pool UTxO, checked, and the payouts waiting at the pool address. */
export async function fetchPool(provider: ChainProvider, deployment: CauceDeployment): Promise<PoolState> {
  const utxos = (await provider.fetchAddressUTxOs(deployment.poolAddress)).map(inlineOnly);
  return readPool(utxos, deployment);
}

function sameRef(u: UTxO, ref: { txHash: string; outputIndex: number }): boolean {
  return u.input.txHash === ref.txHash && u.input.outputIndex === ref.outputIndex;
}

async function findOrder(provider: ChainProvider, deployment: CauceDeployment, ref: OutRef): Promise<OrderUtxo> {
  const order = (await fetchSettlement(provider, deployment)).orders.find((o) => sameRef(o.utxo, ref));
  if (!order) throw new Error(`No order at ${ref.txHash}#${ref.outputIndex}: it was already settled, or never existed`);
  return order;
}

async function findTab(provider: ChainProvider, deployment: CauceDeployment, ref: OutRef): Promise<TabUtxo> {
  const tab = (await fetchSettlement(provider, deployment)).tabs.find((t) => sameRef(t.utxo, ref));
  if (!tab) throw new Error(`No tab at ${ref.txHash}#${ref.outputIndex}: it moved (claimed or closed)`);
  return tab;
}

export type OutRef = { txHash: string; outputIndex: number };

/** Where the tab named `tabId` sits now, found by its datum after it has claimed `claimed`. */
async function findTabById(provider: ChainProvider, deployment: CauceDeployment, tabId: OutRef, claimed: bigint): Promise<OutRef> {
  const { tabs } = await fetchSettlement(provider, deployment);
  const found = tabs.filter(
    (t) => sameRef({ input: t.tab.tabId } as UTxO, tabId) && t.tab.claimed === claimed,
  );
  if (found.length !== 1) throw new Error(`Expected one tab ${tabId.txHash}#${tabId.outputIndex} at ${claimed}, found ${found.length}`);
  return found[0].utxo.input;
}

// ------------------------------------------------------------ launch

/**
 * Launch a Cauce instance on top of a Settings instance: pick the launcher's
 * seed, build `share`, `pool` and `settlement`, and launch the pool with `d0`
 * lovelace (the launcher gets `d0` shares).
 */
export async function launchCauce(options: {
  chain: Chain;
  launcher: MeshWallet;
  networkId: 0 | 1;
  settingsPolicy: string;
  relayer: string;
  treasury: string;
  d0: bigint;
  /** The UTxO to spend as the share seed; default: the launcher's largest ADA-only one. */
  seedUtxo?: UTxO;
}): Promise<{ deployment: CauceDeployment; tx: TxResult }> {
  const seedUtxo = options.seedUtxo ?? (await largestAdaOnly(options.launcher));
  const params: CauceParams = {
    networkId: options.networkId,
    settingsPolicy: options.settingsPolicy,
    shareSeed: seedUtxo.input,
    relayer: options.relayer,
    treasury: options.treasury,
  };
  const deployment = cauceDeployment(params);
  if (deployment === null) throw new Error(NO_BLUEPRINT);
  const tx = await submitAndWait(options.chain, options.launcher, launchPoolParts({ deployment, seedUtxo, d0: options.d0 }));
  return { deployment, tx };
}

// ------------------------------------------------------------ orders

/** Lock an order paid by `buyer` (any key wallet), with price plus both fees. */
export async function lockOrder(options: {
  chain: Chain;
  deployment: CauceDeployment;
  buyer: MeshWallet;
  order: OrderDatum;
  lovelace: bigint;
  /** Points the buyer puts in the order for a discount on Cauce's fee. */
  points?: bigint;
}): Promise<TxResult & { order: OutRef }> {
  const { chain, deployment } = options;
  const { settings } = await fetchSettings(chain.provider, deployment.settingsPolicy, deployment.networkId);
  const parts = lockParts({
    settlementAddress: deployment.settlementAddress,
    settlementHash: deployment.settlementHash,
    order: options.order,
    lovelace: options.lovelace,
    points: options.points,
    settings,
    now: Date.now(),
  });
  const tx = await submitAndWait(chain, options.buyer, parts);
  // Found on chain by its datum: the order hash makes it unique.
  const { orders } = await fetchSettlement(chain.provider, deployment);
  const mine = orders.find((o) => o.order.orderHash === options.order.orderHash && o.order.deadline === options.order.deadline);
  if (!mine) throw new Error(`The lock ${tx.txHash} landed, but its order isn't at the settlement address`);
  return { ...tx, order: mine.utxo.input };
}

/**
 * Release (relayer): the whole order to the pool. Points (spec › Points): an
 * order holding points is discounted and its points burned; otherwise, with
 * `points: "auto"` (the default), the buyer earns points when the price is at
 * least `POINTS_MIN_PRICE`. `true` always grants them, `false` never.
 */
export async function releaseOrder(options: {
  chain: Chain;
  deployment: CauceDeployment;
  relayer: MeshWallet;
  order: OutRef;
  baseTxHash: string;
  points?: "auto" | boolean;
}): Promise<TxResult> {
  const { chain, deployment } = options;
  const order = await findOrder(chain.provider, deployment, options.order);
  const { utxo: settingsUtxo, settings } = await fetchSettings(chain.provider, deployment.settingsPolicy, deployment.networkId);
  const parts = releaseParts({
    deployment,
    order,
    settingsUtxo,
    settings,
    baseTxHash: options.baseTxHash,
    now: Date.now(),
    earn: await shouldEarn(options.points ?? "auto", order.order.price, options.relayer),
  });
  return submitAndWait(chain, options.relayer, parts);
}

/**
 * Whether a release grants points. "auto": the order is big enough, and the
 * relayer has room for the points' output (its minimum ADA) on top of the
 * fee and collateral. The relayer has already paid on Base by now, so a
 * release must never fail for want of the points' ADA: without the room, it
 * releases without points.
 */
async function shouldEarn(points: "auto" | boolean, price: bigint, relayer: MeshWallet): Promise<boolean> {
  if (points !== "auto") return points;
  if (price < POINTS_MIN_PRICE) return false;
  const lovelace = (await relayer.getUtxos())
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);
  return lovelace >= POINTS_OUTPUT_LOVELACE + RELEASE_HEADROOM;
}

/** Fee and collateral a release needs besides the points' output, with margin. */
const RELEASE_HEADROOM = 10_000_000n;

/** Refund (anyone, after the deadline): the whole order back to the buyer. */
export async function refundOrder(options: {
  chain: Chain;
  deployment: CauceDeployment;
  payer: MeshWallet;
  order: OutRef;
}): Promise<TxResult> {
  const order = await findOrder(options.chain.provider, options.deployment, options.order);
  return submitAndWait(options.chain, options.payer, refundParts({ deployment: options.deployment, order, now: Date.now() }));
}

/** Cancel (relayer, any time): the whole order back to the buyer. */
export async function cancelOrder(options: {
  chain: Chain;
  deployment: CauceDeployment;
  relayer: MeshWallet;
  order: OutRef;
}): Promise<TxResult> {
  const order = await findOrder(options.chain.provider, options.deployment, options.order);
  return submitAndWait(options.chain, options.relayer, cancelParts({ deployment: options.deployment, order }));
}

// ------------------------------------------------------------ tabs

/**
 * Open a tab paid by `owner`. The owner's largest UTxO (any tokens on it go
 * back as change) is spent and becomes the `tab_id`.
 */
export async function openTab(options: {
  chain: Chain;
  deployment: CauceDeployment;
  owner: MeshWallet;
  agentVkey: string;
  payee: string;
  balance: bigint;
  expiry: bigint;
}): Promise<TxResult & { tab: OutRef; tabId: OutRef }> {
  const idUtxo = (await options.owner.getUtxos()).sort((a, b) => (lovelaceOf(b) > lovelaceOf(a) ? 1 : -1))[0];
  if (!idUtxo) throw new Error("The owner has no UTxO: fund it first");
  const parts = openTabParts({
    deployment: options.deployment,
    idUtxo,
    owner: await options.owner.getChangeAddress(),
    agentVkey: options.agentVkey,
    payee: options.payee,
    balance: options.balance,
    expiry: options.expiry,
    now: Date.now(),
  });
  const tx = await submitAndWait(options.chain, options.owner, parts);
  const tab = await findTabById(options.chain.provider, options.deployment, idUtxo.input, 0n);
  return { ...tx, tab, tabId: idUtxo.input };
}

/** Claim (anyone) up to a signed cumulative voucher. */
export async function claimTab(options: {
  chain: Chain;
  deployment: CauceDeployment;
  payer: MeshWallet;
  tab: OutRef;
  amount: bigint;
  signature: string;
}): Promise<TxResult & { tab: OutRef }> {
  const { chain, deployment } = options;
  const tab = await findTab(chain.provider, deployment, options.tab);
  const voucher = { scriptHash: deployment.settlementHash, payee: tab.tab.payee, tabId: tab.tab.tabId, amount: options.amount };
  if (/^[0-9a-f]{64}$/.test(tab.tab.agentVkey) && !verifyVoucher(voucher, tab.tab.agentVkey, options.signature)) {
    throw new Error("The voucher's signature isn't the tab's agent's for this amount: the chain would refuse it");
  }
  const { utxo: settingsUtxo, settings } = await fetchSettings(chain.provider, deployment.settingsPolicy, deployment.networkId);
  const parts = claimParts({
    deployment,
    tab,
    settingsUtxo,
    settings,
    amount: options.amount,
    signature: options.signature,
    now: Date.now(),
  });
  const tx = await submitAndWait(chain, options.payer, parts);
  const tabId = { txHash: tab.tab.tabId.txHash, outputIndex: Number(tab.tab.tabId.outputIndex) };
  return { ...tx, tab: await findTabById(chain.provider, deployment, tabId, options.amount) };
}

/** Close (anyone, after expiry): fees to the pool, the rest to the owner. */
export async function closeTab(options: {
  chain: Chain;
  deployment: CauceDeployment;
  payer: MeshWallet;
  tab: OutRef;
}): Promise<TxResult> {
  const tab = await findTab(options.chain.provider, options.deployment, options.tab);
  return submitAndWait(options.chain, options.payer, closeParts({ deployment: options.deployment, tab, now: Date.now() }));
}

// ------------------------------------------------------------ pool

/** Deposit `lovelace` for shares. */
export async function depositToPool(options: {
  chain: Chain;
  deployment: CauceDeployment;
  investor: MeshWallet;
  lovelace: bigint;
}): Promise<TxResult> {
  const pool = await fetchPool(options.chain.provider, options.deployment);
  return submitAndWait(options.chain, options.investor, depositParts({ deployment: options.deployment, pool, lovelace: options.lovelace }));
}

/** Redeem `shares` for their value in lovelace. */
export async function redeemFromPool(options: {
  chain: Chain;
  deployment: CauceDeployment;
  investor: MeshWallet;
  shares: bigint;
}): Promise<TxResult> {
  const pool = await fetchPool(options.chain.provider, options.deployment);
  return submitAndWait(options.chain, options.investor, redeemParts({ deployment: options.deployment, pool, shares: options.shares }));
}

/**
 * Rebalance (relayer). Inbound: collect `collect` payouts (default: up to
 * `MAX_PAYOUTS_PER_REBALANCE` of those the pool accepts) and set `outside` to
 * `newOutside`, which is required when collecting (see `rebalanceParts`);
 * optionally bring `bringBack` lovelace back. Outbound: send `sendOut`
 * lovelace to the relayer.
 */
export async function rebalancePool(options: {
  chain: Chain;
  deployment: CauceDeployment;
  relayer: MeshWallet;
  collect?: PoolPayout[] | "all";
  newOutside?: bigint;
  bringBack?: bigint;
  sendOut?: bigint;
}): Promise<TxResult> {
  const { chain, deployment } = options;
  const pool = await fetchPool(chain.provider, deployment);
  const sendOut = options.sendOut ?? 0n;
  const settings =
    sendOut > 0n ? await fetchSettings(chain.provider, deployment.settingsPolicy, deployment.networkId) : undefined;
  const parts = rebalanceParts({
    deployment,
    pool,
    relayerAddress: await options.relayer.getChangeAddress(),
    collect:
      options.collect === "all" || options.collect === undefined
        ? sendOut > 0n
          ? []
          : pool.payouts.slice(0, MAX_PAYOUTS_PER_REBALANCE)
        : options.collect,
    newOutside: options.newOutside,
    bringBack: options.bringBack,
    sendOut,
    settingsUtxo: settings?.utxo,
    outsideCap: settings?.settings.outsideCap,
  });
  return submitAndWait(chain, options.relayer, parts);
}

/** Pay Cauce's accrued fees to the treasury (anyone). */
export async function payTreasury(options: {
  chain: Chain;
  deployment: CauceDeployment;
  payer: MeshWallet;
}): Promise<TxResult> {
  const pool = await fetchPool(options.chain.provider, options.deployment);
  return submitAndWait(options.chain, options.payer, payTreasuryParts({ deployment: options.deployment, pool }));
}

/** The relayer's key hash for a wallet: the `relayer` parameter of `pool` and `settlement`. */
export async function relayerKeyHash(relayer: MeshWallet): Promise<string> {
  return keyHashOf(await relayer.getChangeAddress());
}
