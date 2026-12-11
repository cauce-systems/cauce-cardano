import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Bench } from "./bench.js";
import { resolveBenchConfig } from "./config.js";

// `just -f off-chain/Justfile bench`: the test bench on http://127.0.0.1:5180.
// Bound to localhost only. It never starts or stops a devnet: it uses the one
// ../.env names, or preprod through Demeter. See bench/README.md.

const PORT = Number(process.env.BENCH_PORT ?? 5180);
const HOST = "127.0.0.1";
const here = dirname(fileURLToPath(import.meta.url));

let config;
try {
  config = resolveBenchConfig(join(here, "../../.env"), join(here, "../.env.local"));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const bench = new Bench(config, { stateDir: join(here, "../.bench") });
const origin = `http://${HOST}:${PORT}`;
createServer((req, res) => void bench.handle(req, res, join(here, "public"), origin)).listen(PORT, HOST, () => {
  console.log(`Test bench on ${origin} (${config.label}).`);
  if (config.missing.length > 0) {
    console.log("Not ready yet:");
    for (const m of config.missing) console.log(`  - ${m}`);
  }
});
