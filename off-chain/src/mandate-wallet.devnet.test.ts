import { existsSync } from "node:fs";

import { deserializeDatum, MeshWallet, type NetworkInput } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import {
  fetchMandate,
  launchMandateWallet,
  lockOrderFromMandate,
  type MandateWallet,
  submitParts,
  type TxStats,
  waitForOutput,
} from "./mandate-wallet-deploy.js";
import {
  lockWindow,
  type MandateCaps,
  type MandateScripts,
  mandateSpendParts,
  type OrderDatum,
  orderDatumToData,
  periodEnd,
  readPeriodState,
  scriptHashOf,
  settlementAddress,
  settlementScript,
} from "./mandate-wallet.js";
import { type ChainEnv, type ChainProvider, createProvider, resolveNetwork } from "./node.js";

// Against a running devnet (#7, #14): launch a mandate wallet and spend from
// it. Runs when the .env seam names a devnet (INDEXER_URL and its faucet,
// YACI_ADMIN_URL) and a blueprint was bundled (the settlement script comes
// from it). Skips otherwise, so CI without a devnet stays green.
//
// The caps are small and the period short (2 minutes) so a test sees a period
// roll over. The demo's are in DEMO_CAPS.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const CAPS: MandateCaps = { perPurchaseMax: 10n * ADA, periodMax: 15n * ADA, periodMs: 120_000 };
const MAX_TX_SIZE = 16_384;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function report(label: string, s: TxStats): void {
  console.log(
    `[mandate] ${label}: tx ${s.txHash} (signed bytes hash ${s.signedHash}${"landedTxHash" in s ? `, indexed as ${(s as { landedTxHash: string }).landedTxHash}` : ""}), ${s.size} of ${MAX_TX_SIZE} bytes ` +
      `(${Math.round((s.size / MAX_TX_SIZE) * 100)}%), ${s.redeemers} redeemers, ` +
      `mem ${s.exUnits.mem}, steps ${s.exUnits.steps}, fee ${s.fee}`,
  );
}

/**
 * The spend fails because a script refuses it: MeshJS evaluates every script
 * before it signs, so a refused spend never reaches the chain. Any other
 * error (a bad UTxO, a network failure) fails the test.
 */
async function refused(
  spend: Promise<unknown>,
  scripts: MandateScripts,
  which: keyof MandateScripts,
): Promise<void> {
  const error = await spend.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, "the spend went through").toBeDefined();
  const code = (error as { code?: string }).code;
  const message = String((error as Error).message);
  console.log(`[mandate] refused (${which}): ${code}: ${message.slice(0, 200)}`);
  expect(code).toBe("EVALUATION_FAILED");
  // Withdrawals sit in the transaction ordered by reward account; all three
  // are script accounts on one network, so by script hash. The failing
  // redeemer's index names the script that refused.
  const order = (Object.keys(scripts) as (keyof MandateScripts)[])
    .map((k) => ({ k, hash: scriptHashOf(scripts[k]) }))
    .sort((a, b) => (a.hash < b.hash ? -1 : 1))
    .map((x) => x.k);
  expect(message).toContain(`Reward[${order.indexOf(which)}] failed`);
}

async function newWallet(provider: ChainProvider, ada: string): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  // The faucet can refuse while it is busy: try a few times.
  const faucet = provider as { addressTopup(a: string, ada: string): Promise<unknown> };
  for (let attempt = 1; ; attempt++) {
    try {
      await faucet.addressTopup(address, ada);
      break;
    } catch (error) {
      if (attempt >= 5) throw error;
      await sleep(3_000);
    }
  }
  for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) {
    await sleep(1_000);
  }
  return wallet;
}

