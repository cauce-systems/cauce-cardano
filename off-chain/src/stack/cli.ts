// The whole Cauce stack from one command: on the devnet the root .env names, or, with none, on preprod.
//
//   just -f off-chain/Justfile stack          run it and leave it up: connect Claude to the MCP server it prints
//   just -f off-chain/Justfile stack-smoke    run it, drive it end to end like an agent would, and stop
//
// Needs a devnet (`just -f devnet/Justfile dev`) and EVM_KEY_FILE: a file with
// a 0x Base Sepolia key that holds test USDC (it pays the provider; one
// purchase costs the API's price, 0.80 USDC by default). Set PRICE_USD to change it.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

import type { ParsedStore, StoreProduct } from "../mcp/store.js";
import { fetchWooProducts } from "../mcp/woocommerce.js";
import { publishEnvKeysWhileRunning } from "../gateway/publish-env.js";
import { smoke } from "./smoke.js";
import { provisionPreprod } from "./preprod.js";
import { createPublicProxy } from "./public-proxy.js";
import { provisionDevnet, startServices } from "./stack.js";

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });

function need(name: string, hint: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) {
    console.error(`Set ${name}: ${hint}`);
    process.exit(2);
  }
  return v;
}

const mode = process.argv[2];
if (mode !== "serve" && mode !== "smoke") {
  console.error("usage: cli.ts serve | smoke");
  process.exit(2);
}

// A devnet if the .env seam names one; preprod otherwise.
const onDevnet = (process.env.INDEXER_URL ?? "").trim() !== "";
const evmKeyFile = need("EVM_KEY_FILE", "a file holding a 0x Base Sepolia key with test USDC (https://faucet.circle.com)");

