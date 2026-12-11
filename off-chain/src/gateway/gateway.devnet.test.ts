import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";

import { deserializeAddress, MeshWallet, type NetworkInput, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Chain, fetchSettlement, launchCauce, openTab } from "../cauce-deploy.js";
import { hasBundledBlueprint } from "../contract.js";
import { feeOf } from "../mandate-wallet.js";
import { type ChainEnv, type ChainProvider, createProvider, resolveNetwork } from "../node.js";
import type { CauceDeployment } from "../pool.js";
import { deploySettings, waitForSettings } from "../settings-deploy.js";
import { LAUNCH_SETTINGS } from "../settings.js";
import { agentVkeyOf } from "../voucher-sign.js";
import { voucherHeaders } from "./client.js";
import { SqliteTabStore } from "./store.js";
import { createGatewayApp, wireGateway } from "./wire.js";

// The gateway (#21) against a running devnet: an agent opens a prepaid tab,
// calls a provider's API through the gateway with signed vouchers, and the
// gateway claims in one batch. Runs when the .env seam names a devnet;
// skips otherwise, so CI without one stays green.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(onDevnet).sequential("API gateway on the devnet", () => {
  let provider: ChainProvider;
  let network: NetworkInput;
  let chain: Chain;
  let launcher: MeshWallet;
  let relayer: MeshWallet;
  let owner: MeshWallet; // the agent's owner: opens the tab
  let payeeWallet: MeshWallet; // the API provider
  let claimer: MeshWallet; // the gateway's fee payer
  let payeeAddress: string;
  let deployment: CauceDeployment;
  let upstream: Server;
  let upstreamCalls = 0;
  let app: ReturnType<typeof createGatewayApp>;
  let gateway: ReturnType<typeof wireGateway>;
  let tab: { txHash: string; outputIndex: number };
  let tabDatum: { payee: string; tabId: { txHash: string; outputIndex: number } };
  const agentSeed = randomBytes(32).toString("hex");
  const treasury = serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);
  const store = new SqliteTabStore(":memory:");

  async function wallet(ada: string): Promise<MeshWallet> {
    const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await w.init();
    const address = await w.getChangeAddress();
    await (provider as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
    for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
    return w;
  }
  const lovelaceAt = async (address: string) =>
    (await provider.fetchAddressUTxOs(address))
      .flatMap((u) => u.output.amount)
      .filter((a) => a.unit === "lovelace")
      .reduce((s, a) => s + BigInt(a.quantity), 0n);

  const call = (amount: bigint, path = "/g/weather/forecast?city=bue") =>
    app.fetch(
      new Request(`http://gw.test${path}`, {
        headers: voucherHeaders({ settlementHash: deployment.settlementHash, tab: tabDatum as never, amount, agentSeed }),
      }),
    );

  beforeAll(async () => {
    const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] };
    provider = createProvider(env.provider);
    network = await resolveNetwork(env, provider);
    chain = { provider, network };
    launcher = await wallet("500");
    relayer = await wallet("50");
    owner = await wallet("200");
    payeeWallet = await wallet("20");
    claimer = await wallet("50");
    payeeAddress = await payeeWallet.getChangeAddress();

    const settings = await deploySettings({ wallet: launcher, provider, network, networkId: 0, applyDelayMs: 60_000 });
    await waitForSettings(provider, settings.settingsPolicy, 0);
    await sleep(11_000);
    deployment = (
      await launchCauce({
        chain,
        launcher,
        networkId: 0,
        settingsPolicy: settings.settingsPolicy,
        relayer: deserializeAddress(await relayer.getChangeAddress()).pubKeyHash,
        treasury,
        d0: 10n * ADA,
      })
    ).deployment;

    // The provider's API.
    upstream = createServer((req, res) => {
      upstreamCalls++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ forecast: "sunny", path: req.url, sawVoucher: Boolean(req.headers["x-cauce-voucher"]) }));
    }).listen(0);
    await new Promise((r) => upstream.once("listening", r));
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;

    gateway = wireGateway({
      chain,
      deployment,
      claimer,
      store,
      routes: [{ id: "weather", upstream: upstreamUrl, priceLovelace: ADA, payee: payeeAddress }],
      // A short-lived tab, so the claim's validity window ends at its expiry: this devnet's time horizon is short.
      config: { minExpiryMs: 30_000 },
      log: (l) => console.log(l),
    });
    app = createGatewayApp(gateway);

    // The owner opens a prepaid tab of 20 ADA for 4 minutes, paying the provider.
    const opened = await openTab({
      chain,
      deployment,
      owner,
      agentVkey: agentVkeyOf(agentSeed),
      payee: payeeAddress,
      balance: 20n * ADA,
      expiry: BigInt(Date.now() + 4 * 60_000),
    });
    tab = opened.tab;
    tabDatum = { payee: payeeAddress, tabId: opened.tabId };
  }, 400_000);

  afterAll(() => {
    upstream?.close();
    store.close();
  });

  it("answers 402 with the price when there is no voucher", async () => {
    const r = await app.fetch(new Request("http://gw.test/g/weather/forecast"));
    expect(r.status).toBe(402);
    expect(r.headers.get("x-cauce-price")).toBe("1000000");
    expect(upstreamCalls).toBe(0);
  });

  it("serves six calls against cumulative vouchers and refuses the seventh on the same voucher", async () => {
    for (let n = 1n; n <= 6n; n++) {
      const r = await call(n * ADA);
      expect(r.status).toBe(200);
      const body = (await r.json()) as { forecast: string; path: string; sawVoucher: boolean };
      expect(body.forecast).toBe("sunny");
      expect(body.path).toBe("/v1/forecast?city=bue");
      expect(body.sawVoucher).toBe(false); // the provider never sees the voucher
    }
    expect(upstreamCalls).toBe(6);
    const replay = await call(6n * ADA);
    expect(replay.status).toBe(402);
    expect(((await replay.json()) as { minVoucher: string }).minVoucher).toBe((7n * ADA).toString());
    expect(upstreamCalls).toBe(6);
  }, 120_000);

  it("claims once, in a batch: the provider is paid 99% of 6 ADA and the tab continues", async () => {
    const before = await lovelaceAt(payeeAddress);
    const out = await gateway.claimDue();
    console.log("[gateway e2e] claim outcome", JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    expect(out).toHaveLength(1);
    expect(out[0]?.outcome).toBe("claimed");

    const fee = feeOf(6n * ADA, LAUNCH_SETTINGS.cauceFeeBps);
    expect((await lovelaceAt(payeeAddress)) - before).toBe(6n * ADA - fee);

    const { tabs } = await fetchSettlement(provider, deployment);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]!.tab.claimed).toBe(6n * ADA);
    expect(tabs[0]!.tab.fees).toBe(fee);
    expect(`${tabs[0]!.tab.tabId.txHash}#${tabs[0]!.tab.tabId.outputIndex}`).toBe(`${tabDatum.tabId.txHash}#${tabDatum.tabId.outputIndex}`);
    expect(tabs[0]!.utxo.input.txHash).not.toBe(tab.txHash); // the tab moved to a new UTxO

    expect(await gateway.claimDue()).toEqual([]); // nothing more to claim
  }, 240_000);

  it("keeps serving after the claim, and a voucher already claimed buys nothing more", async () => {
    expect((await call(7n * ADA)).status).toBe(200);
    expect((await call(6n * ADA)).status).toBe(402); // 7 ADA is already spent against this tab
  }, 120_000);
});
