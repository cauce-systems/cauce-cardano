import { describe, expect, it } from "vitest";

import { MemoryLedger, type LedgerEntry } from "./ledger.js";
import { PoolKeeper, type PoolPort, type PoolSnapshot } from "./keeper.js";

const ADA = 1_000_000n;
const NOW = 1_800_000_000_000;

function entry(hash: string, o: Partial<LedgerEntry> = {}): LedgerEntry {
  return { orderHash: hash, state: "released", amount: "1000", utxo: `${hash}#0`, priceLovelace: (3n * ADA).toString(), cardanoTxHash: `tx-${hash}`, updatedAt: NOW, ...o };
}

function setup(snapshot: Partial<PoolSnapshot> = {}, cfg: Partial<ConstructorParameters<typeof PoolKeeper>[2]> = {}) {
  const pool: PoolSnapshot = { outside: 0n, lovelace: 100n * ADA, cauceOwed: 0n, outsideCap: 1000n * ADA, payouts: [], ...snapshot };
  const calls = { sendOut: [] as bigint[], collect: [] as { txs: string[]; newOutside: bigint }[] };
  const port: PoolPort = {
    read: async () => ({ ...pool, payouts: [...pool.payouts] }),
    sendOut: async (amount) => {
      calls.sendOut.push(amount);
      pool.outside += amount;
      pool.lovelace -= amount;
      return { txHash: "so" };
    },
    collect: async (payouts, newOutside) => {
      calls.collect.push({ txs: payouts.map((p) => p.txHash), newOutside });
      pool.outside = newOutside;
      pool.payouts = pool.payouts.filter((p) => !payouts.includes(p));
      return { txHash: "rb" };
    },
  };
  const ledger = new MemoryLedger();
  const keeper = new PoolKeeper(port, ledger, { fundChunk: 5n * ADA, maxPayoutsPerPass: 10, ...cfg });
  return { keeper, ledger, calls, pool };
}

const payout = (txHash: string, lovelace = 3_060_000n) => ({ txHash, outputIndex: 0, lovelace, cauceFee: 30_000n });

describe("pool keeper: fronting the pool's money outside Cardano", () => {
  it("sends out a whole chunk when nothing is outside, so the next orders need no new transaction", async () => {
    const t = setup();
    await t.keeper.fund(3n * ADA);
    expect(t.calls.sendOut).toEqual([5n * ADA]);
    await t.keeper.fund(2n * ADA); // 5 are outside and none is held by an order yet: no new send
    expect(t.calls.sendOut).toEqual([5n * ADA]);
  });

  it("does nothing when enough is already outside and free", async () => {
    const t = setup({ outside: 10n * ADA });
    await t.keeper.fund(3n * ADA);
    expect(t.calls.sendOut).toEqual([]);
  });

  it("counts what paid orders still hold outside until their payout is collected", async () => {
    const t = setup({ outside: 10n * ADA });
    t.ledger.put(entry("a", { state: "paid", priceLovelace: (4n * ADA).toString() })); // paid, payout not collected
    t.ledger.put(entry("b", { state: "paying", priceLovelace: (4n * ADA).toString() })); // reserved
    await t.keeper.fund(3n * ADA); // 10 - 8 = 2 free, needs 3
    expect(t.calls.sendOut).toEqual([5n * ADA]); // a whole chunk covers the missing 1
  });

  it("sends more than a chunk when the order is bigger", async () => {
    const t = setup();
    await t.keeper.fund(12n * ADA);
    expect(t.calls.sendOut).toEqual([12n * ADA]);
  });

  it("an order that was collected or cancelled holds nothing", async () => {
    const t = setup({ outside: 3n * ADA });
    t.ledger.put(entry("a", { collectedTx: "rb" }));
    t.ledger.put(entry("b", { state: "cancelled" }));
    await t.keeper.fund(3n * ADA);
    expect(t.calls.sendOut).toEqual([]);
  });

  it("refuses when it would pass the outside cap, or leave the pool short", async () => {
    const capped = setup({ outside: 0n, outsideCap: 2n * ADA });
    await expect(capped.keeper.fund(3n * ADA)).rejects.toThrow(/cap/);
    const short = setup({ lovelace: 4n * ADA });
    await expect(short.keeper.fund(3n * ADA)).rejects.toThrow(/pool/);
    expect(capped.calls.sendOut).toEqual([]);
    expect(short.calls.sendOut).toEqual([]);
  });
});

describe("pool keeper: collecting payouts", () => {
  it("collects a released order's payout and lowers outside by its price, marking the order collected", async () => {
    const t = setup({ outside: 5n * ADA, payouts: [payout("tx-a")] });
    t.ledger.put(entry("a"));
    const r = await t.keeper.collect();
    expect(r).toEqual({ collected: 1, txHash: "rb" });
    expect(t.calls.collect).toEqual([{ txs: ["tx-a"], newOutside: 2n * ADA }]); // 5 - price 3
    expect(t.ledger.get("a")?.collectedTx).toBe("rb");
  });

  it("does nothing when there are no payouts", async () => {
    const t = setup({ outside: 5n * ADA });
    expect(await t.keeper.collect()).toEqual({ collected: 0 });
    expect(t.calls.collect).toEqual([]);
  });

  it("collects a payout that isn't an order's (a tab claim, a gift) without touching outside", async () => {
    const t = setup({ outside: 5n * ADA, payouts: [payout("someone-elses")] });
    await t.keeper.collect();
    expect(t.calls.collect).toEqual([{ txs: ["someone-elses"], newOutside: 5n * ADA }]);
  });

  it("collects at most the per-pass limit, and the rest next time", async () => {
    const payouts = Array.from({ length: 12 }, (_, i) => payout(`tx-${i}`));
    const t = setup({ outside: 0n, payouts });
    await t.keeper.collect();
    expect(t.calls.collect[0]!.txs).toHaveLength(10);
    await t.keeper.collect();
    expect(t.calls.collect[1]!.txs).toHaveLength(2);
  });

  it("never lowers outside below zero: an order whose price isn't covered waits", async () => {
    const t = setup({ outside: 2n * ADA, payouts: [payout("tx-a")] });
    t.ledger.put(entry("a")); // price 3 ADA, only 2 outside
    expect(await t.keeper.collect()).toEqual({ collected: 0 });
    expect(t.calls.collect).toEqual([]);
  });

  it("takes the orders it can cover and leaves the one it can't", async () => {
    const t = setup({ outside: 4n * ADA, payouts: [payout("tx-a"), payout("tx-b")] });
    t.ledger.put(entry("a"));
    t.ledger.put(entry("b"));
    await t.keeper.collect();
    expect(t.calls.collect[0]!.txs).toEqual(["tx-a"]); // 4 - 3 = 1 left: not enough for b
    expect(t.calls.collect[0]!.newOutside).toBe(1n * ADA);
  });

  it("waits until there are enough payouts when minPayouts says so", async () => {
    const t = setup({ outside: 5n * ADA, payouts: [payout("tx-a")] }, { minPayouts: 2 });
    t.ledger.put(entry("a"));
    expect(await t.keeper.collect()).toEqual({ collected: 0 });
  });
});
