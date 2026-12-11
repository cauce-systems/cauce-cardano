import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";

import { deserializeAddress, MeshWallet, type NetworkInput, output, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import {
  cancelOrder,
  type Chain,
  claimTab,
  closeTab,
  depositToPool,
  fetchPointsLeaderboard,
  fetchPool,
  fetchSettlement,
  launchCauce,
  lockOrder,
  openTab,
  type OutRef,
  payTreasury,
  rebalancePool,
  redeemFromPool,
  refundOrder,
  releaseOrder,
  submitAndWait,
  type TxResult,
} from "./cauce-deploy.js";
import { hasBundledBlueprint } from "./contract.js";
import { launchMandateWallet, lockOrderFromMandate } from "./mandate-wallet-deploy.js";
import { feeOf, lovelaceOf, type OrderDatum, orderLockLovelace } from "./mandate-wallet.js";
import { type ChainEnv, createProvider, type ChainProvider, resolveNetwork } from "./node.js";
import { pointsUnit } from "./points.js";
import { type CauceDeployment, MIN_TREASURY_PAYOUT, SHARE_TOKEN_NAME_HEX } from "./pool.js";
import { deploySettings, waitForSettings } from "./settings-deploy.js";
import { LAUNCH_SETTINGS } from "./settings.js";
import { SPEND_SLACK_MS, FEE_ENVELOPE, payoutTag, TAB_RESERVE } from "./settlement.js";
import { agentVkeyOf, signVoucher } from "./voucher-sign.js";

// Every settlement and pool builder (#20) against a running devnet, in the
// order a real day goes: launch, orders, the pool's money, a tab. Runs when
// the .env seam names a devnet (INDEXER_URL and its faucet, YACI_ADMIN_URL)
// and a blueprint was bundled. Skips otherwise, so CI without a devnet stays
// green. Steps depend on each other, so they run in order.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function report(label: string, tx: TxResult): void {
  console.log(
    `[cauce] ${label}: ${tx.txHash}, ${tx.size} bytes, fee ${tx.fee}, ` +
      `mem ${tx.exUnits.mem}, steps ${tx.exUnits.steps}`,
  );
}

async function balanceOf(provider: ChainProvider, address: string, unit = "lovelace"): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

