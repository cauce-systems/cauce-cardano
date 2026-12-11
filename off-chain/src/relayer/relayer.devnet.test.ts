import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";

import { deserializeAddress, MeshWallet, type NetworkInput, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { createPublicClient, erc20Abi, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BASE_SEPOLIA_USDC } from "../base/config.js";
import { createSeller } from "../base/seller.js";
import { type Chain, fetchSettlement, launchCauce, lockOrder } from "../cauce-deploy.js";
import { hasBundledBlueprint } from "../contract.js";
import { type OrderDatum, orderLockLovelace } from "../mandate-wallet.js";
import { type ChainEnv, type ChainProvider, createProvider, resolveNetwork } from "../node.js";
import type { CauceDeployment } from "../pool.js";
import { deploySettings, waitForSettings } from "../settings-deploy.js";
import { LAUNCH_SETTINGS } from "../settings.js";
import { MemoryLedger } from "./ledger.js";
import { type OffchainOrder, usdToAtomic } from "./order.js";
import { OrderBook, wireRelayer } from "./wire.js";

// The whole relayer loop (#17): a buyer locks an order on a Cardano devnet,
// the relayer pays our own x402 seller on Base Sepolia with real test USDC,
// then releases the order. Runs only with a devnet in the .env seam AND an EVM
// key file with Base Sepolia test USDC in EVM_KEY_FILE; skips otherwise, so CI
// never spends anything.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const keyFile = (process.env.EVM_KEY_FILE ?? "").trim();
const enabled = indexerUrl !== "" && adminUrl !== "" && keyFile !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(enabled).sequential("relayer on a devnet and Base Sepolia", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let chain: Chain;
  let buyer: MeshWallet;
  let relayerWallet: MeshWallet;
  let buyerAddress: string;
  let deployment: CauceDeployment;
  let seller: Server;
  let sellerUrl: string;
  const merchant = privateKeyToAccount(generatePrivateKey()).address; // receives the USDC
  const book = new OrderBook();
  const ledger = new MemoryLedger();
  const base = createPublicClient({ chain: baseSepolia, transport: http() });
  const treasury = serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);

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

  const merchantUsdc = () =>
    base.readContract({ address: BASE_SEPOLIA_USDC, abi: erc20Abi, functionName: "balanceOf", args: [merchant] });

  /** Register the off-chain order and lock it on Cardano; the datum carries its hash. */
  async function lock(off: OffchainOrder, price = 5n * ADA) {
    const orderHash = book.register(off);
    const datum: OrderDatum = { buyer: buyerAddress, orderHash, price, deadline: BigInt(Date.now() + 10 * 60_000) };
    const lovelace = orderLockLovelace(price, LAUNCH_SETTINGS.poolFeeBps, LAUNCH_SETTINGS.cauceFeeBps);
    const locked = await lockOrder({ chain, deployment, buyer, order: datum, lovelace });
    return { orderHash, ref: locked.order, lovelace };
  }

  const relayer = () =>
    wireRelayer({
      chain,
      deployment,
      relayerWallet,
      evmPrivateKey: readFileSync(keyFile, "utf8").trim() as `0x${string}`,
      book,
      ledger,
      config: {
        maxPerOrder: usdToAtomic("0.01"),
        maxPerDay: usdToAtomic("0.05"),
        lovelacePerUsd: 1_000_000n, // 1 ADA per USD: the 5 ADA locks cover every amount here
        minMarginMs: 3 * 60_000,
        releaseAttempts: 3,
        retryDelayMs: 3_000,
      },
      log: (l) => console.log(l),
    });

  beforeAll(async () => {
    const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] };
    provider = createProvider(env.provider);
    network = await resolveNetwork(env, provider);
    chain = { provider, network };
    buyer = await wallet("500");
    relayerWallet = await wallet("100");
    buyerAddress = await buyer.getChangeAddress();

    seller = createSeller({ payTo: merchant, price: "$0.001" }).listen(0);
    await new Promise((r) => seller.once("listening", r));
    sellerUrl = `http://127.0.0.1:${(seller.address() as { port: number }).port}/quote`;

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

  const stillLocked = async (txHash: string) =>
    (await fetchSettlement(provider, deployment)).orders.some((o) => o.utxo.input.txHash === txHash);

  it("pays the seller on Base Sepolia, then releases the order on Cardano", async () => {
    const before = await merchantUsdc();
    const { orderHash, ref } = await lock({ resource: `${sellerUrl}?item=coffee`, payTo: merchant, amountUsd: "0.001", quoteId: "e2e-ok" });

    const out = await relayer().tick();
    expect(out.find((o) => o.orderHash === orderHash)?.outcome).toBe("released");

    const entry = ledger.get(orderHash)!;
    expect(entry.state).toBe("released");
    expect(entry.baseTxHash).toMatch(/^[0-9a-f]{64}$/);
    const receipt = await base.getTransactionReceipt({ hash: `0x${entry.baseTxHash}` });
    expect(receipt.status).toBe("success");
    expect(await merchantUsdc()).toBe(before + 1000n);
    expect(await stillLocked(ref.txHash)).toBe(false); // released: the order left the settlement address
    console.log(`[e2e] base tx 0x${entry.baseTxHash}, cardano release ${entry.cardanoTxHash}`);
  }, 300_000);

  it("a payment that fails on Base cancels the order and returns the buyer's money", async () => {
    const before = await merchantUsdc();
    const { orderHash, ref, lovelace } = await lock({
      resource: "http://127.0.0.1:9/quote", // nothing listens here
      payTo: merchant,
      amountUsd: "0.001",
      quoteId: "e2e-fail",
    });
    const buyerBefore = await lovelaceAt(buyerAddress);

    const out = await relayer().tick();
    expect(out.find((o) => o.orderHash === orderHash)?.outcome).toBe("cancelled:payment-failed");
    expect(ledger.get(orderHash)?.state).toBe("cancelled");
    expect(await stillLocked(ref.txHash)).toBe(false);
    expect(await lovelaceAt(buyerAddress)).toBe(buyerBefore + lovelace);
    expect(await merchantUsdc()).toBe(before); // nothing was paid
  }, 300_000);

  it("an order over the per-order cap is cancelled without spending on Base", async () => {
    const before = await merchantUsdc();
    const { orderHash, ref } = await lock({ resource: `${sellerUrl}?item=big`, payTo: merchant, amountUsd: "0.02", quoteId: "e2e-cap" });
    const out = await relayer().tick();
    expect(out.find((o) => o.orderHash === orderHash)?.outcome).toBe("cancelled:over-order-cap");
    expect(await stillLocked(ref.txHash)).toBe(false);
    expect(await merchantUsdc()).toBe(before);
  }, 300_000);

  it("a seller that charges more than the order allows is refused before any signature", async () => {
    const pricey = createSeller({ payTo: merchant, price: "$0.005" }).listen(0);
    await new Promise((r) => pricey.once("listening", r));
    const url = `http://127.0.0.1:${(pricey.address() as { port: number }).port}/quote`;
    try {
      const before = await merchantUsdc();
      const { orderHash, ref } = await lock({ resource: `${url}?item=x`, payTo: merchant, amountUsd: "0.001", quoteId: "e2e-overcharge" });
      const out = await relayer().tick();
      expect(out.find((o) => o.orderHash === orderHash)?.outcome).toBe("cancelled:payment-failed");
      expect(await stillLocked(ref.txHash)).toBe(false);
      expect(await merchantUsdc()).toBe(before);
    } finally {
      pricey.close();
    }
  }, 300_000);

  async function lovelaceAt(address: string): Promise<bigint> {
    const utxos = await provider.fetchAddressUTxOs(address);
    return utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);
  }
});
