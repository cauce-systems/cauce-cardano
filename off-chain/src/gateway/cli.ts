// Run the gateway.
//   npx tsx src/gateway/cli.ts
//
// Environment (the connection comes from the root .env seam, as everywhere):
//   CAUCE_DEPLOYMENT  JSON file with the deployment parameters (the same file the relayer uses):
//                     { "networkId": 0, "settingsPolicy": "...", "shareSeed": {...}, "relayer": "...", "treasury": "..." }
//   GATEWAY_ROUTES    JSON file: [{ "id": "weather", "upstream": "https://api.example.com/v1",
//                     "priceLovelace": "1000000", "payee": "addr..." }]
//   MNEMONIC          the wallet that pays the fee of each claim (off-chain/.env.local)
//   GATEWAY_DB        (default ./gateway.db)   PORT (default 4040)   CLAIM_SECONDS (default 60)
//   PUBLIC_URL        what to publish as GATEWAY_URL in ../.env (default http://localhost:PORT)

import { readFileSync } from "node:fs";

import { serve } from "@hono/node-server";

import { createWalletFromEnv, loadEnv } from "../node.js";
import { cauceDeployment } from "../pool.js";
import { publishGatewayUrl } from "./publish-env.js";
import { SqliteTabStore } from "./store.js";
import { createGatewayApp, runClaimLoop, wireGateway } from "./wire.js";

function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`set ${name}`);
  return v;
}

const envResult = loadEnv();
if (!envResult.ok) throw new Error(`Missing environment: ${envResult.missing.join(", ")}`);
const { wallet: claimer, provider, network } = await createWalletFromEnv({ env: envResult.env });

const deployment = cauceDeployment(JSON.parse(readFileSync(need("CAUCE_DEPLOYMENT"), "utf8")));
if (deployment === null) throw new Error("No blueprint: run `just build` first");

const routes = (JSON.parse(readFileSync(need("GATEWAY_ROUTES"), "utf8")) as Record<string, string>[]).map((r) => ({
  id: r.id!,
  upstream: r.upstream!,
  priceLovelace: BigInt(r.priceLovelace!),
  payee: r.payee!,
}));

const log = (l: string) => console.log(`${new Date().toISOString()} ${l}`);
const gateway = wireGateway({
  chain: { provider, network },
  deployment,
  claimer,
  store: new SqliteTabStore(process.env.GATEWAY_DB ?? "./gateway.db"),
  routes,
  log,
});

const port = Number(process.env.PORT ?? 4040);
serve({ fetch: createGatewayApp(gateway).fetch, port }, () => log(`[gateway] listening on :${port}, ${routes.length} route(s)`));
// For the dashboard (golden rule 3). Set PUBLIC_URL when it reaches the gateway at another address.
publishGatewayUrl(process.env.PUBLIC_URL ?? `http://localhost:${port}`);
const stop = new AbortController();
const shutdown = () => (publishGatewayUrl(""), stop.abort());
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
await runClaimLoop(gateway, Number(process.env.CLAIM_SECONDS ?? 60) * 1000, stop.signal, log);
process.exit(0);
