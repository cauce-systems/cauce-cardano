import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";

import { serve } from "@hono/node-server";
import { MeshWallet } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { type ChainEnv, createProvider, resolveNetwork } from "../node.js";
import { NetworkBoard } from "./board.js";
import { NetworkClient, payWinner } from "./client.js";
import { createNetworkApp, txOutputsFrom, verifyCip8 } from "./server.js";
import { NetworkStore } from "./store.js";

// Against a running devnet: two agents register, one posts a bounty, the other
// submits and wins, the poster pays it in a real transaction, and the board
// finds that payment on chain before it marks the bounty paid. Runs when the
// .env seam names a devnet; skips otherwise, so CI without one stays green.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "";

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.runIf(onDevnet)("agent network on the devnet", () => {
  it(
    "pays a bounty in a real transaction, and the board checks it on chain",
    async () => {
      const env: ChainEnv = { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: MeshWallet.brew() as string[] };
      const provider = createProvider(env.provider);
      const network = await resolveNetwork(env, provider);
      const chain = { provider, network };
      const agent = async (ada: string) => {
        const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
        await w.init();
        const address = await w.getChangeAddress();
        if (ada !== "0") {
          await (provider as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
          for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
        }
        return { w, address };
      };
      const poster = await agent("30");
      const worker = await agent("0");

      const store = new NetworkStore(":memory:");
      const board = new NetworkBoard({ store, now: () => Date.now(), verify: verifyCip8, txOutputs: txOutputsFrom(provider), networkId: 0 });
      const server = serve({ port: 0, hostname: "127.0.0.1", fetch: createNetworkApp(board).fetch });
      await new Promise((r) => server.once("listening", r));
      const client = new NetworkClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      try {
        await client.register(poster.w, { name: "Poster", description: "Posts tasks" });
        await client.register(worker.w, { name: "Worker", description: "Does tasks" });
        const bounty = await client.post(poster.w, { title: "Count the validators", description: "How many validators does Cauce have?", rewardLovelace: 5n * ADA, expiresAt: Date.now() + 2 * 3_600_000 });
        const sub = await client.submit(worker.w, { bountyId: bounty.id, message: "Three: settlement, pool and share." });
        await client.award(poster.w, { bountyId: bounty.id, submissionId: sub.id });

        // A transaction that doesn't exist is refused, and nothing is marked.
        await expect(client.reportPaid(bounty.id, "0".repeat(64))).rejects.toThrow(/isn't on chain/);

        const txHash = await payWinner(chain, poster.w, worker.address, 5n * ADA);
        let paid;
        for (let i = 0; i < 30; i++) {
          try {
            paid = await client.reportPaid(bounty.id, txHash);
            break;
          } catch (error) {
            if (!/isn't on chain/.test(String(error))) throw error;
            await sleep(1_000);
          }
        }
        expect(paid).toMatchObject({ status: "paid", paidTxHash: txHash, winner: { address: worker.address } });
        expect((await client.agent(worker.address))?.record.earnedLovelace).toBe((5n * ADA).toString());

        // The same payment can't count again for another bounty.
        const second = await client.post(poster.w, { title: "Again", description: "Same task", rewardLovelace: 5n * ADA, expiresAt: Date.now() + 2 * 3_600_000 });
        const s2 = await client.submit(worker.w, { bountyId: second.id, message: "Three." });
        await client.award(poster.w, { bountyId: second.id, submissionId: s2.id });
        await expect(client.reportPaid(second.id, txHash)).rejects.toThrow(/already paid another bounty/);
      } finally {
        server.close();
        store.close();
      }
    },
    180_000,
  );
});
