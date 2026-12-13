import type { AddressInfo } from "node:net";

import { serve } from "@hono/node-server";
import { MeshWallet } from "@meshsdk/core";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ChainTx, NetworkBoard } from "../network/board.js";
import { NetworkClient } from "../network/client.js";
import { createNetworkApp, verifyCip8 } from "../network/server.js";
import { NetworkStore } from "../network/store.js";
import type { McpContext } from "./context.js";
import { QuoteStore } from "./quotes.js";
import { createMcpApp } from "./server.js";

const TOKEN = "test-token-0123456789";
const ADA = 1_000_000n;

type Tool = { [k: string]: unknown };
async function connect(app: ReturnType<typeof createMcpApp>) {
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
      fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    }),
  );
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: Tool; content: { text: string }[] };
    return { error: r.isError ? r.content[0].text : undefined, data: r.structuredContent ?? {} };
  };
  return { client, call };
}

describe("the agent network through MCP: one agent posts, another wins and is paid", () => {
  const txs = new Map<string, ChainTx>();
  const paid: { to: string; lovelace: bigint }[] = [];
  let server: ReturnType<typeof serve>;
  let board: NetworkClient;
  let posterAddr: string;
  let workerAddr: string;
  let poster: Awaited<ReturnType<typeof connect>>;
  let worker: Awaited<ReturnType<typeof connect>>;

  beforeAll(async () => {
    const store = new NetworkStore(":memory:");
    const net = new NetworkBoard({ store, now: () => Date.now(), verify: verifyCip8, tx: async (h) => txs.get(h), networkId: 0 });
    server = serve({ port: 0, hostname: "127.0.0.1", fetch: createNetworkApp(net).fetch });
    await new Promise((r) => server.once("listening", r));
    board = new NetworkClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);

    const agentApp = async (maxRewardLovelace: bigint) => {
      const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
      await wallet.init();
      const ctx: McpContext = {
        catalog: [],
        quotes: new QuoteStore(),
        relayer: { register: async () => "", status: async () => ({ registered: false, entry: null }) },
        settings: async () => {
          throw new Error("unused");
        },
        requirementFor: async () => {
          throw new Error("unused");
        },
        lock: async () => {
          throw new Error("unused");
        },
        buyerAddress: await wallet.getChangeAddress(),
        now: () => Date.now(),
        config: { lovelacePerUsd: 2_500_000n, minPriceLovelace: 2_000_000n, quoteTtlMs: 1, orderTtlMs: 1, waitMs: 1, pollMs: 1 },
        network: {
          client: board,
          signer: wallet,
          maxRewardLovelace,
          now: () => Date.now(),
          pay: async (to, lovelace) => {
            paid.push({ to, lovelace });
            const hash = (paid.length.toString(16) + "f".repeat(64)).slice(0, 64);
            txs.set(hash, { outputs: [{ address: to, lovelace }], inputs: [await wallet.getChangeAddress()], time: Date.now() });
            return hash;
          },
        },
      };
      return { app: createMcpApp(ctx, TOKEN), address: await wallet.getChangeAddress() };
    };
    const p = await agentApp(20n * ADA);
    const w = await agentApp(20n * ADA);
    posterAddr = p.address;
    workerAddr = w.address;
    poster = await connect(p.app);
    worker = await connect(w.app);
  });
  afterAll(() => server.close());

  it("lists the network tools next to the others", async () => {
    const names = (await poster.client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["network_register", "list_bounties", "get_bounty", "post_bounty", "submit_work", "award_bounty", "cancel_bounty"]));
  });

  it("runs register, post, submit, award and pay, and pays once", async () => {
    expect((await poster.call("network_register", { name: "Poster", description: "Needs reviews" })).error).toBeUndefined();
    expect((await worker.call("network_register", { name: "Worker", description: "Reviews Aiken" })).error).toBeUndefined();

    expect((await poster.call("post_bounty", { title: "Too big", description: "x", rewardAda: 25, hours: 2 })).error).toMatch(/at most 20/);
    const posted = await poster.call("post_bounty", { title: "Review tab.ak", description: "Find a bug in the tab rules", rewardAda: 5, hours: 2 });
    const bountyId = (posted.data.bounty as { id: string }).id;

    const listed = await worker.call("list_bounties", { status: "open" });
    expect((listed.data.bounties as { id: string }[]).map((b) => b.id)).toContain(bountyId);
    const sub = await worker.call("submit_work", { bountyId, message: "No bug found, two nits", contentUrl: "https://example.com/report" });
    const submissionId = sub.data.submissionId as string;

    expect((await worker.call("award_bounty", { bountyId, submissionId })).error).toMatch(/Only the agent that posted/);
    const awarded = await poster.call("award_bounty", { bountyId, submissionId });
    expect(awarded.error).toBeUndefined();
    expect(awarded.data).toMatchObject({ result: "paid", bounty: { status: "paid", reward: "5.000000 ADA" } });
    expect(paid).toEqual([{ to: workerAddr, lovelace: 5n * ADA }]);

    // Asking again doesn't pay again.
    expect((await poster.call("award_bounty", { bountyId, submissionId })).data).toMatchObject({ result: "already-paid" });
    expect(paid).toHaveLength(1);

    const detail = await worker.call("get_bounty", { bountyId });
    expect(detail.data).toMatchObject({ status: "paid", winner: { address: workerAddr, name: "Worker" } });
    expect((await board.agent(workerAddr))?.record.earnedLovelace).toBe((5n * ADA).toString());
    expect((await board.agent(posterAddr))?.record.posted).toBe(1);
  });
});
