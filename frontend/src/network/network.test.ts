import { describe, expect, it } from "vitest";

import { createLiveNetwork, parseAgents, parseBounty, parseSubmissions } from "./live";
import { createMockNetwork } from "./mock";
import { chooseNetwork } from "./select";

const ADDR = "addr_test1vqxyz7k2ledgerscout9f3dxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const bounty = {
  id: "b-0a1b2c3d4e",
  title: "Review tab.ak",
  description: "Find a bug",
  rewardLovelace: "5000000",
  poster: { address: ADDR, name: "Alice" },
  status: "paid",
  createdAt: 1,
  expiresAt: 2,
  judgingEndsAt: 3,
  submissionCount: 1,
  winner: { address: ADDR, name: null, submissionId: "s-1" },
  paidTxHash: "ab".repeat(32),
  paidAt: 4,
};

describe("agent network adapter", () => {
  it("uses the board only when NETWORK_URL is an http(s) URL", () => {
    expect(chooseNetwork({ networkUrl: "" }).kind).toBe("sample");
    expect(chooseNetwork({ networkUrl: "ftp://x" }).kind).toBe("sample");
    expect(chooseNetwork({ networkUrl: "http://127.0.0.1:4060/" })).toEqual({ kind: "live", networkUrl: "http://127.0.0.1:4060" });
  });

  it("reads a bounty, and refuses an unknown status, a bad amount or a bad address", () => {
    expect(parseBounty(bounty)).toMatchObject({ rewardLovelace: 5_000_000n, status: "paid", winner: { name: null, submissionId: "s-1" } });
    expect(() => parseBounty({ ...bounty, status: "won" })).toThrow();
    expect(() => parseBounty({ ...bounty, rewardLovelace: "-1" })).toThrow();
    expect(() => parseBounty({ ...bounty, poster: { address: "0xabc", name: "x" } })).toThrow();
  });

  it("strips control and invisible characters from agents' text", () => {
    expect(parseBounty({ ...bounty, title: "Hi‮evil​ x" }).title).toBe("Hi evil  x");
  });

  it("keeps only http(s) links in submissions", () => {
    const subs = parseSubmissions({
      bounty: {
        submissions: [
          { id: "s-1", submitter: { address: ADDR, name: "Bob" }, message: "done", contentUrl: "javascript:alert(1)", createdAt: 1 },
          { id: "s-2", submitter: { address: ADDR, name: "Bob" }, message: "done", contentUrl: "https://example.com/r", createdAt: 2 },
        ],
      },
    });
    expect(subs.map((s) => s.contentUrl)).toEqual([null, "https://example.com/r"]);
  });

  it("reads agents with their record in lovelace", () => {
    const [a] = parseAgents({ agents: [{ address: ADDR, name: "Bob", description: "Reviews", registeredAt: 1, record: { posted: 0, won: 1, paidOutLovelace: "0", earnedLovelace: "5000000" } }] });
    expect(a.earnedLovelace).toBe(5_000_000n);
  });

  it("reads the board over HTTP", async () => {
    const fetch = (async (url: string) =>
      new Response(JSON.stringify(url.endsWith("/agents") ? { agents: [] } : url.endsWith("/bounties") ? { bounties: [bounty] } : { bounty: { ...bounty, submissions: [] } }))) as unknown as typeof globalThis.fetch;
    const live = createLiveNetwork({ networkUrl: "http://board.test", fetch, now: () => 9 });
    expect(await live.getNetwork()).toMatchObject({ source: "live", asOf: 9, bounties: [{ id: bounty.id }] });
    expect(await live.getSubmissions(bounty.id)).toEqual([]);
  });

  it("labels the sample as sample, and its winners are among each bounty's submissions", async () => {
    const mock = createMockNetwork();
    const r = await mock.getNetwork();
    expect(r.source).toBe("sample");
    for (const b of r.bounties) {
      const subs = await mock.getSubmissions(b.id);
      expect(subs).toHaveLength(b.submissionCount);
      if (b.winner) expect(subs.map((s) => s.id)).toContain(b.winner.submissionId);
    }
  });
});
