import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { deserializeAddress, MeshWallet, type NetworkInput, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { createPublicClient, erc20Abi, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BASE_SEPOLIA_USDC } from "../base/config.js";
import { createSeller } from "../base/seller.js";
import { type Chain, fetchSettlement, launchCauce } from "../cauce-deploy.js";
import { hasBundledBlueprint } from "../contract.js";
import { launchMandateWallet, type MandateWallet } from "../mandate-wallet-deploy.js";
import { DEMO_CAPS } from "../mandate-wallet.js";
import { type ChainEnv, type ChainProvider, createProvider, resolveNetwork } from "../node.js";
import type { CauceDeployment } from "../pool.js";
import { MemoryLedger } from "../relayer/ledger.js";
import { usdToAtomic } from "../relayer/order.js";
import { createIntake } from "../relayer/server.js";
import { OrderBook, runLoop, wireRelayer } from "../relayer/wire.js";
import { deploySettings, waitForSettings } from "../settings-deploy.js";
import { parseCatalog } from "./catalog.js";
import { QuoteStore } from "./quotes.js";
import { createMcpApp } from "./server.js";
import { chainParts, relayerClient } from "./wire.js";

// The whole agent storefront (#19), every real piece but the wallet UI: an MCP
// client searches, quotes and buys; the buy locks from the agent's mandate
// wallet on a devnet; the relayer pays our own seller on Base Sepolia with
// real test USDC and releases. Runs only with a devnet in the .env seam AND an
// EVM key file in EVM_KEY_FILE; skips otherwise, so CI never spends anything.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const keyFile = (process.env.EVM_KEY_FILE ?? "").trim();
const enabled = indexerUrl !== "" && adminUrl !== "" && keyFile !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const TOKEN = "demo-token-0123456789";
// A test rate that turns a $0.002 call into 3 ADA, so the lock clears the ledger's minimum
// output while the real USDC spent stays at 0.002.
const LOVELACE_PER_USD = 1_500_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(enabled).sequential("search, quote and buy through MCP on a devnet and Base Sepolia", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let chain: Chain;
  let owner: MeshWallet; // launches Cauce
  let buyer: MeshWallet; // owns the agent's mandate wallet and gets refunds
  let agent: MeshWallet;
  let relayerWallet: MeshWallet;
  let deployment: CauceDeployment;
  let mandate: MandateWallet;
  let seller: Server;
  let intake: Server;
  let client: Client;
  const stop = new AbortController();
  const merchant = privateKeyToAccount(generatePrivateKey()).address;
  const ledger = new MemoryLedger();
  const base = createPublicClient({ chain: baseSepolia, transport: http() });
  const treasury = serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);
  const merchantUsdc = () => base.readContract({ address: BASE_SEPOLIA_USDC, abi: erc20Abi, functionName: "balanceOf", args: [merchant] });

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
    owner = await wallet("500");
    buyer = await wallet("300");
    agent = await wallet("50");
    relayerWallet = await wallet("100");
    const buyerAddress = await buyer.getChangeAddress();

    // Cauce: Settings, pool, settlement. Then the agent's mandate wallet, allow-listing that settlement.
    const settings = await deploySettings({ wallet: owner, provider, network, networkId: 0, applyDelayMs: 60_000 });
    await waitForSettings(provider, settings.settingsPolicy, 0);
    await sleep(11_000);
    deployment = (
      await launchCauce({
        chain,
        launcher: owner,
        networkId: 0,
        settingsPolicy: settings.settingsPolicy,
        relayer: deserializeAddress(await relayerWallet.getChangeAddress()).pubKeyHash,
        treasury,
        d0: 10n * ADA,
      })
    ).deployment;
    mandate = (
      await launchMandateWallet({
        owner: buyer,
        agentAddress: await agent.getChangeAddress(),
        provider,
        network,
        networkId: 0,
        caps: DEMO_CAPS,
        settlementHash: deployment.settlementHash,
        fund: 100n * ADA,
      })
    ).wallet;

    // The provider's API on Base Sepolia.
    seller = createSeller({ payTo: merchant, price: "$0.002" }).listen(0);
    await new Promise((r) => seller.once("listening", r));
    const sellerUrl = `http://127.0.0.1:${(seller.address() as { port: number }).port}/quote`;

    // The relayer: its intake over HTTP, and its loop.
    const book = new OrderBook();
    intake = createIntake(book, ledger).listen(0);
    await new Promise((r) => intake.once("listening", r));
    const relayerUrl = `http://127.0.0.1:${(intake.address() as { port: number }).port}`;
    const relayer = wireRelayer({
      chain,
      deployment,
      relayerWallet,
      evmPrivateKey: readFileSync(keyFile, "utf8").trim() as `0x${string}`,
      book,
      ledger,
      config: { maxPerOrder: usdToAtomic("0.01"), maxPerDay: usdToAtomic("0.05"), lovelacePerUsd: LOVELACE_PER_USD, minMarginMs: 60_000, releaseAttempts: 3, retryDelayMs: 3_000 },
      log: (l) => console.log(l),
    });
    void runLoop(relayer, 3_000, stop.signal, (l) => console.log(l));

    // The MCP server, and a real MCP client in front of it.
    const app = createMcpApp(
      {
        catalog: parseCatalog([{ id: "coffee-quote", name: "Coffee quotes", description: "A priced quote for a coffee order", resource: sellerUrl, payTo: merchant }]),
        quotes: new QuoteStore(),
        relayer: relayerClient(relayerUrl),
        ...chainParts({ provider, network, deployment, mandate, agent, buyerAddress }),
        now: () => Date.now(),
        config: { lovelacePerUsd: LOVELACE_PER_USD, minPriceLovelace: 2n * ADA, quoteTtlMs: 120_000, orderTtlMs: 5 * 60_000, waitMs: 120_000, pollMs: 3_000 },
      },
      TOKEN,
    );
    client = new Client({ name: "e2e", version: "1.0.0" }, { capabilities: {} });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
        fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
        requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
      }),
    );
  }, 400_000);

  afterAll(() => {
    stop.abort();
    seller?.close();
    intake?.close();
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as Record<string, any> | undefined };
  };

  it("an agent searches, quotes and buys: the relayer pays on Base and the agent gets the API's response", async () => {
    const found = await call("search", { query: "coffee" });
    expect(found.data!.apis[0].id).toBe("coffee-quote");

    const q = await call("quote", { apiId: "coffee-quote", params: { item: "flat white" } });
    expect(q.isError).toBe(false);
    expect(q.data!.price.lovelace).toBe("3000000"); // $0.002 at the test rate
    expect(q.data!.total.lovelace).toBe("3060000"); // + the 2% fees

    const before = await merchantUsdc();
    const bought = await call("buy", { quoteId: q.data!.quoteId });
    console.log(`[mcp e2e] ${bought.text}`, JSON.stringify(ledger.all().map((e) => ({ s: e.state, n: e.note }))));
    expect(bought.isError).toBe(false);
    expect(bought.data!.status).toBe("completed");
    expect(bought.data!.response).toMatchObject({ item: "flat white", price: "$0.002" });

    expect(await merchantUsdc()).toBe(before + 2000n);
    const receipt = await base.getTransactionReceipt({ hash: `0x${bought.data!.baseTxHash}` });
    expect(receipt.status).toBe("success");
    expect((await fetchSettlement(provider, deployment)).orders).toHaveLength(0); // released: nothing left locked

    const again = await call("buy", { quoteId: q.data!.quoteId });
    expect(again.isError).toBe(true); // a quote buys once
  }, 400_000);

  it("a quote for a seller that changed its address is refused: nothing is locked", async () => {
    const rogue = createSeller({ payTo: privateKeyToAccount(generatePrivateKey()).address, price: "$0.002" }).listen(0);
    await new Promise((r) => rogue.once("listening", r));
    try {
      const url = `http://127.0.0.1:${(rogue.address() as { port: number }).port}/quote`;
      // register a catalog entry that points at the rogue seller but claims the merchant's address
      const app = createMcpApp(
        {
          catalog: parseCatalog([{ id: "rogue", name: "Rogue", description: "Asks for another address", resource: url, payTo: merchant }]),
          quotes: new QuoteStore(),
          relayer: relayerClient("http://127.0.0.1:1"),
          ...chainParts({ provider, network, deployment, mandate, agent, buyerAddress: await buyer.getChangeAddress() }),
          now: () => Date.now(),
          config: { lovelacePerUsd: LOVELACE_PER_USD, minPriceLovelace: 2n * ADA, quoteTtlMs: 120_000, orderTtlMs: 300_000, waitMs: 1_000, pollMs: 500 },
        },
        TOKEN,
      );
      const c = new Client({ name: "e2e2", version: "1.0.0" }, { capabilities: {} });
      await c.connect(
        new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
          fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
          requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
        }),
      );
      const r = await c.callTool({ name: "quote", arguments: { apiId: "rogue" } });
      expect(r.isError).toBe(true);
      expect((r.content as { text: string }[])[0]!.text).toMatch(/address other than the one its provider registered/);
    } finally {
      rogue.close();
    }
  }, 120_000);
});
