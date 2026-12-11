import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";

import { deserializeAddress, MeshWallet, type NetworkInput, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSeller } from "../base/seller.js";
import { type Chain, fetchPool, launchCauce, lockOrder } from "../cauce-deploy.js";
import { hasBundledBlueprint } from "../contract.js";
import { feeOf, type OrderDatum, orderLockLovelace } from "../mandate-wallet.js";
import { type ChainEnv, type ChainProvider, createProvider, resolveNetwork } from "../node.js";
import type { CauceDeployment } from "../pool.js";
import { LAUNCH_SETTINGS } from "../settings.js";
import { deploySettings, waitForSettings } from "../settings-deploy.js";
import { MemoryLedger } from "./ledger.js";
import { usdToAtomic } from "./order.js";
import { OrderBook, wireRelayer } from "./wire.js";

// The pool's books (#17): the relayer fronts the order's price out of the pool
// before it pays Base, then collects the payout and lowers "outside" by the
// price, so the pool's value rises by exactly the pool fee. Needs a devnet in
// the .env seam and an EVM key in EVM_KEY_FILE (it pays 0.002 USDC on Base
// Sepolia); skips otherwise, so CI never spends anything.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const keyFile = (process.env.EVM_KEY_FILE ?? "").trim();
const enabled = indexerUrl !== "" && adminUrl !== "" && keyFile !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(enabled).sequential("the relayer keeps the pool's books", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let chain: Chain;
  let buyer: MeshWallet;
  let relayerWallet: MeshWallet;
  let deployment: CauceDeployment;
  let seller: Server;
  const merchant = privateKeyToAccount(generatePrivateKey()).address;
  const ledger = new MemoryLedger();
  const book = new OrderBook();
  const treasury = serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);

  async function wallet(ada: string): Promise<MeshWallet> {
    const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await w.init();
    const address = await w.getChangeAddress();
    await (provider as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
    for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
    return w;
  }

  beforeAll(async () => {
    const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] };
    provider = createProvider(env.provider);
    network = await resolveNetwork(env, provider);
    chain = { provider, network };
    buyer = await wallet("500");
    relayerWallet = await wallet("100");
    seller = createSeller({ payTo: merchant, price: "$0.002" }).listen(0);
    await new Promise((r) => seller.once("listening", r));
    const settings = await deploySettings({ wallet: buyer, provider, network, networkId: 0, applyDelayMs: 60_000 });
    await waitForSettings(provider, settings.settingsPolicy, 0);
    await sleep(11_000);
    deployment = (
      await launchCauce({
        chain,
        launcher: buyer,
        networkId: 0,
        settingsPolicy: settings.settingsPolicy,
        relayer: deserializeAddress(await relayerWallet.getChangeAddress()).pubKeyHash,
        treasury,
        d0: 10n * ADA,
      })
    ).deployment;
  }, 300_000);

  afterAll(() => {
    seller?.close();
  });

  it("fronts 5 ADA out of the pool, pays Base, releases, collects: outside returns to 0 and the value rises by exactly the pool fee", async () => {
    const before = await fetchPool(provider, deployment);
    expect(before.value).toBe(10n * ADA);

    const price = 5n * ADA;
    const sellerUrl = `http://127.0.0.1:${(seller.address() as { port: number }).port}/quote`;
    const off = { resource: `${sellerUrl}?item=pool-books`, payTo: merchant, amountUsd: "0.002", quoteId: "pool-books" };
    const orderHash = book.register(off);
    const datum: OrderDatum = { buyer: await buyer.getChangeAddress(), orderHash, price, deadline: BigInt(Date.now() + 5 * 60_000) };
    await lockOrder({ chain, deployment, buyer, order: datum, lovelace: orderLockLovelace(price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps) });

    const relayer = wireRelayer({
      chain,
      deployment,
      relayerWallet,
      evmPrivateKey: readFileSync(keyFile, "utf8").trim() as `0x${string}`,
      book,
      ledger,
      config: { maxPerOrder: usdToAtomic("0.01"), maxPerDay: usdToAtomic("0.05"), lovelacePerUsd: 1_000_000n, minMarginMs: 60_000, releaseAttempts: 3, retryDelayMs: 3_000 },
      pool: { fundChunk: 4n * ADA },
      log: (l) => console.log(l),
    });
    const out = await relayer.tick();
    expect(out.find((o) => o.orderHash === orderHash)?.outcome).toBe("released");

    const after = await fetchPool(provider, deployment);
    const poolFee = feeOf(price, LAUNCH_SETTINGS.poolFeeBps);
    const cauceFee = feeOf(price, LAUNCH_SETTINGS.cauceFeeBps);
    console.log(`[pool e2e] value ${before.value} -> ${after.value} (pool fee ${poolFee}), outside ${after.datum.outside}, cauce owed ${after.datum.cauceOwed}`);
    expect(after.payouts).toHaveLength(0); // collected
    expect(after.datum.outside).toBe(0n); // fronted 5, paid 5
    expect(after.datum.cauceOwed).toBe(cauceFee);
    expect(after.value - before.value).toBe(poolFee); // the shareholders' yield, exactly the pool fee
    expect(after.datum.shares).toBe(before.datum.shares);
    expect(ledger.get(orderHash)?.collectedTx).toBeTruthy();
  }, 400_000);
});
