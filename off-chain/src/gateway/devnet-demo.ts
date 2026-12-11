// A gateway with something to show, on the devnet the root .env names, for the
// dashboard's providers screen (#46) and its contract test.
//
//   just -f off-chain/Justfile gateway-devnet      (needs `just -f devnet/Justfile dev`)
//
// It launches Settings and Cauce, opens two prepaid tabs for two providers,
// makes paid calls through the gateway, claims one batch on chain, then keeps
// the gateway up and publishes its URL as GATEWAY_URL in the root .env (golden
// rule 3), blanking it again on Ctrl-C. The tabs are short-lived, as everywhere
// on this devnet, so they lapse after a few minutes: the screen shows that too.

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";

import { serve } from "@hono/node-server";
import { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";

import { launchCauce, openTab } from "../cauce-deploy.js";
import { type ChainEnv, createProvider, resolveNetwork } from "../node.js";
import { deploySettings, waitForSettings } from "../settings-deploy.js";
import { agentVkeyOf } from "../voucher-sign.js";
import { voucherHeaders } from "./client.js";
import { publishGatewayUrl } from "./publish-env.js";
import { SqliteTabStore } from "./store.js";
import { createGatewayApp, runClaimLoop, wireGateway } from "./wire.js";

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
if (!indexerUrl || !adminUrl) {
  console.error("Start a devnet first: just -f devnet/Justfile dev");
  process.exit(2);
}

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const t0 = Date.now();
const say = (line: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${line}`);

const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] };
const provider = createProvider(env.provider);
const chain = { provider, network: await resolveNetwork(env, provider) };

async function wallet(ada: string): Promise<MeshWallet> {
  const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  const address = await w.getChangeAddress();
  await (provider as unknown as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
  for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
  return w;
}
const keyAddress = () => serializeAddressObj(pubKeyAddress(randomBytes(28).toString("hex")), 0);

say("Funding wallets");
const launcher = await wallet("500");
const relayer = await wallet("50");
const owner = await wallet("200");
const claimer = await wallet("50");

say("Deploying Settings and launching Cauce");
const settings = await deploySettings({ wallet: launcher, provider, network: chain.network, networkId: 0, applyDelayMs: 60_000 });
await waitForSettings(provider, settings.settingsPolicy, 0);
await sleep(11_000);
const { deployment } = await launchCauce({
  chain,
  launcher,
  networkId: 0,
  settingsPolicy: settings.settingsPolicy,
  relayer: deserializeAddress(await relayer.getChangeAddress()).pubKeyHash,
  treasury: keyAddress(),
  d0: 10n * ADA,
});

// The providers' APIs: one local server answers for all of them.
const upstream = createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, path: req.url }));
}).listen(0, "127.0.0.1");
await new Promise((r) => upstream.once("listening", r));
const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;

const routes = [
  { id: "weather", upstream: `${upstreamUrl}/weather`, priceLovelace: ADA, payee: keyAddress() },
  { id: "llm", upstream: `${upstreamUrl}/llm`, priceLovelace: ADA / 2n, payee: keyAddress() },
  { id: "search", upstream: `${upstreamUrl}/search`, priceLovelace: ADA / 4n, payee: keyAddress() },
];
const store = new SqliteTabStore(":memory:");
const gateway = wireGateway({
  chain,
  deployment,
  claimer,
  store,
  routes,
  // Devnet tabs live minutes (its time horizon is short), and no early claims, so some earnings stay unclaimed.
  config: { minExpiryMs: 30_000, claimEarlyMs: 0 },
  log: say,
});
const app = createGatewayApp(gateway);

const agentSeed = randomBytes(32).toString("hex");
async function tabFor(route: (typeof routes)[number], balance: bigint, minutes: number) {
  const opened = await openTab({
    chain,
    deployment,
    owner,
    agentVkey: agentVkeyOf(agentSeed),
    payee: route.payee,
    balance,
    expiry: BigInt(Date.now() + minutes * 60_000),
  });
  let voucher = 0n;
  return async (path: string) => {
    voucher += route.priceLovelace;
    const headers = voucherHeaders({ settlementHash: deployment.settlementHash, tab: { payee: route.payee, tabId: opened.tabId }, amount: voucher, agentSeed });
    const r = await app.fetch(new Request(`http://gw.local/g/${route.id}${path}`, { headers }));
    if (r.status !== 200) throw new Error(`${route.id}${path}: ${r.status} ${await r.text()}`);
  };
}

say("Opening a tab for weather (20 ADA) and one for llm (10 ADA)");
const weather = await tabFor(routes[0]!, 20n * ADA, 5);
const llm = await tabFor(routes[1]!, 10n * ADA, 4);

say("Six paid calls to weather, then one batched claim");
for (const city of ["bue", "mvd", "scl", "lim", "bog", "mex"]) await weather(`/forecast/${city}`);
for (const r of await gateway.claimDue()) say(`claim ${r.tabId}: ${r.outcome}`);
say("Two more calls to weather and three to llm, left unclaimed");
await weather("/alerts");
await weather("/forecast/bue");
for (const p of ["/complete", "/complete", "/embed"]) await llm(p);

const port = Number(process.env.GATEWAY_PORT ?? 4040);
const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" });
await new Promise((r) => server.once("listening", r));
const url = `http://127.0.0.1:${port}`;
publishGatewayUrl(url);
say(`Gateway on ${url} (GATEWAY_URL in ../.env). Ctrl-C to stop.`);

const stop = new AbortController();
const shutdown = () => {
  publishGatewayUrl("");
  stop.abort();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
await runClaimLoop(gateway, 15_000, stop.signal, say);
server.close();
upstream.close();
store.close();
process.exit(0);
