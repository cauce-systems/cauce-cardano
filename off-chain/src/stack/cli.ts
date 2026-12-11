// The whole Cauce stack from one command, on the devnet the root .env names.
//
//   just -f off-chain/Justfile stack          run it and leave it up: connect Claude to the MCP server it prints
//   just -f off-chain/Justfile stack-smoke    run it, drive it end to end like an agent would, and stop
//
// Needs a devnet (`just -f devnet/Justfile dev`) and EVM_KEY_FILE: a file with
// a 0x Base Sepolia key that holds test USDC (it pays the provider; one
// purchase costs the API's price, 0.80 USDC by default). Set PRICE_USD to change it.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

import { smoke } from "./smoke.js";
import { startStack } from "./stack.js";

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

const indexerUrl = need("INDEXER_URL", "start a devnet first: just -f devnet/Justfile dev");
const adminUrl = need("YACI_ADMIN_URL", "start a devnet first: just -f devnet/Justfile dev");
const evmKeyFile = need("EVM_KEY_FILE", "a file holding a 0x Base Sepolia key with test USDC (https://faucet.circle.com)");

const t0 = Date.now();
const say = (line: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s  ${line}`);

const stack = await startStack({
  indexerUrl,
  adminUrl,
  evmKeyFile,
  ...(process.env.PRICE_USD ? { priceUsd: process.env.PRICE_USD } : {}),
  ...(mode === "serve" ? { ports: { mcp: Number(process.env.MCP_PORT ?? 4050), gateway: Number(process.env.GATEWAY_PORT ?? 4040), relayer: Number(process.env.RELAYER_PORT ?? 4030) } } : {}),
  ...(process.env.MCP_TOKEN ? { mcpToken: process.env.MCP_TOKEN } : {}),
  say,
});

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
  const pool = await stack.poolView();
  console.log(`
The Cauce stack is up (devnet).

  Connect Claude to the MCP server:
    claude mcp add --transport http cauce ${stack.mcpUrl} --header "Authorization: Bearer ${stack.mcpToken}"

  MCP server   ${stack.mcpUrl}
  Gateway      ${stack.gatewayUrl}   (GET /routes)
  Relayer      ${stack.relayerUrl}   (GET /status)
  x402 API     ${stack.sellerUrl}   pays ${stack.merchant} on Base Sepolia, ${stack.priceUsd} USDC per call
  Pool         ${(Number(pool.value) / 1e6).toFixed(6)} ADA of value, ${(Number(pool.shares) / 1e6).toFixed(0)} shares

Ask Claude to search for a weather API, quote it and buy it, or to open a tab and make calls.
The relayer and the gateway log what they do below. Ctrl-C stops everything.
`);
  const done = new Promise<void>((resolve) => {
    process.on("SIGINT", resolve);
    process.on("SIGTERM", resolve);
  });
  await done;
  stack.stop();
  process.exit(0);
}
