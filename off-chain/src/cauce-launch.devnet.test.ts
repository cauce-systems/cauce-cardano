import { existsSync } from "node:fs";

import { MeshWallet } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { fetchPool, fetchSettlement } from "./cauce-deploy.js";
import { checkRecord, type DeploymentRecord, deployCauce, emptyRecord, paymentKeyHash, STEPS } from "./cauce-launch.js";
import { hasBundledBlueprint } from "./contract.js";
import { type ChainEnv, createProvider, resolveNetwork } from "./node.js";
import { cauceDeployment } from "./pool.js";

// The whole preprod deployment (#16), rehearsed on the devnet: every step
// lands, the record holds against the blueprint, and a second run after a
// stop resumes instead of launching again. Runs when the .env seam names a
// devnet; skips otherwise.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "" && hasBundledBlueprint();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(onDevnet).sequential("deploying a whole instance on the devnet", () => {
  it("launches, proves each validator, and resumes after a stop", async () => {
    const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] };
    const provider = createProvider(env.provider);
    const network = await resolveNetwork(env, provider);
    const make = async (ada: string) => {
      const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
      await w.init();
      const address = await w.getChangeAddress();
      await (provider as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
      for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
      return w;
    };
    const deployer = await make("200");
    const relayer = await paymentKeyHash(await make("5"));
    const treasury = await deployer.getChangeAddress();
    const common = {
      chain: { provider, network },
      deployer,
      networkId: 0 as const,
      relayer,
      treasury,
      applyDelayMs: 60_000,
      refundLagMs: 15_000,
    };

    // A crash right after a transaction lands, before the record says so:
    // stop when `step` lands and keep only what was saved before it was sent.
    // The next run must find it on chain instead of sending it again.
    let saved: DeploymentRecord = emptyRecord("devnet");
    const crashAfter = async (step: string) => {
      const stop = new Error(`stop after ${step}`);
      let beforeSend = saved;
      await expect(
        deployCauce({
          ...common,
          record: saved,
          progress: (s, _tx, r) => {
            if (s === step) throw stop;
            beforeSend = structuredClone(r);
          },
        }),
      ).rejects.toBe(stop);
      saved = beforeSend;
      await sleep(11_000); // the wallet's UTxO cache
    };

    await crashAfter("launch");
    expect(saved.txs.launch).toBeUndefined();
    const firstPool = saved.scripts!.poolAddress;
    await crashAfter("lock");
    expect(saved.txs.lock).toBeUndefined();
    expect(saved.inflight?.lock).toBeDefined();
    const firstOrder = saved.inflight!.lock!.orderHash;
    await crashAfter("deposit");
    expect(saved.txs.deposit).toBeUndefined();

    const record = await deployCauce({ ...common, record: saved, progress: (_s, _t, r) => (saved = structuredClone(r)) });
    expect(Object.keys(record.txs).sort()).toEqual([...STEPS].sort());
    expect(record.inflight).toBeUndefined();
    expect(record.scripts!.poolAddress).toBe(firstPool); // found, not launched again
    expect(checkRecord(record)).toEqual([]);

    const deployment = cauceDeployment(record as never)!;
    const pool = await fetchPool(provider, deployment);
    expect(pool.datum.shares).toBe(15_000_000n); // d0 10 ADA + one 5 ADA deposit, not two
    const { orders } = await fetchSettlement(provider, deployment);
    expect(orders).toHaveLength(0); // one order, found by its hash, and refunded
    expect(firstOrder).toMatch(/^[0-9a-f]{64}$/);
  }, 600_000);
});
