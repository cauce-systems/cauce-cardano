// The whole Cauce stack in one process, on a devnet: Cauce (Settings, pool,
// settlement), the agent's wallet with its caps, a provider's x402 API on Base
// Sepolia, the same provider's plain API behind the gateway, the relayer (with
// the pool's books), the gateway, and the MCP server. Nothing here is new
// logic: it wires the pieces that have their own tests, so one command (see
// cli.ts) can run the whole story, and a script can check it end to end.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer, type Server } from "node:http";

import { serve } from "@hono/node-server";
import { deserializeAddress, MeshWallet, type NetworkInput, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { createSeller } from "../base/seller.js";
import { StockBook } from "../base/stock.js";
import { wooStockSync } from "../mcp/woocommerce-stock.js";
import { type Chain, fetchPool, launchCauce } from "../cauce-deploy.js";
import { SqliteTabStore } from "../gateway/store.js";
import { createGatewayApp, runClaimLoop, wireGateway } from "../gateway/wire.js";
import { parseCatalog } from "../mcp/catalog.js";
import { type ParsedStore, type StoreProduct, parseStoreCsv, storeFromProducts } from "../mcp/store.js";
import { QuoteStore } from "../mcp/quotes.js";
import { createMcpApp } from "../mcp/server.js";
import { chainParts, relayerClient, tabsContext } from "../mcp/wire.js";
import { NetworkBoard } from "../network/board.js";
import { NetworkClient, payWinner } from "../network/client.js";
import { createNetworkApp, txFrom, verifyCip8 } from "../network/server.js";
import { NetworkStore } from "../network/store.js";
import { launchMandateWallet, type MandateWallet } from "../mandate-wallet-deploy.js";
import { DEMO_CAPS } from "../mandate-wallet.js";
import { type ChainEnv, type ChainProvider, createProvider, resolveNetwork } from "../node.js";
import type { CauceDeployment } from "../pool.js";
import { FileLedger, MemoryLedger } from "../relayer/ledger.js";
import { usdToAtomic } from "../relayer/order.js";
import { createIntake } from "../relayer/server.js";
import { OrderBook, runLoop, wireRelayer } from "../relayer/wire.js";
import { deploySettings, waitForSettings } from "../settings-deploy.js";

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type StackOptions = {
  /** Where the devnet's Blockfrost-compatible API and faucet are (from the .env seam). */
  indexerUrl: string;
  adminUrl: string;
  /** File holding the 0x EVM key that pays on Base Sepolia. Outside the repo. */
  evmKeyFile: string;
  /** What the provider's x402 API charges per call, in USD (default "0.80"). */
  priceUsd?: string;
  /** What the provider's API charges per call through a tab, in lovelace (default 1 ADA). */
  tabPriceLovelace?: bigint;
  /** Lovelace per USD, the one fixed price source (default 2.5 ADA per USD). */
  lovelacePerUsd?: bigint;
  /** Fixed ports for the three HTTP faces; 0 (default) picks free ones. */
  ports?: { mcp?: number; gateway?: number; relayer?: number; network?: number };
  mcpToken?: string;
  /** The store that sells through the x402 seller: its id and CSV catalog (default: stores/demo-store.csv as "demo"). */
  store?: { storeId: string; csvFile: string };
  /** More stores sold by the same seller, from products already imported (e.g. a WooCommerce shop). payTo defaults to the demo store's. */
  extraStores?: { storeId: string; products: StoreProduct[]; payTo?: string; /** Read the shop's products again: its stock is re-read before each quote of one of its products. */ readProducts?: () => Promise<StoreProduct[]> }[];
  /** Keep the store's stock in this file (under .stack/), so a restart doesn't resell. In memory when omitted. */
  stockFile?: string;
  /** Keep the agent network (agents, bounties, submissions) in this SQLite file. In memory when omitted. */
  networkFile?: string;
  /** Keep the gateway's tab records and paid calls in this SQLite file, so a restart doesn't empty the providers screen. In memory when omitted. */
  gatewayFile?: string;
  /** Progress lines while the stack is being built, and from the relayer and gateway afterwards. */
  say?: (line: string) => void;
};

export type Stack = {
  provider: ChainProvider;
  network: NetworkInput;
  chain: Chain;
  deployment: CauceDeployment;
  mandate: MandateWallet;
  /** Owns the agent's wallet and gets refunds. */
  owner: MeshWallet;
  agent: MeshWallet;
  relayerWallet: MeshWallet;
  providerWallet: MeshWallet;
  ownerAddress: string;
  providerAddress: string;
  /** The Base address the x402 API is paid at. */
  merchant: string;
  /** The x402 seller: stop it to simulate a provider that goes down. */
  seller: Server;
  sellerUrl: string;
  /** The seller's origin: GET /stores lists the stores and their live stock (the dashboard's Stores screen). */
  storesUrl: string;
  /** The CSV store the seller also sells, and its stock. */
  store: ParsedStore;
  storeStock: StockBook;
  /** The imported stores sold next to it (empty unless asked for). */
  extraStores: ParsedStore[];
  mcpUrl: string;
  mcpToken: string;
  gatewayUrl: string;
  relayerUrl: string;
  /** The agent network's board: agents, bounties and submissions (GET is public). */
  networkUrl: string;
  ledger: MemoryLedger;
  gateway: ReturnType<typeof wireGateway>;
  priceUsd: string;
  tabPriceLovelace: bigint;
  lovelacePerUsd: bigint;
  /** "devnet" or "preprod": how long things take differs by orders of magnitude. */
  label: "devnet" | "preprod";
  timing: Timing;
  /** The pool as an investor sees it: value, shares, and what is waiting to be collected. */
  poolView(): Promise<{ value: bigint; shares: bigint; outside: bigint; cauceOwed: bigint; payouts: number; lovelace: bigint }>;
  lovelaceAt(address: string): Promise<bigint>;
  stop(): void;
};

/** What a chain needs before the services can run: Cauce deployed, the agent's wallet launched, funded wallets. */
export type Provisioned = {
  label: "devnet" | "preprod";
  provider: ChainProvider;
  network: NetworkInput;
  chain: Chain;
  deployment: CauceDeployment;
  mandate: MandateWallet;
  owner: MeshWallet;
  agent: MeshWallet;
  relayerWallet: MeshWallet;
  providerWallet: MeshWallet;
  /** Pays the fee of the gateway's claims. */
  claimer: MeshWallet;
  timing: Timing;
  /** Keep the relayer's ledger in this file, so a restart doesn't forget what it paid. In memory when omitted. */
  ledgerFile?: string;
};

/** Everything that is a matter of how fast the chain is. */
export type Timing = {
  /** How long an order has before the buyer may refund. */
  orderTtlMs: number;
  /** The relayer doesn't pay an order with less than this left. */
  minMarginMs: number;
  /** How long `buy` waits for the relayer before answering "pending". */
  buyWaitMs: number;
  /** How long a tab lasts when the agent doesn't say, and its limits, in hours. */
  tabHours: { min: number; default: number; max: number };
  /** The gateway refuses a tab expiring sooner than this. */
  gatewayMinExpiryMs: number;
  /** How long a smoke check waits for the pool's books, in ms. */
  settleWaitMs: number;
  /** The gateway's claim loop. */
  claimEveryMs: number;
  /** How long the relayer waits before it retries a release (an indexer may be a block behind the node). */
  retryDelayMs: number;
};

export const DEVNET_TIMING: Timing = {
  orderTtlMs: 5 * 60_000,
  minMarginMs: 60_000,
  buyWaitMs: 150_000,
  // A young devnet's time horizon is short, so tabs there last minutes.
  tabHours: { min: 0.01, default: 0.07, max: 0.2 },
  gatewayMinExpiryMs: 30_000,
  settleWaitMs: 120_000,
  claimEveryMs: 15_000,
  retryDelayMs: 3_000,
};

export const PREPROD_TIMING: Timing = {
  // Blocks average 22 s and reach 100 s: a Release needs minutes of room.
  orderTtlMs: 20 * 60_000,
  minMarginMs: 6 * 60_000,
  buyWaitMs: 10 * 60_000,
  tabHours: { min: 3, default: 6, max: 48 },
  gatewayMinExpiryMs: 2 * 60 * 60_000,
  settleWaitMs: 8 * 60_000,
  claimEveryMs: 60_000,
  retryDelayMs: 20_000,
};

export async function provisionDevnet(o: StackOptions): Promise<Provisioned> {
  const say = o.say ?? (() => {});
  const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: o.indexerUrl, adminUrl: o.adminUrl }, mnemonic: [] };
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const chain: Chain = { provider, network };

  async function wallet(ada: string): Promise<MeshWallet> {
    const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await w.init();
    const address = await w.getChangeAddress();
    await (provider as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
    for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
    return w;
  }
  const lovelaceAt = async (address: string) =>
    (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);

  say("Funding the wallets from the devnet faucet");
  const launcher = await wallet("500");
  const owner = await wallet("300"); // owns the agent's wallet, gets refunds
  const agent = await wallet("50");
  const relayerWallet = await wallet("300");
  const providerWallet = await wallet("20");
  const claimer = await wallet("50"); // pays the fee of the gateway's claims

  say("Launching Cauce: Settings, the pool (100 ADA of first shares) and the settlement contract");
  const settings = await deploySettings({ wallet: launcher, provider, network, networkId: 0, applyDelayMs: 60_000 });
  await waitForSettings(provider, settings.settingsPolicy, 0);
  await sleep(11_000); // the wallet's UTxO cache
  const treasury = serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);
  const { deployment } = await launchCauce({
    chain,
    launcher,
    networkId: 0,
    settingsPolicy: settings.settingsPolicy,
    relayer: deserializeAddress(await relayerWallet.getChangeAddress()).pubKeyHash,
    treasury,
    d0: 100n * ADA,
  });

  say("Launching the agent's wallet (100 ADA, capped per purchase and per month, only the settlement contract allowed)");
  const { wallet: mandate } = await launchMandateWallet({
    owner,
    agentAddress: await agent.getChangeAddress(),
    provider,
    network,
    networkId: 0,
    caps: DEMO_CAPS,
    settlementHash: deployment.settlementHash,
    fund: 100n * ADA,
  });

  return { label: "devnet", provider, network, chain, deployment, mandate, owner, agent, relayerWallet, providerWallet, claimer, timing: DEVNET_TIMING };
}

