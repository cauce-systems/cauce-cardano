import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { serve } from "@hono/node-server";
import { deserializeAddress, MeshWallet, type NetworkInput, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Chain, fetchSettlement, launchCauce } from "../cauce-deploy.js";
import { hasBundledBlueprint } from "../contract.js";
import { SqliteTabStore } from "../gateway/store.js";
import { createGatewayApp, wireGateway } from "../gateway/wire.js";
import { launchMandateWallet, type MandateWallet } from "../mandate-wallet-deploy.js";
import { DEMO_CAPS, feeOf } from "../mandate-wallet.js";
import { type ChainEnv, type ChainProvider, createProvider, resolveNetwork } from "../node.js";
import type { CauceDeployment } from "../pool.js";
import { deploySettings, waitForSettings } from "../settings-deploy.js";
import { LAUNCH_SETTINGS } from "../settings.js";
import { parseCatalog } from "./catalog.js";
import { QuoteStore } from "./quotes.js";
import { createMcpApp } from "./server.js";
import { chainParts, relayerClient, tabsContext } from "./wire.js";

// The agent's side of a prepaid tab (#19 + #21), on a devnet with no Base
// payment (tabs pay the provider on Cardano): an MCP client opens a tab from
// the agent's wallet (its caps apply), calls the provider's API through the
// gateway with vouchers the server signs, and the gateway claims in a batch.
// Runs when the .env seam names a devnet; skips otherwise.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const TOKEN = "demo-token-0123456789";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(onDevnet).sequential("prepaid tabs through MCP and the gateway on a devnet", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let chain: Chain;
  let launcher: MeshWallet;
  let buyer: MeshWallet;
  let agent: MeshWallet;
  let relayerWallet: MeshWallet;
  let providerWallet: MeshWallet;
  let claimer: MeshWallet;
  let payeeAddress: string;
  let deployment: CauceDeployment;
  let mandate: MandateWallet;
  let upstream: Server;
  let gatewayServer: ReturnType<typeof serve>;
  let gateway: ReturnType<typeof wireGateway>;
  let client: Client;
  let upstreamCalls = 0;
  const store = new SqliteTabStore(":memory:");
  const agentSeed = randomBytes(32).toString("hex");
  const treasury = serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);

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
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as Record<string, any> | undefined };
  };

  beforeAll(async () => {
    const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] };
    provider = createProvider(env.provider);
    network = await resolveNetwork(env, provider);
    chain = { provider, network };
    launcher = await wallet("500");
    buyer = await wallet("300");
    agent = await wallet("50");
    relayerWallet = await wallet("50");
    providerWallet = await wallet("20");
    claimer = await wallet("50");
    payeeAddress = await providerWallet.getChangeAddress();

    const settings = await deploySettings({ wallet: launcher, provider, network, networkId: 0, applyDelayMs: 60_000 });
    await waitForSettings(provider, settings.settingsPolicy, 0);
    await sleep(11_000);
    deployment = (
      await launchCauce({
        chain,
        launcher,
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

    upstream = createServer((req, res) => {
      upstreamCalls++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ forecast: "sunny", path: req.url }));
    }).listen(0);
    await new Promise((r) => upstream.once("listening", r));
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;

    gateway = wireGateway({
      chain,
      deployment,
      claimer,
      store,
      routes: [{ id: "weather", upstream: upstreamUrl, priceLovelace: ADA, payee: payeeAddress }],
      // A short-lived tab so the claim's validity window ends at its expiry: this devnet's time horizon is short.
      config: { minExpiryMs: 30_000 },
      log: (l) => console.log(l),
    });
    gatewayServer = serve({ fetch: createGatewayApp(gateway).fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise((r) => gatewayServer.once("listening", r));
    const gatewayUrl = `http://127.0.0.1:${(gatewayServer.address() as { port: number }).port}`;

    const wire = { provider, network, deployment, mandate, agent, buyerAddress: await buyer.getChangeAddress() };
    const app = createMcpApp(
      {
        catalog: parseCatalog([
          { id: "weather", name: "Weather", description: "Forecast for a city", resource: "http://127.0.0.1:1/unused", payTo: "0x000000000000000000000000000000000000dEaD", gatewayRoute: "weather" },
        ]),
        quotes: new QuoteStore(),
        relayer: relayerClient("http://127.0.0.1:1"),
        ...chainParts(wire),
        tabs: tabsContext({ ...wire, gatewayUrl, agentSeed, limits: { minHours: 0.01 } }),
        now: () => Date.now(),
        config: { lovelacePerUsd: 2_500_000n, minPriceLovelace: 2n * ADA, quoteTtlMs: 120_000, orderTtlMs: 300_000, waitMs: 1_000, pollMs: 500 },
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
    upstream?.close();
    gatewayServer?.close();
    store.close();
  });

  it("opens a tab from the agent's wallet, makes six calls, and the gateway claims them in one batch", async () => {
    const walletBefore = await lovelaceAt(mandate.walletAddress);
    const opened = await call("open_tab", { apiId: "weather", balanceAda: 20, hours: 0.07 }); // about 4 minutes
    console.log(`[tabs e2e] ${opened.text}`);
    expect(opened.isError).toBe(false);
    expect(opened.data).toMatchObject({ status: "opened", pricePerCall: "1.000000 ADA", callsCovered: 20 });
    // The tab's money came out of the wallet (balance + 3 ADA reserve), under its caps.
    expect(walletBefore - (await lovelaceAt(mandate.walletAddress))).toBe(23n * ADA);
    const { tabs } = await fetchSettlement(provider, deployment);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]!.tab.payee).toBe(payeeAddress);
    expect(tabs[0]!.tab.owner).toBe(await buyer.getChangeAddress());

    for (let n = 1; n <= 6; n++) {
      const r = await call("call_api", { apiId: "weather", path: "forecast", params: { city: "Buenos Aires" } });
      expect(r.isError).toBe(false);
      expect(r.data!.response).toMatchObject({ forecast: "sunny", path: "/v1/forecast?city=Buenos+Aires" });
      expect(r.data!.callsLeft).toBe(20 - n);
    }
    expect(upstreamCalls).toBe(6);

    const before = await lovelaceAt(payeeAddress);
    const out = await gateway.claimDue();
    expect(out).toHaveLength(1);
    expect(out[0]?.outcome).toBe("claimed");
    const fee = feeOf(6n * ADA, LAUNCH_SETTINGS.cauceFeeBps);
    expect((await lovelaceAt(payeeAddress)) - before).toBe(6n * ADA - fee); // the provider got 6 ADA minus Cauce's 1%
    expect((await fetchSettlement(provider, deployment)).tabs[0]!.tab.claimed).toBe(6n * ADA);

    // The tab keeps working after the claim.
    expect((await call("call_api", { apiId: "weather" })).isError).toBe(false);
  }, 400_000);

  it("a tab can't hold more than the wallet's caps allow", async () => {
    const r = await call("open_tab", { apiId: "weather", balanceAda: 10_000 });
    expect(r.isError).toBe(true); // the tool's own limit refuses it before the wallet does
  }, 60_000);
});
