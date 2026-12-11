// Run the relayer.
//   npx tsx src/relayer/cli.ts
//
// Environment (the connection comes from the root .env seam, as everywhere):
//   RELAYER_CONFIG   JSON file with the deployment parameters:
//                    { "networkId": 0, "settingsPolicy": "...", "shareSeed": {"txHash": "...", "outputIndex": 0},
//                      "relayer": "<key hash>", "treasury": "addr..." }
//   MNEMONIC         the Cardano relayer wallet (signs Release and Cancel). In off-chain/.env.
//   EVM_KEY_FILE     file holding the Base Sepolia 0x private key that pays merchants. Outside the repo.
//   LOVELACE_PER_USD  least lovelace a lock must carry per USD paid, e.g. 3000000 at about $0.33/ADA
//   MAX_PER_ORDER_USD (default 0.05)   MAX_PER_DAY_USD (default 0.5)
//   FUND_CHUNK_LOVELACE (default 10000000)  how much the pool sends outside at a time
//   MARGIN_SECONDS (default 180)       POLL_SECONDS (default 10)    PORT (default 4030)
//   LEDGER_FILE      (default ./relayer-ledger.json)

import { readFileSync } from "node:fs";

import { cauceDeployment } from "../pool.js";
import { createWalletFromEnv, loadEnv } from "../node.js";
import { FileLedger } from "./ledger.js";
import { usdToAtomic } from "./order.js";
import { createIntake } from "./server.js";
import { OrderBook, runLoop, wireRelayer } from "./wire.js";

function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`set ${name}`);
  return v;
}

const envResult = loadEnv();
if (!envResult.ok) throw new Error(`Missing environment: ${envResult.missing.join(", ")}`);
// The Cardano relayer wallet: its key hash is the deployment's `relayer`.
const { wallet: relayerWallet, provider, network } = await createWalletFromEnv({ env: envResult.env });

const params = JSON.parse(readFileSync(need("RELAYER_CONFIG"), "utf8"));
const deployment = cauceDeployment(params);
if (deployment === null) throw new Error("No blueprint: run `just build` first");

const book = new OrderBook();
const ledger = new FileLedger(process.env.LEDGER_FILE ?? "./relayer-ledger.json");
const log = (l: string) => console.log(`${new Date().toISOString()} ${l}`);

const relayer = wireRelayer({
  chain: { provider, network },
  deployment,
  relayerWallet,
  evmPrivateKey: readFileSync(need("EVM_KEY_FILE"), "utf8").trim() as `0x${string}`,
  book,
  ledger,
  config: {
    maxPerOrder: usdToAtomic(process.env.MAX_PER_ORDER_USD ?? "0.05"),
    maxPerDay: usdToAtomic(process.env.MAX_PER_DAY_USD ?? "0.5"),
    // lovelace per USD the relayer demands from a lock: set it from a recent ADA/USD price
    lovelacePerUsd: BigInt(need("LOVELACE_PER_USD")),
    minMarginMs: Number(process.env.MARGIN_SECONDS ?? 180) * 1000,
    releaseAttempts: 3,
    retryDelayMs: 5_000,
  },
  // The pool's books: front each order's price out of the pool before paying, collect the payout after.
  pool: { fundChunk: BigInt(process.env.FUND_CHUNK_LOVELACE ?? 10_000_000) },
  log,
});

const port = Number(process.env.PORT ?? 4030);
createIntake(book, ledger).listen(port, () => log(`[relayer] intake on :${port}`));
const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
process.on("SIGTERM", () => stop.abort());
await runLoop(relayer, Number(process.env.POLL_SECONDS ?? 10) * 1000, stop.signal, log);
process.exit(0);
