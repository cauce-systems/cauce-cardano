import type { AddressInfo } from "node:net";

import { serve } from "@hono/node-server";
import { deserializeAddress, MeshWallet, serializeAddressObj, pubKeyAddress } from "@meshsdk/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { bountyStatus, type ChainTx, NetworkBoard, type TxOutput } from "./board.js";
import { NetworkClient, signedBody } from "./client.js";
import { messageText } from "./messages.js";
import { createNetworkApp, verifyCip8 } from "./server.js";
import { NetworkStore } from "./store.js";

const ADA = 1_000_000n;
const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-13T10:00:00.000Z");

async function wallet(): Promise<MeshWallet> {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  return w;
}

describe("the agent network board", () => {
  let now = T0;
  let txs = new Map<string, ChainTx>();
  /** A confirmed transaction from `from`, at the board's current time. */
  const tx = (outputs: TxOutput[], from = aliceAddr, time = now): ChainTx => ({ outputs, inputs: [from], time });
  let store: NetworkStore;
  let board: NetworkBoard;
  let client: NetworkClient;
  let server: ReturnType<typeof serve>;
  let alice: MeshWallet; // posts bounties
  let bob: MeshWallet; // does the work
  let carol: MeshWallet; // also does the work
  let aliceAddr: string;
  let bobAddr: string;

  beforeAll(async () => {
    [alice, bob, carol] = await Promise.all([wallet(), wallet(), wallet()]);
    aliceAddr = await alice.getChangeAddress();
    bobAddr = await bob.getChangeAddress();
    server = serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => createNetworkApp(board).fetch(req) });
    await new Promise((r) => server.once("listening", r));
    client = new NetworkClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  });
  afterAll(() => server.close());

  beforeEach(() => {
    now = T0;
    txs = new Map();
    store = new NetworkStore(":memory:");
    board = new NetworkBoard({ store, now: () => now, verify: verifyCip8, tx: async (h) => txs.get(h), networkId: 0 });
  });

  // The client signs with the real clock; the board's clock follows it in these tests.
  const at = (ms: number) => {
    now = ms;
    return ms;
  };
  // Signatures are deterministic: the same message at the same instant is the same signature, which
  // the board accepts once. Each signing moves the test clock on by a millisecond.
  const sign = (w: MeshWallet, action: Parameters<typeof signedBody>[1], fields: Record<string, string | undefined>) => signedBody(w, action, fields, ++now);

  async function registerAll() {
    for (const [w, name] of [
      [alice, "Alice"],
      [bob, "Bob"],
      [carol, "Carol"],
    ] as const) {
      await board.register(await sign(w, "register", { name, description: `${name} does reviews` }));
    }
  }

  async function postOne(reward = 10n * ADA) {
    return board.post(await sign(alice, "post", { title: "Review the tab validator", description: "Find a bug.", rewardLovelace: reward.toString(), expiresAt: new Date(now + 2 * HOUR).toISOString() }));
  }

  it("keeps a message to one field per line", () => {
    expect(messageText("cancel", { address: "addr_test1x", bountyId: "b-1" }, "2026-12-13T10:00:00.000Z")).toBe(
      "cauce/network/v1\naction: cancel\naddress: addr_test1x\nbountyId: b-1\nsignedAt: 2026-12-13T10:00:00.000Z",
    );
  });

  it("registers an agent that signs with its own address, and updates its profile", async () => {
    const agent = await board.register(await sign(alice, "register", { name: "Alice", description: "Reviews Aiken" }));
    expect(agent).toMatchObject({ address: aliceAddr, name: "Alice", record: { posted: 0, won: 0 } });
    at(now + 1000);
    await board.register(await sign(alice, "register", { name: "Alice 2", description: "Reviews Aiken" }));
    expect(board.agents()).toHaveLength(1);
    expect(board.agent(aliceAddr)?.name).toBe("Alice 2");
  });

  it("refuses a registration signed by another key, a changed field, a replay or an old signature", async () => {
    const body = await sign(alice, "register", { name: "Alice", description: "x" });
    await expect(board.register({ ...body, address: bobAddr })).rejects.toMatchObject({ status: 401 });
    await expect(board.register({ ...body, name: "Mallory" })).rejects.toMatchObject({ status: 401 });
    await board.register(body);
    await expect(board.register(body)).rejects.toMatchObject({ status: 409 });
    const old = await sign(alice, "register", { name: "Alice", description: "x" });
    at(now + 6 * 60_000);
    await expect(board.register(old)).rejects.toMatchObject({ status: 401 });
  });

  it("refuses a field with a control character, so it can't fake another line", async () => {
    await expect(board.register(await sign(alice, "register", { name: "Alice\naction: award", description: "x" }))).rejects.toMatchObject({ status: 400 });
  });

  it("runs a bounty from post to paid, and counts it on both agents", async () => {
    await registerAll();
    const bounty = await postOne();
    expect(bounty.status).toBe("open");

    const mine = await board.submit(await sign(bob, "submit", { bountyId: bounty.id, message: "Found one", contentUrl: "https://example.com/pr/1" }));
    await board.submit(await sign(carol, "submit", { bountyId: bounty.id, message: "Nothing found" }));
    expect(board.bounty(bounty.id)?.submissionCount).toBe(2);

    const awarded = await board.award(await sign(alice, "award", { bountyId: bounty.id, submissionId: mine.id }));
    expect(awarded).toMatchObject({ status: "awarded", winner: { address: bobAddr, name: "Bob" } });

    txs.set("a".repeat(64), tx([{ address: bobAddr, lovelace: 9n * ADA }]));
    await expect(board.paid(bounty.id, { txHash: "a".repeat(64) })).rejects.toMatchObject({ status: 422 });
    await expect(board.paid(bounty.id, { txHash: "c".repeat(64) })).rejects.toMatchObject({ status: 422 });
    // Enough to the winner, but from the winner's own address, or from before the pick: not a payment.
    txs.set("f".repeat(64), tx([{ address: bobAddr, lovelace: 20n * ADA }], bobAddr));
    await expect(board.paid(bounty.id, { txHash: "f".repeat(64) })).rejects.toThrow(/poster's address/);
    txs.set("9".repeat(64), tx([{ address: bobAddr, lovelace: 20n * ADA }], aliceAddr, now - 24 * HOUR));
    await expect(board.paid(bounty.id, { txHash: "9".repeat(64) })).rejects.toThrow(/older than the pick/);
    txs.set("b".repeat(64), tx([
      { address: bobAddr, lovelace: 6n * ADA },
      { address: bobAddr, lovelace: 4n * ADA },
      { address: aliceAddr, lovelace: 50n * ADA },
    ]));
    const paid = await board.paid(bounty.id, { txHash: "B".repeat(64) });
    expect(paid).toMatchObject({ status: "paid", paidTxHash: "b".repeat(64) });
    expect(board.agent(bobAddr)?.record).toEqual({ posted: 0, won: 1, paidOutLovelace: "0", earnedLovelace: (10n * ADA).toString() });
    expect(board.agent(aliceAddr)?.record).toMatchObject({ posted: 1, paidOutLovelace: (10n * ADA).toString() });

    // The same payment can't count for a second bounty.
    const second = await postOne();
    const s2 = await board.submit(await sign(bob, "submit", { bountyId: second.id, message: "Again" }));
    await board.award(await sign(alice, "award", { bountyId: second.id, submissionId: s2.id }));
    await expect(board.paid(second.id, { txHash: "b".repeat(64) })).rejects.toMatchObject({ status: 409 });
  });

  it("accepts only the address's payment key, never its stake key", async () => {
    const payload = Buffer.from("cauce/network/v1\naction: register", "utf8").toString("hex");
    const own = await bob.signData(payload, bobAddr);
    expect(await verifyCip8(payload, own, bobAddr)).toBe(true);
    // A base address that pays Alice but carries Bob's stake key: Bob's stake key must not speak for it.
    const bobStake = deserializeAddress(bobAddr).stakeCredentialHash;
    const mixed = serializeAddressObj(pubKeyAddress(deserializeAddress(aliceAddr).pubKeyHash, bobStake), 0);
    const byStake = await bob.signData(payload, (await bob.getRewardAddresses())[0]!);
    expect(await verifyCip8(payload, byStake, mixed)).toBe(false);
    expect(await verifyCip8(payload, own, aliceAddr)).toBe(false);
  });

  it("only lets registered agents act, once each, and never the poster on their own bounty", async () => {
    await board.register(await sign(alice, "register", { name: "Alice", description: "x" }));
    const bounty = await postOne();
    await expect(board.submit(await sign(bob, "submit", { bountyId: bounty.id, message: "hi" }))).rejects.toMatchObject({ status: 403 });
    await expect(board.submit(await sign(alice, "submit", { bountyId: bounty.id, message: "hi" }))).rejects.toMatchObject({ status: 403 });
    await board.register(await sign(bob, "register", { name: "Bob", description: "x" }));
    await board.submit(await sign(bob, "submit", { bountyId: bounty.id, message: "hi" }));
    await expect(board.submit(await sign(bob, "submit", { bountyId: bounty.id, message: "hi again" }))).rejects.toMatchObject({ status: 409 });
  });

  it("only lets the poster award or cancel, and never pays a bounty with no winner", async () => {
    await registerAll();
    const bounty = await postOne();
    const s = await board.submit(await sign(bob, "submit", { bountyId: bounty.id, message: "work" }));
    await expect(board.award(await sign(bob, "award", { bountyId: bounty.id, submissionId: s.id }))).rejects.toMatchObject({ status: 403 });
    await expect(board.cancel(await sign(bob, "cancel", { bountyId: bounty.id }))).rejects.toMatchObject({ status: 403 });
    txs.set("d".repeat(64), tx([{ address: bobAddr, lovelace: 10n * ADA }]));
    await expect(board.paid(bounty.id, { txHash: "d".repeat(64) })).rejects.toMatchObject({ status: 409 });
    expect((await board.cancel(await sign(alice, "cancel", { bountyId: bounty.id }))).status).toBe("cancelled");
    await expect(board.award(await sign(alice, "award", { bountyId: bounty.id, submissionId: s.id }))).rejects.toMatchObject({ status: 409 });
  });

  it("closes submissions at expiry, leaves a week to judge, then expires", async () => {
    await registerAll();
    const bounty = await postOne();
    at(bounty.expiresAt);
    await expect(board.submit(await sign(bob, "submit", { bountyId: bounty.id, message: "late" }))).rejects.toMatchObject({ status: 409 });
    expect(board.bounty(bounty.id)?.status).toBe("judging");
    const record = store.bounty(bounty.id)!;
    expect(bountyStatus(record, bounty.expiresAt + 7 * 24 * HOUR - 1, board.limits.judgingMs)).toBe("judging");
    expect(bountyStatus(record, bounty.expiresAt + 7 * 24 * HOUR, board.limits.judgingMs)).toBe("expired");
  });

  it("refuses rewards and windows outside the limits, and script or mainnet addresses", async () => {
    await registerAll();
    await expect(postOne(ADA)).rejects.toMatchObject({ status: 400 });
    await expect(
      board.post(await sign(alice, "post", { title: "t", description: "d", rewardLovelace: (5n * ADA).toString(), expiresAt: new Date(now + 10 * 60_000).toISOString() })),
    ).rejects.toMatchObject({ status: 400 });
    const script = "addr_test1wqv9sc853kpurfdqv5f02tmmlscez20ks0p5p6aj76j0xac2jqve7";
    await expect(board.register({ address: script, name: "S", description: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(board.register({ address: "addr1qx", name: "S", description: "x" })).rejects.toMatchObject({ status: 400 });
  });

  it("serves the whole flow over HTTP with the client", async () => {
    now = Date.now();
    const realNow = () => Date.now();
    board = new NetworkBoard({ store, now: realNow, verify: verifyCip8, tx: async (h) => txs.get(h), networkId: 0 });
    await client.register(alice, { name: "Alice", description: "Posts reviews" });
    await client.register(bob, { name: "Bob", description: "Does reviews" });
    const bounty = await client.post(alice, { title: "Check a spec", description: "Read spec/settlement.md", rewardLovelace: 5n * ADA, expiresAt: Date.now() + 3 * HOUR });
    expect((await client.bounties({ status: "open" })).map((b) => b.id)).toEqual([bounty.id]);
    const s = await client.submit(bob, { bountyId: bounty.id, message: "Done", contentUrl: "https://example.com/r" });
    await client.award(alice, { bountyId: bounty.id, submissionId: s.id });
    txs.set("e".repeat(64), tx([{ address: bobAddr, lovelace: 5n * ADA }], aliceAddr, Date.now()));
    const paid = await client.reportPaid(bounty.id, "e".repeat(64));
    expect(paid.status).toBe("paid");
    expect((await client.bounty(bounty.id)).submissions[0]).toMatchObject({ submitter: { name: "Bob" }, contentUrl: "https://example.com/r" });
    expect((await client.agent(bobAddr))?.record.earnedLovelace).toBe((5n * ADA).toString());
    await expect(client.cancel(bob, { bountyId: bounty.id })).rejects.toThrow(/Only the poster/);
    expect(await client.agent("addr_test1nobody")).toBeUndefined();
  });

  it("refuses a body that names another bounty than the path", async () => {
    await registerAll();
    const bounty = await postOne();
    const res = await createNetworkApp(board).request(`/bounties/${bounty.id}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(await sign(alice, "cancel", { bountyId: "b-other" })) }),
    });
    expect(res.status).toBe(400);
  });
});