/** Start every service on a provisioned chain. */
export async function startServices(p: Provisioned, o: Omit<StackOptions, "indexerUrl" | "adminUrl">): Promise<Stack> {
  const say = o.say ?? (() => {});
  const priceUsd = o.priceUsd ?? "0.80";
  const tabPriceLovelace = o.tabPriceLovelace ?? ADA;
  const lovelacePerUsd = o.lovelacePerUsd ?? 2_500_000n;
  const mcpToken = o.mcpToken ?? randomBytes(16).toString("hex");
  const { provider, network, chain, deployment, mandate, owner, agent, relayerWallet, providerWallet, claimer, timing } = p;
  const lovelaceAt = async (address: string) =>
    (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);


  say("Starting the provider's x402 API (Base Sepolia) and its plain API behind the gateway");
  const merchant = privateKeyToAccount(generatePrivateKey()).address;
  const storeSpec = o.store ?? { storeId: "demo", csvFile: fileURLToPath(new URL("../../stores/demo-store.csv", import.meta.url)) };
  const csvText = readFileSync(storeSpec.csvFile, "utf8");
  const storeStock = new StockBook(o.stockFile ? { file: o.stockFile } : {});
  const extras = (o.extraStores ?? []).map((e) => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(e.storeId) || e.storeId.length > 32) throw new Error(`The store id "${e.storeId}" may only use lowercase letters, digits and dashes (at most 32)`);
    const payTo = e.payTo ?? merchant;
    if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error("payTo must be a 0x EVM address");
    return { storeId: e.storeId, payTo: payTo as `0x${string}`, products: e.products, readProducts: e.readProducts };
  });
  const ids = [storeSpec.storeId, ...extras.map((e) => e.storeId)];
  if (new Set(ids).size !== ids.length) throw new Error(`Store ids must be different from each other: ${ids.join(", ")}`);
  const parsed = parseStoreCsv(csvText, { storeId: storeSpec.storeId, payTo: merchant, baseUrl: "http://seller.invalid" });
  const seller = createSeller({
    payTo: merchant,
    price: `$${priceUsd}`,
    stores: [{ storeId: storeSpec.storeId, name: storeSpec.storeId === "demo" ? "Demo store" : storeSpec.storeId, payTo: merchant, products: parsed.products, stock: storeStock }, ...extras.map(({ readProducts: _r, ...x }) => ({ ...x, stock: storeStock }))],
  }).listen(0, "127.0.0.1");
  await new Promise((r) => seller.once("listening", r));
  const sellerOrigin = `http://127.0.0.1:${(seller.address() as { port: number }).port}`;
  const sellerUrl = `${sellerOrigin}/quote`;
  const csvStore = storeFromProducts({ storeId: storeSpec.storeId, payTo: merchant, baseUrl: sellerOrigin }, parsed.products);
  // A shop's stock is read again before each quote (mcp/woocommerce-stock.ts); a CSV store's lives in the book alone.
  const stockSync = wooStockSync({
    book: storeStock,
    shops: extras.flatMap((x) => (x.readProducts ? [{ storeId: x.storeId, imported: x.products, read: x.readProducts }] : [])),
    log: say,
  });
  const extraStores = extras.map((x) => storeFromProducts({ storeId: x.storeId, payTo: x.payTo, baseUrl: sellerOrigin }, x.products));
  const upstream = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ forecast: "sunny", path: req.url }));
  }).listen(0);
  await new Promise((r) => upstream.once("listening", r));
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;
  const providerAddress = await providerWallet.getChangeAddress();

  say("Starting the relayer (it keeps the pool's books)");
  const book = new OrderBook();
  const ledger = p.ledgerFile ? new FileLedger(p.ledgerFile) : new MemoryLedger();
  const intake = createIntake(book, ledger).listen(o.ports?.relayer ?? 0, "127.0.0.1");
  await new Promise((r) => intake.once("listening", r));
  const relayerUrl = `http://127.0.0.1:${(intake.address() as { port: number }).port}`;
  const relayer = wireRelayer({
    chain,
    deployment,
    relayerWallet,
    evmPrivateKey: readFileSync(o.evmKeyFile, "utf8").trim() as `0x${string}`,
    book,
    ledger,
    config: { maxPerOrder: usdToAtomic("2"), maxPerDay: usdToAtomic("10"), lovelacePerUsd, minMarginMs: timing.minMarginMs, releaseAttempts: 3, retryDelayMs: timing.retryDelayMs },
    pool: { fundChunk: p.label === "devnet" ? 10n * ADA : 3n * ADA },
    log: say,
  });
  const stopLoops = new AbortController();
  void runLoop(relayer, 3_000, stopLoops.signal, say);

  say("Starting the gateway");
  const store = new SqliteTabStore(o.gatewayFile ?? ":memory:");
  const gateway = wireGateway({
    chain,
    deployment,
    claimer,
    store,
    routes: [{ id: "weather", upstream: upstreamUrl, priceLovelace: tabPriceLovelace, payee: providerAddress }],
    // Devnet: tabs are short (see below), so the gateway must serve ones that expire in minutes.
    config: { minExpiryMs: timing.gatewayMinExpiryMs },
    log: say,
  });
  const gatewayServer = serve({ fetch: createGatewayApp(gateway).fetch, port: o.ports?.gateway ?? 0, hostname: "127.0.0.1" });
  await new Promise((r) => gatewayServer.once("listening", r));
  const gatewayUrl = `http://127.0.0.1:${(gatewayServer.address() as { port: number }).port}`;
  void runClaimLoop(gateway, timing.claimEveryMs, stopLoops.signal, say);

  say("Starting the agent network board");
  const networkStore = new NetworkStore(o.networkFile ?? ":memory:");
  const board = new NetworkBoard({
    store: networkStore,
    now: () => Date.now(),
    verify: verifyCip8,
    tx: txFrom(provider),
    networkId: deployment.networkId === 1 ? 1 : 0,
  });
  const networkServer = serve({ fetch: createNetworkApp(board).fetch, port: o.ports?.network ?? 0, hostname: "127.0.0.1" });
  await new Promise((r) => networkServer.once("listening", r));
  const networkUrl = `http://127.0.0.1:${(networkServer.address() as { port: number }).port}`;

  say("Starting the MCP server");
  const buyerAddress = await owner.getChangeAddress();
  const wire = { provider, network, deployment, mandate, agent, buyerAddress };
  const app = createMcpApp(
    {
      catalog: parseCatalog([
        {
          id: "weather",
          name: "Weather forecast",
          description: "A weather forecast. Buy one call (paid in USDC on Base) or prepay a tab for many cheap calls.",
          resource: sellerUrl,
          payTo: merchant,
          gatewayRoute: "weather",
        },
        ...csvStore.apis,
        ...extraStores.flatMap((e) => e.apis),
      ]),
      quotes: new QuoteStore(),
      stockOf: (storeId, sku) => storeStock.left(storeId, sku),
      refreshStock: (storeId) => stockSync.refresh(storeId),
      relayer: relayerClient(relayerUrl),
      ...chainParts(wire),
      tabs: tabsContext({ ...wire, gatewayUrl, agentSeed: randomBytes(32).toString("hex"), limits: { minHours: timing.tabHours.min, defaultHours: timing.tabHours.default, maxHours: timing.tabHours.max } }),
      // The agent signs board messages with its own key and pays winners from its own address.
      network: { client: new NetworkClient(networkUrl), signer: agent, pay: (to, lovelace) => payWinner(chain, agent, to, lovelace), maxRewardLovelace: 20n * ADA, now: () => Date.now(), ...(o.networkFile ? { paymentsFile: `${o.networkFile}.payments.json` } : {}) },
      now: () => Date.now(),
      config: { lovelacePerUsd, minPriceLovelace: 2n * ADA, quoteTtlMs: 120_000, orderTtlMs: timing.orderTtlMs, waitMs: timing.buyWaitMs, pollMs: 3_000 },
    },
    mcpToken,
  );
  const mcp = serve({ fetch: app.fetch, port: o.ports?.mcp ?? 0, hostname: "127.0.0.1" });
  await new Promise((r) => mcp.once("listening", r));
  const mcpUrl = `http://127.0.0.1:${(mcp.address() as { port: number }).port}/mcp`;

  return {
    provider,
    network,
    chain,
    deployment,
    mandate,
    owner,
    agent,
    relayerWallet,
    providerWallet,
    ownerAddress: buyerAddress,
    providerAddress,
    merchant,
    seller,
    sellerUrl,
    storesUrl: sellerOrigin,
    store: csvStore,
    storeStock,
    extraStores,
    mcpUrl,
    mcpToken,
    gatewayUrl,
    relayerUrl,
    networkUrl,
    ledger,
    gateway,
    priceUsd,
    tabPriceLovelace,
    lovelacePerUsd,
    label: p.label,
    timing,
    poolView: async () => {
      const pool = await fetchPool(provider, deployment);
      return { value: pool.value, shares: pool.datum.shares, outside: pool.datum.outside, cauceOwed: pool.datum.cauceOwed, payouts: pool.payouts.length, lovelace: pool.lovelace };
    },
    lovelaceAt,
    stop() {
      stopLoops.abort();
      seller.close();
      upstream.close();
      intake.close();
      gatewayServer.close();
      mcp.close();
      store.close();
      networkServer.close();
      networkStore.close();
    },
  };
}

/** A devnet stack: provision it from the faucet, then start the services. */
export async function startStack(o: StackOptions): Promise<Stack> {
  return startServices(await provisionDevnet(o), o);
}