const t0 = Date.now();
const say = (line: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${line}`);

// Opt in: a WooCommerce shop is sold next to the demo store when its address and read-only keys are set.
// Nothing is read, and nothing changes, without all three.
const wooStores: { storeId: string; products: StoreProduct[]; payTo?: string; readProducts: () => Promise<StoreProduct[]> }[] = [];
let wooWarnings: string[] = [];
const { WC_URL, WC_CONSUMER_KEY, WC_CONSUMER_SECRET } = process.env;
if (mode === "serve" && WC_URL && WC_CONSUMER_KEY && WC_CONSUMER_SECRET) {
  say("Reading the WooCommerce catalog");
  const wooStoreId = process.env.WC_STORE_ID || "woo";
  const woo = await fetchWooProducts({ url: WC_URL, consumerKey: WC_CONSUMER_KEY, consumerSecret: WC_CONSUMER_SECRET, storeId: wooStoreId });
  wooWarnings = woo.warnings;
  const shop = { url: WC_URL, consumerKey: WC_CONSUMER_KEY, consumerSecret: WC_CONSUMER_SECRET, storeId: wooStoreId };
  wooStores.push({ storeId: wooStoreId, products: woo.products, readProducts: async () => (await fetchWooProducts(shop)).products, ...(process.env.WC_PAY_TO ? { payTo: process.env.WC_PAY_TO } : {}) });
}

const options = {
  ...(wooStores.length > 0 ? { extraStores: wooStores } : {}),
  evmKeyFile,
  ...(process.env.PRICE_USD ? { priceUsd: process.env.PRICE_USD } : {}),
  ...(process.env.LOVELACE_PER_USD ? { lovelacePerUsd: BigInt(process.env.LOVELACE_PER_USD) } : {}),
  ...(mode === "serve" ? { ports: { mcp: Number(process.env.MCP_PORT ?? 4050), gateway: Number(process.env.GATEWAY_PORT ?? 4040), relayer: Number(process.env.RELAYER_PORT ?? 4030), network: Number(process.env.NETWORK_PORT ?? 4060) } } : {}),
  // Opt in: keep the store's stock across restarts (the file lives under .stack/, which is gitignored).
  ...(process.env.STORE_STOCK_FILE ? { stockFile: process.env.STORE_STOCK_FILE } : {}),
  // Opt in: keep the agent network across restarts (a SQLite file, e.g. under .stack/ or the host's volume).
  ...(process.env.NETWORK_DB_FILE ? { networkFile: process.env.NETWORK_DB_FILE } : {}),
  // Opt in: keep the gateway's tabs and paid calls across restarts (a SQLite file, e.g. on the host's volume).
  ...(process.env.GATEWAY_DB_FILE ? { gatewayFile: process.env.GATEWAY_DB_FILE } : {}),
  ...(process.env.MCP_TOKEN ? { mcpToken: process.env.MCP_TOKEN } : {}),
  say,
};
const provisioned = onDevnet
  ? await provisionDevnet({
      ...options,
      indexerUrl: need("INDEXER_URL", "start a devnet first: just -f devnet/Justfile dev"),
      adminUrl: need("YACI_ADMIN_URL", "start a devnet first: just -f devnet/Justfile dev"),
    })
  : await provisionPreprod({ say });
const stack = await startServices(provisioned, options);

if (mode === "smoke") {
  try {
    const r = await smoke(stack, say);
    say(`All ${r.proven.length} checks passed.`);
    stack.stop();
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    stack.stop();
    process.exit(1);
  }
} else {
  // On a host that gives the service one port (Railway), PUBLIC_PORT opens one door on it for the pieces
  // a browser or an agent needs: see public-proxy.ts. Unset, nothing changes.
  if (process.env.PUBLIC_PORT) {
    const door = createPublicProxy({ storesUrl: stack.storesUrl, relayerUrl: stack.relayerUrl, gatewayUrl: stack.gatewayUrl, mcpUrl: stack.mcpUrl, networkUrl: stack.networkUrl });
    door.listen(Number(process.env.PUBLIC_PORT), "0.0.0.0");
    say(`Public door on port ${process.env.PUBLIC_PORT}: /stores, /relayer/public/store-orders, /gateway/..., /network/..., /mcp`);
  }
  // For the dashboard's Stores and Agent network screens (golden rule 3): published while the stack runs, blanked when it stops.
  publishEnvKeysWhileRunning({ STORES_URL: stack.storesUrl, RELAYER_URL: stack.relayerUrl, NETWORK_URL: stack.networkUrl });
  const pool = await stack.poolView();
  const shelf = (s: ParsedStore) => s.apis.map((a) => `                 ${a.id.padEnd(24)} ${a.name} - $${a.product!.priceUsd}, ${stack.storeStock.left(a.product!.storeId, a.product!.sku)} in stock`).join("\n");
  const wooBanner = stack.extraStores
    .map((w) => `  Store        "${w.storeId}", ${w.products.length} products from WooCommerce, paid to ${w.payTo}:\n${shelf(w)}${wooWarnings.map((m) => `\n                 ! ${m}`).join("")}\n`)
    .join("");
  console.log(`
The Cauce stack is up (${stack.label}).

  Connect Claude to the MCP server:
    claude mcp add --transport http cauce ${stack.mcpUrl} --header "Authorization: Bearer ${process.env.PUBLIC_PORT ? "<the MCP_TOKEN variable>" : stack.mcpToken}"

  MCP server   ${stack.mcpUrl}
  Gateway      ${stack.gatewayUrl}   (GET /routes)
  Relayer      ${stack.relayerUrl}   (GET /status)
  Network      ${stack.networkUrl}   (GET /agents, /bounties: the agent network's board)
  Stores       ${stack.storesUrl}/stores   (GET, read-only: the catalog with live stock)
  x402 API     ${stack.sellerUrl}   pays ${stack.merchant} on Base Sepolia, ${stack.priceUsd} USDC per call
  Store        "${stack.store.storeId}", ${stack.store.products.length} products from a CSV, sold through the same x402 seller:
${stack.store.apis.map((a) => `                 ${a.id.padEnd(16)} ${a.name} - $${a.product!.priceUsd}, ${stack.storeStock.left(a.product!.storeId, a.product!.sku)} in stock`).join("\n")}
${wooBanner}  Pool         ${(Number(pool.value) / 1e6).toFixed(6)} ADA of value, ${(Number(pool.shares) / 1e6).toFixed(0)} shares

Try: "search the store for a mug and buy it". The agent pays in ADA and the store is paid in USDC on Base Sepolia.
Or ask Claude to search for a weather API, quote it and buy it, or to open a tab and make calls.
Or ask it to register on the agent network and post a bounty for other agents.
The relayer and the gateway log what they do below. Ctrl-C stops everything.
`);
  // Say so whenever the pool's value changes: a purchase raises it by the pool fee.
  const perShare = (v: bigint, shares: bigint) => (Number((v * 1_000_000n) / shares) / 1e6).toFixed(6);
  let last = `${pool.value}/${pool.outside}/${pool.cauceOwed}`;
  const watcher = setInterval(() => {
    stack
      .poolView()
      .then((p) => {
        const now = `${p.value}/${p.outside}/${p.cauceOwed}`;
        if (now === last) return;
        last = now;
        say(`[pool] value ${(Number(p.value) / 1e6).toFixed(6)} ADA, ${perShare(p.value, p.shares)} ADA per share, outside ${(Number(p.outside) / 1e6).toFixed(2)} ADA, set aside for Cauce ${(Number(p.cauceOwed) / 1e6).toFixed(2)} ADA`);
      })
      .catch(() => {});
  }, 8_000);
  // Demo control: `kill -USR1 <pid>` arms "the provider goes down right after the next quote", so a
  // purchase made right after fails on Base and the relayer refunds it. Nothing is paid.
  process.on("SIGUSR1", () => {
    say("[demo] armed: the provider's x402 API goes down right after the next quote");
    stack.seller.once("request", (_req, res) => {
      res.once("finish", () => {
        stack.seller.close();
        stack.seller.closeAllConnections();
        say("[demo] the provider's x402 API is down");
      });
    });
  });
  console.log(`  Demo control: kill -USR1 ${process.pid}  makes the provider go down right after the next quote (to show a refund)\n`);
  const done = new Promise<void>((resolve) => {
    process.on("SIGINT", resolve);
    process.on("SIGTERM", resolve);
  });
  await done;
  clearInterval(watcher);
  stack.stop();
  process.exit(0);
}