describe.runIf(onDevnet).sequential("settlement and pool builders on the devnet", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let chain: Chain;
  let owner: MeshWallet; // buyer, investor, tab owner, launcher, Settings admin
  let relayer: MeshWallet;
  let provider_: MeshWallet; // the API provider: a tab's payee
  let ownerAddress: string;
  let relayerAddress: string;
  let providerAddress: string;
  let deployment: CauceDeployment;
  const treasury = serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);
  const agentSeed = randomBytes(32).toString("hex");

  async function wallet(ada: string): Promise<MeshWallet> {
    const w = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await w.init();
    const address = await w.getChangeAddress();
    await (provider as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
    for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
    return w;
  }

  function order(price: bigint, deadlineInMs: number): OrderDatum {
    return { buyer: ownerAddress, orderHash: randomBytes(32).toString("hex"), price, deadline: BigInt(Date.now() + deadlineInMs) };
  }

  beforeAll(async () => {
    const env: ChainEnv = {
      network: "preview",
      networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: [],
    };
    provider = createProvider(env.provider);
    network = await resolveNetwork(env, provider);
    chain = { provider, network };
    // One at a time: the faucet refuses concurrent top-ups.
    owner = await wallet("500");
    relayer = await wallet("100");
    provider_ = await wallet("20");
    ownerAddress = await owner.getChangeAddress();
    relayerAddress = await relayer.getChangeAddress();
    providerAddress = await provider_.getChangeAddress();
  }, 120_000);

  it("launches Settings, then share, pool and settlement, with the pool's first shares to the launcher", async () => {
    const settings = await deploySettings({ wallet: owner, provider, network, networkId: 0, applyDelayMs: 60_000 });
    await waitForSettings(provider, settings.settingsPolicy, 0);
    await sleep(11_000); // the wallet's UTxO cache
    const launched = await launchCauce({
      chain,
      launcher: owner,
      networkId: 0,
      settingsPolicy: settings.settingsPolicy,
      relayer: deserializeAddress(relayerAddress).pubKeyHash,
      treasury,
      d0: 10n * ADA,
    });
    report("launch", launched.tx);
    deployment = launched.deployment;
    const pool = await fetchPool(provider, deployment);
    expect(pool.datum).toEqual({ shares: 10n * ADA, outside: 0n, cauceOwed: 0n });
    expect(pool.lovelace).toBe(10n * ADA);
    expect(await balanceOf(provider, ownerAddress, deployment.sharePolicy + SHARE_TOKEN_NAME_HEX)).toBe(10n * ADA);
  }, 240_000);

  let released: OutRef;

  it("locks an order and the relayer releases it: the whole order lands at the pool, tagged", async () => {
    const o = order(5n * ADA, 10 * 60_000);
    const lovelace = orderLockLovelace(o.price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps);
    const locked = await lockOrder({ chain, deployment, buyer: owner, order: o, lovelace });
    report("lock", locked);
    const { orders } = await fetchSettlement(provider, deployment);
    const mine = orders.find((x) => x.utxo.input.txHash === locked.order.txHash);
    expect(mine?.order).toEqual(o);
    expect(mine?.lovelace).toBe(lovelace);

    const tx = await releaseOrder({ chain, deployment, relayer, order: locked.order, baseTxHash: randomBytes(32).toString("hex") });
    report("release", tx);
    released = locked.order;
    const pool = await fetchPool(provider, deployment);
    const payout = pool.payouts.find((p) => p.utxo.input.txHash === tx.txHash);
    expect(payout?.cauceFee).toBe(feeOf(5n * ADA, LAUNCH_SETTINGS.cauceFeeBps));
    expect(lovelaceOf(payout!.utxo)).toBe(lovelace);
  }, 240_000);

  it("the agent buys from its mandate wallet and the relayer releases the order", async () => {
    // The demo's buy: the agent signs, the money comes out of the mandate
    // wallet the owner funded, the Order names the owner as buyer.
    const agent = await wallet("10");
    // After the launch every owner UTxO carries share tokens; the wallet's
    // one-shot mint needs an ADA-only seed. A faucet top-up is one.
    const faucet = provider as unknown as { addressTopup(a: string, ada: string): Promise<unknown> };
    const seedsBefore = (await provider.fetchAddressUTxOs(ownerAddress)).length;
    await faucet.addressTopup(ownerAddress, "30");
    for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(ownerAddress)).length === seedsBefore; i++) await sleep(1_000);
    await sleep(11_000); // the owner wallet's UTxO cache
    const { wallet: mandate } = await launchMandateWallet({
      owner,
      agentAddress: await agent.getChangeAddress(),
      provider,
      network,
      networkId: 0,
      // A long period: a lock waits for the next one only in the last ~30 s of the hour.
      caps: { perPurchaseMax: 10n * ADA, periodMax: 50n * ADA, periodMs: 60 * 60_000 },
      settlementHash: deployment.settlementHash,
      fund: 20n * ADA,
    });
    const o = order(4n * ADA, 10 * 60_000);
    const lovelace = orderLockLovelace(o.price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps);
    const ownerBefore = await balanceOf(provider, ownerAddress);
    const bought = await lockOrderFromMandate({
      wallet: mandate,
      agent,
      provider,
      network,
      settlementAddress: deployment.settlementAddress,
      order: o,
      lovelace,
    });
    console.log(`[cauce] buy from the mandate wallet: ${bought.landedTxHash}, ${bought.size} bytes, fee ${bought.fee}`);
    expect(await balanceOf(provider, mandate.walletAddress)).toBe(20n * ADA - lovelace);
    // The agent paid the fee; the owner's own UTxOs didn't move.
    expect(await balanceOf(provider, ownerAddress)).toBe(ownerBefore);
    const { orders } = await fetchSettlement(provider, deployment);
    const mine = orders.find((x) => x.utxo.input.txHash === bought.landedTxHash);
    expect(mine?.order).toEqual(o);
    expect(mine?.lovelace).toBe(lovelace);

    const tx = await releaseOrder({ chain, deployment, relayer, order: mine!.utxo.input, baseTxHash: randomBytes(32).toString("hex") });
    report("release (mandate buy)", tx);
    const pool = await fetchPool(provider, deployment);
    const payout = pool.payouts.find((p) => p.utxo.input.txHash === tx.txHash);
    expect(payout?.cauceFee).toBe(feeOf(4n * ADA, LAUNCH_SETTINGS.cauceFeeBps));
    expect(lovelaceOf(payout!.utxo)).toBe(lovelace);
  }, 300_000);

  it("a 10 ADA order earns the buyer 10 points, and the next order spends them for a discount on Cauce's fee", async () => {
    const unit = pointsUnit(deployment.settlementHash);
    // Earn: the relayer's release mints 10 points to the buyer (price >= POINTS_MIN_PRICE).
    const big = order(10n * ADA, 10 * 60_000);
    const bigLock = await lockOrder({
      chain,
      deployment,
      buyer: owner,
      order: big,
      lovelace: orderLockLovelace(big.price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps),
    });
    const earned = await releaseOrder({ chain, deployment, relayer, order: bigLock.order, baseTxHash: randomBytes(32).toString("hex") });
    report("release, earning 10 points", earned);
    expect(await balanceOf(provider, ownerAddress, unit)).toBe(10n);
    const board = await fetchPointsLeaderboard({ kind: "yaci", url: indexerUrl }, deployment);
    expect(board).toEqual([{ rank: 1, address: ownerAddress, points: 10n }]);

    // Spend: a 5 ADA order holding the 10 points pays no Cauce fee (0.05 ADA, capped at the fee).
    await sleep(11_000); // the owner wallet's UTxO cache: the points arrived in the relayer's tx
    const small = order(5n * ADA, 10 * 60_000);
    const lovelace = orderLockLovelace(small.price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps, 10n);
    expect(lovelace).toBe(5n * ADA + feeOf(5n * ADA, LAUNCH_SETTINGS.poolFeeBps));
    const smallLock = await lockOrder({ chain, deployment, buyer: owner, order: small, lovelace, points: 10n });
    expect(await balanceOf(provider, ownerAddress, unit)).toBe(0n);
    const tx = await releaseOrder({ chain, deployment, relayer, order: smallLock.order, baseTxHash: randomBytes(32).toString("hex") });
    report("release, burning 10 points", tx);
    const pool = await fetchPool(provider, deployment);
    const payout = pool.payouts.find((p) => p.utxo.input.txHash === tx.txHash);
    expect(payout?.cauceFee).toBe(0n);
    expect(lovelaceOf(payout!.utxo)).toBe(lovelace);
    expect(payout!.utxo.output.amount.some((a) => a.unit === unit)).toBe(false);
    // Burned: nobody holds points any more.
    expect(await fetchPointsLeaderboard({ kind: "yaci", url: indexerUrl }, deployment)).toEqual([]);
  }, 300_000);

  it("only the relayer can release: the buyer's own release fails on-chain", async () => {
    const o = order(2n * ADA, 10 * 60_000);
    const locked = await lockOrder({ chain, deployment, buyer: owner, order: o, lovelace: orderLockLovelace(o.price, 100n, 100n) });
    await expect(
      releaseOrder({ chain, deployment, relayer: owner, order: locked.order, baseTxHash: "00".repeat(32) }),
    ).rejects.toThrow();
    const tx = await cancelOrder({ chain, deployment, relayer, order: locked.order });
    report("cancel", tx);
    const { orders } = await fetchSettlement(provider, deployment);
    expect(orders.some((x) => x.utxo.input.txHash === locked.order.txHash)).toBe(false);
  }, 240_000);

  it("refunds an order after its deadline, and refuses before it", async () => {
    const o = order(3n * ADA, 5_000);
    const lovelace = orderLockLovelace(o.price, 100n, 100n);
    const locked = await lockOrder({ chain, deployment, buyer: owner, order: o, lovelace });
    const before = await balanceOf(provider, ownerAddress);
    const wait = Number(o.deadline) - Date.now();
    if (wait > -12_000) await expect(refundOrder({ chain, deployment, payer: relayer, order: locked.order })).rejects.toThrow(/Too early/);
    await sleep(Math.max(0, wait + 12_000));
    // The relayer pays the fee; the buyer gets the whole order back.
    const tx = await refundOrder({ chain, deployment, payer: relayer, order: locked.order });
    report("refund", tx);
    expect(await balanceOf(provider, ownerAddress)).toBe(before + lovelace);
  }, 240_000);

  it("deposits at the current share value", async () => {
    const tx = await depositToPool({ chain, deployment, investor: owner, lovelace: 20n * ADA });
    report("deposit", tx);
    const pool = await fetchPool(provider, deployment);
    // V was 10 ADA for 10 ADA of shares: 1 share per lovelace.
    expect(pool.datum.shares).toBe(30n * ADA);
    expect(pool.lovelace).toBe(30n * ADA);
    expect(await balanceOf(provider, ownerAddress, deployment.sharePolicy + SHARE_TOKEN_NAME_HEX)).toBe(30n * ADA);
  }, 240_000);

  it("rebalances inbound (collect the release) and outbound (fund Base), then pays the treasury", async () => {
    let pool = await fetchPool(provider, deployment);
    const releasedPayout = pool.payouts.find((p) => p.cauceFee > 0n);
    expect(releasedPayout).toBeDefined();
    // A donation tagged as Cauce's: anyone can give Cauce their own money.
    const gift = await submitAndWait(chain, owner, [
      output({
        address: deployment.poolAddress,
        value: { lovelace: MIN_TREASURY_PAYOUT },
        datum: { type: "inline", data: payoutTag({ txHash: "00".repeat(32), outputIndex: 0 }, MIN_TREASURY_PAYOUT) },
      }),
    ]);
    report("gift", gift);
    pool = await fetchPool(provider, deployment);
    const before = pool;
    // Nothing was outside yet, so nothing to report as spent.
    const inbound = await rebalancePool({ chain, deployment, relayer, collect: "all", newOutside: 0n });
    report("rebalance in", inbound);
    pool = await fetchPool(provider, deployment);
    const collected = before.payouts.reduce((s, p) => s + lovelaceOf(p.utxo), 0n);
    const fees = before.payouts.reduce((s, p) => s + p.cauceFee, 0n);
    expect(pool.payouts).toHaveLength(0);
    expect(pool.lovelace).toBe(before.lovelace + collected);
    expect(pool.datum.cauceOwed).toBe(fees);
    // The released order's price and pool fee now belong to the shareholders.
    expect(pool.value).toBeGreaterThan(before.value);

    const outbound = await rebalancePool({ chain, deployment, relayer, sendOut: 5n * ADA });
    report("rebalance out", outbound);
    const out = await fetchPool(provider, deployment);
    expect(out.datum.outside).toBe(5n * ADA);
    expect(out.value).toBe(pool.value);

    const paid = await payTreasury({ chain, deployment, payer: relayer });
    report("pay treasury", paid);
    expect(await balanceOf(provider, treasury)).toBe(fees);
    expect((await fetchPool(provider, deployment)).datum.cauceOwed).toBe(0n);
  }, 300_000);

  it("redeems shares at the new, higher value", async () => {
    const pool = await fetchPool(provider, deployment);
    const shares = 10n * ADA;
    const expected = (shares * pool.value) / pool.datum.shares;
    expect(expected).toBeGreaterThan(shares); // the release's fee raised the value per share
    const tx = await redeemFromPool({ chain, deployment, investor: owner, shares });
    report("redeem", tx);
    const after = await fetchPool(provider, deployment);
    expect(after.datum.shares).toBe(pool.datum.shares - shares);
    expect(after.lovelace).toBe(pool.lovelace - expected);
  }, 240_000);

  it("opens a tab, claims two vouchers, and closes it after expiry", async () => {
    const expiry = BigInt(Date.now() + 90_000);
    const opened = await openTab({
      chain,
      deployment,
      owner,
      agentVkey: agentVkeyOf(agentSeed),
      payee: providerAddress,
      balance: 20n * ADA,
      expiry,
    });
    report("open tab", opened);
    let tabRef = opened.tab;
    const voucher = (amount: bigint) =>
      signVoucher({ scriptHash: deployment.settlementHash, payee: providerAddress, tabId: opened.tabId, amount }, agentSeed);

    const before = await balanceOf(provider, providerAddress);
    let feesPaid = 0n;
    for (const amount of [6n * ADA, 12n * ADA]) {
      // The provider submits its own claims and pays their fee.
      const claimed = await claimTab({ chain, deployment, payer: provider_, tab: tabRef, amount, signature: voucher(amount) });
      report(`claim ${amount}`, claimed);
      feesPaid += claimed.fee;
      tabRef = claimed.tab;
    }
    const { tabs } = await fetchSettlement(provider, deployment);
    const tab = tabs.find((t) => t.utxo.input.txHash === tabRef.txHash);
    expect(tab?.tab.claimed).toBe(12n * ADA);
    expect(tab?.tab.fees).toBe(2n * feeOf(6n * ADA, 100n));
    expect(tab?.lovelace).toBe(TAB_RESERVE + 20n * ADA - 2n * (6n * ADA - feeOf(6n * ADA, 100n)));
    // A replayed voucher is refused before it is built.
    await expect(
      claimTab({ chain, deployment, payer: provider_, tab: tabRef, amount: 12n * ADA, signature: voucher(12n * ADA) }),
    ).rejects.toThrow(/isn't above/);
    // A voucher signed by another key fails on-chain.
    const forged = signVoucher(
      { scriptHash: deployment.settlementHash, payee: providerAddress, tabId: opened.tabId, amount: 18n * ADA },
      randomBytes(32).toString("hex"),
    );
    await expect(claimTab({ chain, deployment, payer: provider_, tab: tabRef, amount: 18n * ADA, signature: forged })).rejects.toThrow();
    // The provider got 99% of each 6 ADA step, less the fees it paid.
    expect(await balanceOf(provider, providerAddress)).toBe(before + 2n * (6n * ADA - feeOf(6n * ADA, 100n)) - feesPaid);

    // Close needs the validity start to be past the expiry by the slack (10 s), and a little more: the
    // wait below was 12 s, which left 2 s, and on a slower machine the close ran 1 s too early.
    await sleep(Math.max(0, Number(expiry) - Date.now() + SPEND_SLACK_MS + 15_000));
    const ownerBefore = await balanceOf(provider, ownerAddress);
    const closed = await closeTab({ chain, deployment, payer: relayer, tab: tabRef });
    report("close tab", closed);
    const pool = await fetchPool(provider, deployment);
    const feePayout = pool.payouts.find((p) => p.utxo.input.txHash === closed.txHash);
    expect(feePayout?.cauceFee).toBe(tab?.tab.fees);
    expect(lovelaceOf(feePayout!.utxo)).toBe(FEE_ENVELOPE);
    expect(await balanceOf(provider, ownerAddress)).toBe(ownerBefore + tab!.lovelace - FEE_ENVELOPE);
  }, 300_000);
});

describe.skipIf(onDevnet)("settlement and pool builders on the devnet", () => {
  it.skip("needs a devnet (INDEXER_URL and YACI_ADMIN_URL in ../.env) and a bundled blueprint", () => {});
});
