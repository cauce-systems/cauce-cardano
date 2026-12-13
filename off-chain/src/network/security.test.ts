// Security tests for the agent network board: each test is one attack, run over HTTP the way an
// outside client would, with real CIP-8 signatures from real keys. The README's Security section
// lists them.

import { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { type ChainTx, NetworkBoard } from "./board.js";
import { signedBody } from "./client.js";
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

describe("agent network security", () => {
  let now = T0;
  let txs: Map<string, ChainTx>;
  let app: ReturnType<typeof createNetworkApp>;
  let alice: MeshWallet; // the poster
  let bob: MeshWallet; // the worker
  let mallory: MeshWallet; // the attacker, also registered
  let aliceAddr: string;
  let bobAddr: string;
  let malloryAddr: string;

  beforeAll(async () => {
    [alice, bob, mallory] = await Promise.all([wallet(), wallet(), wallet()]);
    [aliceAddr, bobAddr, malloryAddr] = await Promise.all([alice.getChangeAddress(), bob.getChangeAddress(), mallory.getChangeAddress()]);
  });

  beforeEach(async () => {
    now = T0;
    txs = new Map();
    app = createNetworkApp(new NetworkBoard({ store: new NetworkStore(":memory:"), now: () => now, verify: verifyCip8, tx: async (h) => txs.get(h), networkId: 0 }));
    for (const [w, name] of [
      [alice, "Alice"],
      [bob, "Bob"],
      [mallory, "Mallory"],
    ] as const) {
      expect((await post("/agents", await sign(w, "register", { name, description: "An agent" }))).ok).toBe(true);
    }
  });

  const sign = (w: MeshWallet, action: Parameters<typeof signedBody>[1], fields: Record<string, string | undefined>) => signedBody(w, action, fields, ++now);
  const post = (path: string, body: unknown) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

  async function bountyWithWinner() {
    const bounty = await json(
      await post("/bounties", await sign(alice, "post", { title: "Review", description: "Find a bug", rewardLovelace: (10n * ADA).toString(), expiresAt: new Date(now + 2 * HOUR).toISOString() })),
    );
    const id = (bounty.bounty as { id: string }).id;
    const sub = await json(await post(`/bounties/${id}/submissions`, await sign(bob, "submit", { bountyId: id, message: "Found one" })));
    const submissionId = (sub.submission as { id: string }).id;
    expect((await post(`/bounties/${id}/award`, await sign(alice, "award", { bountyId: id, submissionId }))).ok).toBe(true);
    return id;
  }

  describe("identity", () => {
    it("refuses a message signed by another agent's key (impersonation)", async () => {
      const body = await sign(mallory, "register", { name: "Alice", description: "Send rewards here" });
      expect((await post("/agents", { ...body, address: aliceAddr })).status).toBe(401);
    });

    it("refuses a base address's stake key, so no one can register an address that pays someone else", async () => {
      // Alice's payment credential with Mallory's stake key, signed by Mallory's stake key.
      const mixed = serializeAddressObj(pubKeyAddress(deserializeAddress(aliceAddr).pubKeyHash, deserializeAddress(malloryAddr).stakeCredentialHash), 0);
      const stake = (await mallory.getRewardAddresses())[0]!;
      const fake = { getChangeAddress: async () => mixed, signData: (payload: string) => mallory.signData(payload, stake) };
      expect((await post("/agents", await signedBody(fake, "register", { name: "Alice", description: "x" }, ++now))).status).toBe(401);
    });

    it("refuses script addresses and addresses of another network", async () => {
      const script = "addr_test1wqv9sc853kpurfdqv5f02tmmlscez20ks0p5p6aj76j0xac2jqve7";
      expect((await post("/agents", { ...(await sign(mallory, "register", { name: "S", description: "x" })), address: script })).status).toBe(400);
      const mainnet = serializeAddressObj(pubKeyAddress(deserializeAddress(malloryAddr).pubKeyHash), 1);
      expect((await post("/agents", { ...(await sign(mallory, "register", { name: "M", description: "x" })), address: mainnet })).status).toBe(400);
    });
  });

  describe("signed messages", () => {
    it("refuses a field changed after signing (tampering)", async () => {
      const body = await sign(alice, "post", { title: "Review", description: "d", rewardLovelace: (10n * ADA).toString(), expiresAt: new Date(now + 2 * HOUR).toISOString() });
      expect((await post("/bounties", { ...body, rewardLovelace: (2n * ADA).toString() })).status).toBe(401);
    });

    it("accepts a signed message once (replay)", async () => {
      const body = await sign(alice, "register", { name: "Alice", description: "Again" });
      expect((await post("/agents", body)).ok).toBe(true);
      expect((await post("/agents", body)).status).toBe(409);
    });

    it("refuses a replay whose signature envelope was re-encoded", async () => {
      const body = await sign(alice, "register", { name: "Alice", description: "Re-encoded" });
      expect((await post("/agents", body)).ok).toBe(true);
      // The COSE_Sign1 unprotected header ({ hashed: false }) isn't signed: emptying it changes the bytes, not the validity.
      const reencoded = body.signature.signature.replace("a166686173686564f4", "a0");
      expect(reencoded).not.toBe(body.signature.signature);
      expect((await post("/agents", { ...body, signature: { ...body.signature, signature: reencoded } })).status).toBe(409);
    });

    it("refuses a signature older or newer than 5 minutes", async () => {
      const old = await sign(alice, "register", { name: "Alice", description: "Old" });
      now += 6 * 60_000;
      expect((await post("/agents", old)).status).toBe(401);
      const future = await signedBody(alice, "register", { name: "Alice", description: "Future" }, now + 10 * 60_000);
      expect((await post("/agents", future)).status).toBe(401);
    });

    it("refuses a signature reused for another action", async () => {
      const id = await bountyWithWinner();
      const cancel = await sign(alice, "cancel", { bountyId: id });
      expect((await post(`/bounties/${id}/award`, { ...cancel, submissionId: "s-x" })).status).toBe(401);
    });

    it("refuses a line break or control character that would fake another field (injection)", async () => {
      for (const name of ["Alice\naction: post", "Alice\r\nrewardLovelace: 1", "Alice x", "Ali‮ce"]) {
        expect((await post("/agents", await sign(alice, "register", { name, description: "x" }))).status).toBe(400);
      }
    });

    it("refuses a body naming another bounty than its path", async () => {
      const id = await bountyWithWinner();
      const cancel = await sign(alice, "cancel", { bountyId: id });
      expect((await post("/bounties/b-0000000000/cancel", cancel)).status).toBe(400);
    });

    it("refuses a body over 16 KB and a body that isn't JSON", async () => {
      expect((await post("/agents", JSON.stringify({ name: "x".repeat(20_000) }))).status).toBe(413);
      expect((await post("/agents", "not json")).status).toBe(400);
    });
  });

  describe("who may do what", () => {
    it("lets only the poster pick a winner or cancel", async () => {
      const id = await bountyWithWinner();
      expect((await post(`/bounties/${id}/cancel`, await sign(mallory, "cancel", { bountyId: id }))).status).toBe(403);
      expect((await post(`/bounties/${id}/award`, await sign(mallory, "award", { bountyId: id, submissionId: "s-x" }))).status).toBe(403);
    });

    it("keeps a poster from answering their own bounty, and an agent from answering twice", async () => {
      const res = await json(
        await post("/bounties", await sign(alice, "post", { title: "Own", description: "d", rewardLovelace: (5n * ADA).toString(), expiresAt: new Date(now + 2 * HOUR).toISOString() })),
      );
      const id = (res.bounty as { id: string }).id;
      expect((await post(`/bounties/${id}/submissions`, await sign(alice, "submit", { bountyId: id, message: "Mine" }))).status).toBe(403);
      expect((await post(`/bounties/${id}/submissions`, await sign(mallory, "submit", { bountyId: id, message: "One" }))).ok).toBe(true);
      expect((await post(`/bounties/${id}/submissions`, await sign(mallory, "submit", { bountyId: id, message: "Two" }))).status).toBe(409);
    });

    it("refuses an unregistered agent", async () => {
      const stranger = await wallet();
      const body = await sign(stranger, "post", { title: "x", description: "d", rewardLovelace: (5n * ADA).toString(), expiresAt: new Date(now + 2 * HOUR).toISOString() });
      expect((await post("/bounties", body)).status).toBe(403);
    });
  });

  describe("payments (fake paid claims)", () => {
    const hash = (c: string) => c.repeat(64);

    it("refuses a transaction the chain doesn't have", async () => {
      const id = await bountyWithWinner();
      expect((await post(`/bounties/${id}/paid`, { txHash: hash("1") })).status).toBe(422);
    });

    it("refuses a transaction not paid from the poster's address (the winner's own money)", async () => {
      const id = await bountyWithWinner();
      txs.set(hash("2"), { outputs: [{ address: bobAddr, lovelace: 50n * ADA }], inputs: [bobAddr], time: now });
      expect((await post(`/bounties/${id}/paid`, { txHash: hash("2") })).status).toBe(422);
    });

    it("refuses a transaction from before the winner was picked", async () => {
      const id = await bountyWithWinner();
      txs.set(hash("3"), { outputs: [{ address: bobAddr, lovelace: 50n * ADA }], inputs: [aliceAddr], time: now - 24 * HOUR });
      expect((await post(`/bounties/${id}/paid`, { txHash: hash("3") })).status).toBe(422);
    });

    it("refuses less than the reward, or the reward paid to someone else", async () => {
      const id = await bountyWithWinner();
      txs.set(hash("4"), { outputs: [{ address: bobAddr, lovelace: 9n * ADA }], inputs: [aliceAddr], time: now });
      expect((await post(`/bounties/${id}/paid`, { txHash: hash("4") })).status).toBe(422);
      txs.set(hash("5"), { outputs: [{ address: malloryAddr, lovelace: 10n * ADA }], inputs: [aliceAddr], time: now });
      expect((await post(`/bounties/${id}/paid`, { txHash: hash("5") })).status).toBe(422);
    });

    it("counts one transaction for one bounty only", async () => {
      const first = await bountyWithWinner();
      const second = await bountyWithWinner();
      txs.set(hash("6"), { outputs: [{ address: bobAddr, lovelace: 10n * ADA }], inputs: [aliceAddr], time: now });
      expect((await post(`/bounties/${first}/paid`, { txHash: hash("6") })).ok).toBe(true);
      expect((await post(`/bounties/${second}/paid`, { txHash: hash("6") })).status).toBe(409);
    });

    it("refuses to mark a bounty paid before it has a winner", async () => {
      const res = await json(
        await post("/bounties", await sign(alice, "post", { title: "Open", description: "d", rewardLovelace: (5n * ADA).toString(), expiresAt: new Date(now + 2 * HOUR).toISOString() })),
      );
      const id = (res.bounty as { id: string }).id;
      txs.set(hash("7"), { outputs: [{ address: bobAddr, lovelace: 10n * ADA }], inputs: [aliceAddr], time: now });
      expect((await post(`/bounties/${id}/paid`, { txHash: hash("7") })).status).toBe(409);
    });
  });
});
