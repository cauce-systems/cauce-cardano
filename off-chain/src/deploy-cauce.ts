import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import {
  checkRecord,
  checkTreasury,
  type DeploymentRecord,
  deployCauce,
  emptyRecord,
  parseKeyHash,
  pendingSteps,
  readmeTable,
} from "./cauce-launch.js";
import { createWalletFromEnv, loadEnv, topupOnDevnet } from "./node.js";
import { parseApplyDelayMs } from "./settings-deploy.js";

// `just -f off-chain/Justfile deploy-cauce <relayer_key_hash> [treasury]`:
// launch a whole Cauce instance (Settings, share, pool, settlement) on the
// chain the ../.env seam names, then run one real transaction through each
// validator. Progress goes to deployments/<network>.json after every step,
// so running it again resumes. That file is also the relayer's
// RELAYER_CONFIG.
//
// `just -f off-chain/Justfile check-cauce`: rebuild every script from the
// record and compare, then print the README table.
//
// The deployer is MNEMONIC (off-chain/.env.local, gitignored): it administers
// Settings, gets the first shares, and pays for everything. The relayer key
// hash is fixed into `pool` and `settlement`: it must be the wallet the
// relayer signs with. The treasury defaults to the deployer's address.

const explorerBase = (network: string) => `https://${network}.cardanoscan.io`;

function recordPath(label: string): string {
  return `deployments/${label}.json`;
}

function readRecord(path: string, label: string): DeploymentRecord {
  if (!existsSync(path)) return emptyRecord(label);
  return JSON.parse(readFileSync(path, "utf8")) as DeploymentRecord;
}

/** Write the record whole or not at all: a crash mid-write can't leave half a file. */
function writeRecord(path: string, record: DeploymentRecord): void {
  mkdirSync("deployments", { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, path);
}

async function main(): Promise<void> {
  const [command = "deploy", ...args] = process.argv.slice(2);
  const loaded = loadEnv();
  if (!loaded.ok) {
    console.error("Set the following first (see .env.example):");
    for (const key of loaded.missing) console.error(`  - ${key}`);
    process.exit(1);
  }
  const { env } = loaded;
  if (env.network === "mainnet") throw new Error("Refusing to deploy on mainnet: this is a test deployment");
  const onDevnet = env.provider.kind === "yaci";
  const label = onDevnet ? "devnet" : env.network;
  const path = recordPath(label);

  if (command === "check") {
    const record = readRecord(path, label);
    const problems = checkRecord(record);
    if (problems.length > 0) {
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log(`${path} matches the blueprint. Pending: ${pendingSteps(record).join(", ") || "nothing"}`);
    console.log("");
    console.log(readmeTable(record, (kind, id) => `${explorerBase(env.network)}/${kind}/${id}`));
    return;
  }
  if (command === "archive") {
    if (!existsSync(path)) return console.log(`No ${path} to archive`);
    const to = path.replace(/\.json$/, `.${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    renameSync(path, to);
    return console.log(`Moved ${path} to ${to}`);
  }
  if (command !== "deploy") throw new Error(`Unknown command ${command}: deploy, check or archive`);

  const relayer = parseKeyHash(args[0], "The relayer key hash (first argument)");
  const { wallet, provider, network } = await createWalletFromEnv({ env });
  const address = await wallet.getChangeAddress();
  const treasury = checkTreasury((args[1] ?? "").trim() || address, env.networkId);

  if ((await wallet.getUtxos()).length === 0) {
    if (await topupOnDevnet(provider, address, "200")) {
      console.log(`Funded ${address} with 200 ADA from the devnet faucet.`);
      await new Promise((r) => setTimeout(r, 11_000));
    } else {
      throw new Error(`Fund ${address} first`);
    }
  }

  const record = readRecord(path, label);
  const pending = pendingSteps(record);
  if (pending.length === 0) {
    console.log(`${path} is complete. Run check to print the README table, or archive to start over.`);
    return;
  }
  console.log(`Deployer ${address}`);
  console.log(`Relayer key hash ${relayer}`);
  console.log(`Treasury ${treasury}`);
  console.log(`Steps to run: ${pending.join(", ")} (record: ${path})`);

  await deployCauce({
    chain: { provider, network },
    deployer: wallet,
    networkId: env.networkId,
    relayer,
    treasury,
    record,
    applyDelayMs: parseApplyDelayMs(process.env.SETTINGS_APPLY_DELAY_MS),
    refundLagMs: onDevnet ? 15_000 : undefined,
    progress: (step, tx, r) => {
      writeRecord(path, r);
      if (step !== "inflight") console.log(`  ${step.padEnd(8)} ${tx}`);
    },
  });
  console.log(`Done. Record: ${path}. Next: just -f off-chain/Justfile check-cauce`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
