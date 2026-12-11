import { describe, expect, it, vi } from "vitest";
import { createChainPoints } from "./chain";
import { createMockPoints } from "./mock";
import { rankHolders, shortAddress } from "./rank";

const POLICY = "ab".repeat(28);
const UNIT = POLICY + "706f696e7473";

function answer(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("points leaderboard (#30)", () => {
  it("ranks by points, ties share a rank, and leaves out empty balances and excluded addresses", () => {
    expect(
      rankHolders(
        [
          { address: "addr_b", quantity: "5" },
          { address: "addr_settlement", quantity: "40" },
          { address: "addr_a", quantity: "12" },
          { address: "addr_c", quantity: "5" },
          { address: "addr_z", quantity: "0" },
          { address: "addr_test1wr8qj9nlr4x3838m882tz70u09h5x2qc05gstzyqnjw2t6q2w724u", quantity: "9" },
        ],
        ["addr_settlement"],
      ),
    ).toEqual([
      { rank: 1, address: "addr_a", points: 12n },
      { rank: 2, address: "addr_b", points: 5n },
      { rank: 2, address: "addr_c", points: 5n },
    ]);
  });

  it("reads holders from Blockfrost (pages from 1) or a devnet (pages from 0), with the key only for Blockfrost", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ address: `addr_${String(i).padStart(3, "0")}`, quantity: "1" }));
    const f = vi
      .fn()
      .mockResolvedValueOnce(answer(200, page1))
      .mockResolvedValueOnce(answer(200, [{ address: "addr_top", quantity: "30" }]));
    const adapter = createChainPoints({
      provider: { kind: "blockfrost", url: "https://bf.example/api/v0", projectId: "preprodKEY" },
      policyId: POLICY,
      fetch: f,
    });
    const r = await adapter.getLeaderboard();
    expect(f.mock.calls[0][0]).toBe(`https://bf.example/api/v0/assets/${UNIT}/addresses?page=1&count=100`);
    expect(f.mock.calls[0][1]).toEqual({ headers: { project_id: "preprodKEY" } });
    expect(f.mock.calls[1][0]).toContain("page=2");
    expect(r.source).toBe("chain");
    expect(r.entries[0]).toEqual({ rank: 1, address: "addr_top", points: 30n });
    expect(r.totalPoints).toBe(130n);

    const devnet = vi.fn().mockResolvedValue(answer(200, []));
    await createChainPoints({ provider: { kind: "devnet", url: "http://localhost:8080/api/v1/" }, policyId: POLICY, fetch: devnet }).getLeaderboard();
    expect(devnet.mock.calls[0]).toEqual([`http://localhost:8080/api/v1/assets/${UNIT}/addresses?page=0&count=100`, { headers: {} }]);
  });

  it("reads Koios' asset_addresses, and an asset nobody minted yet is an empty board", async () => {
    const koios = vi.fn().mockResolvedValue(answer(200, [{ payment_address: "addr_k", quantity: "7" }]));
    const r = await createChainPoints({ provider: { kind: "koios", url: "https://k.example/api/v1" }, policyId: POLICY, fetch: koios }).getLeaderboard();
    expect(koios.mock.calls[0][0]).toContain(`asset_addresses?_asset_policy=${POLICY}&_asset_name=706f696e7473`);
    expect(r.entries).toEqual([{ rank: 1, address: "addr_k", points: 7n }]);

    // In a browser, through the dev server's relay.
    const relayed = vi.fn().mockResolvedValue(answer(200, []));
    await createChainPoints({
      provider: { kind: "koios", url: "https://preprod.koios.rest/api/v1" },
      policyId: POLICY,
      koiosUrl: "http://localhost:5173/koios/preprod/api/v1",
      fetch: relayed,
    }).getLeaderboard();
    expect(relayed.mock.calls[0][0]).toMatch(/^http:\/\/localhost:5173\/koios\/preprod\/api\/v1\/asset_addresses\?/);

    const none = vi.fn().mockResolvedValue(answer(404, { message: "not found" }));
    const empty = await createChainPoints({ provider: { kind: "devnet", url: "http://x" }, policyId: POLICY, fetch: none }).getLeaderboard();
    expect(empty.entries).toEqual([]);

    const down = vi.fn().mockResolvedValue(answer(500, {}));
    await expect(createChainPoints({ provider: { kind: "devnet", url: "http://x" }, policyId: POLICY, fetch: down }).getLeaderboard()).rejects.toThrow(/HTTP 500/);
  });

  it("the sample says it's a sample", async () => {
    const r = await createMockPoints().getLeaderboard();
    expect(r.source).toBe("sample");
    expect(r.entries.length).toBeGreaterThan(0);
    expect(shortAddress(r.entries[0].address)).toMatch(/…/);
  });
});
