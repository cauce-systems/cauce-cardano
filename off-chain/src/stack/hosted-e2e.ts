// An end-to-end purchase against a stack that is already running somewhere (the Railway deployment),
// driven the way an agent drives it: through its public MCP door. It buys one product from the demo
// store, paid in USDC on Base Sepolia from the Cardano wallet, and checks both chains and the store.
//
//   MCP_TOKEN=<the service's token> npx tsx src/stack/hosted-e2e.ts https://<backend-domain> [product]
//
// Reads the pool on preprod through ../.env and .env.local (CARDANO_NETWORK, DEMETER_API_KEY), like
// every other off-chain tool. It spends test money: the product's price in USDC on Base Sepolia, and
// the agent's lock on preprod (the pool fee comes back as value).

import { existsSync, readFileSync } from "node:fs";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { config as loadDotenv } from "dotenv";
import { createPublicClient, http } from "viem";
import { baseSepolia } from "viem/chains";

import { fetchPool } from "../cauce-deploy.js";
import { createProvider, loadEnv } from "../node.js";
import { cauceDeployment } from "../pool.js";

for (const f of ["../.env", ".env.local"]) if (existsSync(f)) loadDotenv({ path: f, override: false });

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
const wanted = process.argv[3] ?? "mug";
const token = process.env.MCP_TOKEN ?? "";
if (!base || !token) {
  console.error("usage: MCP_TOKEN=… npx tsx src/stack/hosted-e2e.ts https://<backend-domain> [product]");
  process.exit(2);
}

const ada = (v: bigint) => `${(Number(v) / 1e6).toFixed(6)} ADA`;
const log = (line: string) => console.log(line);
function expect(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`E2E check failed: ${what}`);
}
const json = async (path: string) => (await fetch(base + path, { signal: AbortSignal.timeout(20_000) })).json() as Promise<any>;

const env = loadEnv();
if (!env.ok) throw new Error(`Missing environment: ${env.missing.join(", ")}`);
const provider = createProvider(env.env.provider);
const deployment = cauceDeployment(JSON.parse(readFileSync("deployments/preprod.json", "utf8")));
expect(deployment, "a blueprint (run `just build`)");
const pool = async () => {
  const p = await fetchPool(provider, deployment);
  return { value: p.value, shares: p.datum.shares };
};
const perShare = (p: { value: bigint; shares: bigint }) => Number((p.value * 1_000_000n) / p.shares) / 1e6;

log(`Backend ${base}`);
expect((await fetch(base + "/health")).ok, "the backend answers /health");

const client = new Client({ name: "hosted-e2e", version: "1.0.0" }, { capabilities: {} });
await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
// A purchase waits for the chain, and preprod takes minutes.
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args }, { timeout: 15 * 60_000 });
  return { isError: Boolean(r.isError), text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as Record<string, any> | undefined };
};

const tools = (await client.listTools()).tools.map((t) => t.name);
for (const t of ["search", "quote", "buy", "order_status"]) expect(tools.includes(t), `the MCP server offers ${t}`);
log(`✓ MCP: ${tools.join(", ")}`);

const before = { pool: await pool(), stores: await json("/stores"), orders: await json("/relayer/public/store-orders") };
const shelfBefore = before.stores.flatMap((s: any) => s.products).find((p: any) => p.sku === wanted);
expect(shelfBefore && shelfBefore.stock > 0, `the store has "${wanted}" in stock`);
log(`Before: pool ${ada(before.pool.value)} (${perShare(before.pool)} per share); "${wanted}" in stock: ${shelfBefore.stock}, sold: ${shelfBefore.sold}; ${before.orders.purchases?.length ?? before.orders.length ?? 0} purchases listed`);

const found = await call("search", { query: wanted });
const item = found.data!.apis.find((a: any) => a.product && a.id.endsWith(`-${wanted}`));
expect(item, `search finds "${wanted}"`);
log(`✓ search "${wanted}" → ${item.name}, $${item.product.priceUsd}`);

const quote = await call("quote", { apiId: item.id });
expect(!quote.isError, `quote works (${quote.text})`);
log(`✓ quote: ${quote.data!.price.ada} for the product, ${quote.data!.total.ada} with fees`);

log("Buying (the agent locks ADA on preprod, the relayer pays USDC on Base Sepolia, then releases)…");
const t0 = Date.now();
const bought = await call("buy", { quoteId: quote.data!.quoteId });
expect(!bought.isError && bought.data!.status === "completed", `buy completes (${bought.text})`);
const baseTx = `0x${String(bought.data!.baseTxHash).replace(/^0x/, "")}`;
log(`✓ bought in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

const baseClient = createPublicClient({ chain: baseSepolia, transport: http() });
const receipt = await baseClient.getTransactionReceipt({ hash: baseTx as `0x${string}` });
expect(receipt.status === "success", "the Base Sepolia payment is confirmed");
log(`✓ Base Sepolia: ${baseTx} (block ${receipt.blockNumber})`);

const status = await call("order_status", { orderHash: bought.data!.orderHash });
log(`✓ order_status: ${status.data ? JSON.stringify(status.data) : status.text}`);

// The release settles on preprod a block or more after the answer: wait for the pool to show it.
let after = await pool();
for (const stop = Date.now() + 10 * 60_000; Date.now() < stop && after.value === before.pool.value; ) {
  await new Promise((r) => setTimeout(r, 5_000));
  after = await pool();
}
expect(after.value > before.pool.value, "the pool's value rose");
log(`✓ Pool: ${ada(before.pool.value)} → ${ada(after.value)} (+${ada(after.value - before.pool.value)}); per share ${perShare(before.pool)} → ${perShare(after)}`);

const stores = await json("/stores");
const shelfAfter = stores.flatMap((s: any) => s.products).find((p: any) => p.sku === wanted);
expect(shelfAfter.stock === shelfBefore.stock - 1 && shelfAfter.sold === shelfBefore.sold + 1, "the store's stock went down by one and sold up by one");
log(`✓ Store: "${wanted}" stock ${shelfBefore.stock} → ${shelfAfter.stock}, sold ${shelfBefore.sold} → ${shelfAfter.sold}`);

const orders = await json("/relayer/public/store-orders");
log(`✓ Public orders: ${JSON.stringify(orders).length} bytes, order ${String(bought.data!.orderHash)} ${JSON.stringify(orders).includes(String(bought.data!.orderHash)) ? "listed" : "NOT listed"}`);

await client.close();
log("\nAll checks passed.");
log(`Order hash (Cardano): ${bought.data!.orderHash}`);
log(`Base Sepolia tx:      ${baseTx}`);