describe.runIf(onDevnet)("mandate wallet on the devnet", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let owner: MeshWallet;
  let agent: MeshWallet;
  let stranger: string;
  let settlement: string;
  let mandate: MandateWallet;

  const order = (price: bigint): OrderDatum => ({
    buyer: "", // set in beforeAll: the owner's key address
    orderHash: price.toString(16).padStart(64, "0"),
    price,
    deadline: BigInt(Date.now() + 3_600_000),
  });
  let buyer: string;

  /** A spend from the wallet with no off-chain guard, in a fresh window. */
  async function rawSpend(payout: { address: string; lovelace: bigint; withOrder?: boolean }) {
    const window = lockWindow(Date.now(), CAPS.periodMs);
    if (!("from" in window)) {
      await sleep(window.waitMs);
      return rawSpend(payout);
    }
    const { walletUtxo, settingsUtxo } = await fetchMandate(provider, mandate);
    return submitParts({
      parts: mandateSpendParts({
        walletScript: mandate.walletScript,
        walletUtxo,
        walletSettingsUtxo: settingsUtxo,
        scripts: mandate.scripts,
        caps: CAPS,
        agentKeyHash: mandate.agentKeyHash,
        payout: {
          address: payout.address,
          lovelace: payout.lovelace,
          datum: payout.withOrder
            ? orderDatumToData({ ...order(payout.lovelace), buyer })
            : undefined,
        },
        ...window,
      }),
      payer: agent,
      provider,
      network,
    });
  }

  const lock = (lovelace: bigint) =>
    lockOrderFromMandate({
      wallet: mandate,
      agent,
      provider,
      network,
      settlementAddress: settlement,
      order: { ...order(lovelace), buyer },
      lovelace,
    });

  beforeAll(async () => {
    const env: ChainEnv = {
      network: "preview",
      networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: [],
    };
    provider = createProvider(env.provider);
    network = await resolveNetwork(env, provider);
    owner = await newWallet(provider, "300");
    agent = await newWallet(provider, "50");
    buyer = await owner.getChangeAddress();
    const strangerWallet = new MeshWallet({
      networkId: 0,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await strangerWallet.init();
    stranger = await strangerWallet.getChangeAddress();

    // A settlement instance with made-up parameters: only its address matters
    // here, and nothing is spent from it.
    const script = settlementScript({
      settingsPolicy: "5e".repeat(28),
      relayer: "4e".repeat(28),
      poolAddress: settlementAddress("9e".repeat(28), 0),
    });
    if (!script) throw new Error("No blueprint bundled");
    const settlementHash = scriptHashOf(script);
    settlement = settlementAddress(settlementHash, 0);

    const launched = await launchMandateWallet({
      owner,
      agentAddress: await agent.getChangeAddress(),
      provider,
      network,
      networkId: 0,
      caps: CAPS,
      settlementHash,
      fund: 100n * ADA,
    });
    mandate = launched.wallet;
    report("launch: wallet Settings", launched.txs.settings);
    report("launch: wallet mint + 3 script registrations + fund", launched.txs.mint);
  }, 300_000);

  it("pays the allow-listed settlement script with an inline Order datum", async () => {
    const before = readPeriodState((await fetchMandate(provider, mandate)).walletUtxo, scriptHashOf(mandate.scripts.period));
    const s = await lock(3n * ADA);
    report("lock 3 ADA into settlement", s);
    expect(s.size).toBeLessThan(MAX_TX_SIZE);

    const locked = await waitForOutput(provider, settlement, s.landedTxHash);
    expect(locked.output.amount).toEqual([{ unit: "lovelace", quantity: String(3n * ADA) }]);
    expect(locked.output.plutusData).toBeDefined();
    const datum = deserializeDatum<{ constructor: number; fields: unknown[] }>(locked.output.plutusData!);
    expect(Number(datum.constructor)).toBe(0);
    expect(datum.fields).toHaveLength(4);

    const after = readPeriodState((await fetchMandate(provider, mandate)).walletUtxo, scriptHashOf(mandate.scripts.period));
    expect(after.period).toBeGreaterThanOrEqual(before.period);
    expect(after.accSpend).toBe((after.period === before.period ? before.accSpend : 0) + 3_000_000);
  }, 180_000);

  it("refuses a destination that is not on the allow-list", async () => {
    await refused(rawSpend({ address: stranger, lovelace: 2n * ADA }), mandate.scripts, "allowList");
  }, 120_000);

  it("refuses a script destination that is not ours, even with an Order datum", async () => {
    const other = settlementAddress("0d".repeat(28), 0);
    await refused(rawSpend({ address: other, lovelace: 2n * ADA, withOrder: true }), mandate.scripts, "allowList");
  }, 120_000);

  it("refuses a purchase over the per-purchase cap", async () => {
    // 10 ADA is the most one spend may take; the script's bound is strict.
    await refused(rawSpend({ address: settlement, lovelace: CAPS.perPurchaseMax + 1n, withOrder: true }), mandate.scripts, "perPurchase");
  }, 120_000);

  it(
    "a purchase over the period cap fails, and passes again in the next period",
    async () => {
      // Start in a period with nothing spent yet and room for three spends.
      const start = readPeriodState(
        (await fetchMandate(provider, mandate)).walletUtxo,
        scriptHashOf(mandate.scripts.period),
      );
      const now = Date.now();
      const end = periodEnd(now, CAPS.periodMs);
      if (start.period === end || end - now < 80_000) await sleep(end - now + 1);

      const first = await lock(8n * ADA); // 8 of 15
      report("period: lock 8 ADA", first);
      // 8 + 8 = 16 > 15: the period script refuses (bypassing the off-chain guard).
      await refused(rawSpend({ address: settlement, lovelace: 8n * ADA, withOrder: true }), mandate.scripts, "period");
      const second = await lock(7n * ADA); // 15 of 15, the cap is inclusive
      report("period: lock 7 ADA", second);
      const state = readPeriodState(
        (await fetchMandate(provider, mandate)).walletUtxo,
        scriptHashOf(mandate.scripts.period),
      );
      expect(state.accSpend).toBe(15_000_000);
      await refused(rawSpend({ address: settlement, lovelace: 2n * ADA, withOrder: true }), mandate.scripts, "period"); // 15 + 2 > 15

      // The next period starts over.
      await sleep(Math.max(0, state.period - Date.now()) + 1_000);
      const third = await lock(8n * ADA);
      report("period: next period, lock 8 ADA", third);
      const next = readPeriodState(
        (await fetchMandate(provider, mandate)).walletUtxo,
        scriptHashOf(mandate.scripts.period),
      );
      expect(next.period).toBe(state.period + CAPS.periodMs);
      expect(next.accSpend).toBe(8_000_000);
    },
    400_000,
  );

  it("the wallet's value never left except into settlement", async () => {
    const { walletUtxo } = await fetchMandate(provider, mandate);
    const lovelace = BigInt(walletUtxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);
    // 100 ADA funded at the mint − (3 + 8 + 7 + 8) locked.
    expect(lovelace).toBe(100n * ADA - 26n * ADA);
  }, 60_000);
});

describe.skipIf(onDevnet)("mandate wallet on the devnet", () => {
  it.skip("needs a devnet (INDEXER_URL and YACI_ADMIN_URL in ../.env) and a bundled blueprint", () => {});
});
