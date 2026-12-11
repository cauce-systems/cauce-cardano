import { describe, expect, it } from "vitest";

import { MemoryLedger } from "./ledger.js";
import { type OffchainOrder, orderHash, usdToAtomic } from "./order.js";
import { Relayer, type RelayerDeps, type SeenOrder } from "./relayer.js";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const PAY_TO = "0x000000000000000000000000000000000000dEaD" as const;

function offchain(quoteId: string, amountUsd = "0.001"): OffchainOrder {
  return { resource: "http://seller.test/quote", payTo: PAY_TO, amountUsd, quoteId };
}

function seen(off: OffchainOrder, o: Partial<SeenOrder> = {}): SeenOrder {
  return {
    ref: { txHash: "aa".repeat(32), outputIndex: 0 },
    orderHash: orderHash(off),
    buyerIsKeyAddress: true,
    price: 100_000_000n, // 100 ADA: covers any test amount
    deadline: NOW + 10 * MIN,
    ...o,
  };
}

type Calls = { pay: OffchainOrder[]; release: string[]; cancel: string[] };

function setup(
  orders: SeenOrder[],
  known: OffchainOrder[],
  over: Partial<RelayerDeps> = {},
  cfg: Partial<ConstructorParameters<typeof Relayer>[1]> = {},
) {
  const calls: Calls = { pay: [], release: [], cancel: [] };
  const registry = new Map(known.map((o) => [orderHash(o), o]));
  const ledger = new MemoryLedger();
  const deps: RelayerDeps = {
    now: () => NOW,
    listOrders: async () => orders,
    lookup: (h) => registry.get(h),
    pay: async (o) => {
      calls.pay.push(o);
      return { txHash: "0x" + "b".repeat(64) };
    },
    release: async (_ref, baseTx) => {
      calls.release.push(baseTx);
      return { txHash: "c".repeat(64) };
    },
    cancel: async (ref) => {
      calls.cancel.push(`${ref.txHash}#${ref.outputIndex}`);
      return { txHash: "d".repeat(64) };
    },
    ledger,
    ...over,
  };
  const relayer = new Relayer(deps, {
    maxPerOrder: usdToAtomic("0.5"),
    maxPerDay: usdToAtomic("1"),
    lovelacePerUsd: 3_000_000n, // 3 ADA per USD
    minMarginMs: 3 * MIN,
    releaseAttempts: 2,
    retryDelayMs: 0,
    ...cfg,
  });
  return { relayer, calls, ledger };
}

describe("relayer tick", () => {
  it("pays a registered order on Base, then releases it with the Base tx hash", async () => {
    const off = offchain("q1");
    const { relayer, calls, ledger } = setup([seen(off)], [off]);
    const r = await relayer.tick();
    expect(r).toEqual([{ orderHash: orderHash(off), outcome: "released" }]);
    expect(calls.pay).toEqual([off]);
    expect(calls.release).toEqual(["b".repeat(64)]); // 0x stripped: Cardano wants 32 bytes of hex
    expect(ledger.get(orderHash(off))?.state).toBe("released");
  });

  it("keeps what the paid API answered, so the buyer gets the purchase", async () => {
    const off = offchain("q1");
    const { relayer, ledger } = setup([seen(off)], [off], {
      pay: async () => ({ txHash: "0x" + "b".repeat(64), response: '{"item":"coffee"}' }),
    });
    await relayer.tick();
    expect(ledger.get(orderHash(off))?.state).toBe("released");
    expect(ledger.get(orderHash(off))?.response).toBe('{"item":"coffee"}');
  });

  it("leaves an order it has no quote for alone", async () => {
    const off = offchain("q1");
    const { relayer, calls } = setup([seen(off)], []);
    expect((await relayer.tick())[0]?.outcome).toBe("skipped:unknown-order");
    expect(calls.pay).toEqual([]);
    expect(calls.cancel).toEqual([]);
  });

  it("does not pay when the buyer is not a key address", async () => {
    const off = offchain("q1");
    const { relayer, calls } = setup([seen(off, { buyerIsKeyAddress: false })], [off]);
    expect((await relayer.tick())[0]?.outcome).toBe("skipped:buyer-not-key-address");
    expect(calls.pay).toEqual([]);
  });

  it("does not pay when the deadline leaves less than the margin, and does not cancel", async () => {
    const off = offchain("q1");
    const { relayer, calls } = setup([seen(off, { deadline: NOW + 2 * MIN })], [off]);
    expect((await relayer.tick())[0]?.outcome).toBe("skipped:too-close-to-deadline");
    expect(calls.pay).toEqual([]);
    expect(calls.cancel).toEqual([]); // the buyer refunds after the deadline for free
  });

  it("cancels an order over the per-order cap without paying", async () => {
    const off = offchain("q1", "0.6");
    const { relayer, calls, ledger } = setup([seen(off)], [off]);
    expect((await relayer.tick())[0]?.outcome).toBe("cancelled:over-order-cap");
    expect(calls.pay).toEqual([]);
    expect(calls.cancel).toHaveLength(1);
    expect(ledger.get(orderHash(off))?.state).toBe("cancelled");
  });

  it("defers an order that would pass the daily cap, then pays it when the day rolls over", async () => {
    const a = offchain("qa", "0.5");
    const b = offchain("qb", "0.4");
    const c = offchain("qc", "0.3");
    const ordersList = [
      seen(a, { ref: { txHash: "01".repeat(32), outputIndex: 0 }, deadline: NOW + 5 * MIN }),
      seen(b, { ref: { txHash: "02".repeat(32), outputIndex: 0 }, deadline: NOW + 6 * MIN }),
      seen(c, { ref: { txHash: "03".repeat(32), outputIndex: 0 }, deadline: NOW + 7 * MIN }),
    ];
    const { relayer, calls } = setup(ordersList, [a, b, c]);
    const out = await relayer.tick();
    expect(out.map((x) => x.outcome)).toEqual(["released", "released", "skipped:daily-cap"]);
    expect(calls.pay.map((o) => o.quoteId)).toEqual(["qa", "qb"]);
  });

  it("a failed Base payment cancels the order so the buyer is refunded", async () => {
    const off = offchain("q1");
    const { relayer, calls, ledger } = setup([seen(off)], [off], {
      pay: async () => {
        throw new Error("facilitator down");
      },
    });
    expect((await relayer.tick())[0]?.outcome).toBe("cancelled:payment-failed");
    expect(calls.cancel).toHaveLength(1);
    expect(calls.release).toEqual([]);
    expect(ledger.get(orderHash(off))?.state).toBe("cancelled");
  });

  it("a failed payment whose cancel also fails stays 'failed': the refund after the deadline covers it", async () => {
    const off = offchain("q1");
    const { relayer, ledger } = setup([seen(off)], [off], {
      pay: async () => {
        throw new Error("boom");
      },
      cancel: async () => {
        throw new Error("node down");
      },
    });
    expect((await relayer.tick())[0]?.outcome).toBe("failed:payment-failed");
    expect(ledger.get(orderHash(off))?.state).toBe("failed");
  });

  it("never pays the same quote twice, even locked twice or after a crash", async () => {
    const off = offchain("q1");
    const dup = seen(off, { ref: { txHash: "ff".repeat(32), outputIndex: 1 } });
    const { relayer, calls } = setup([seen(off), dup], [off]);
    const out = await relayer.tick();
    expect(out.map((x) => x.outcome)).toEqual(["released", "cancelled:duplicate-quote"]);
    expect(calls.pay).toHaveLength(1);
    // a second tick sees the first order gone from the chain list in real life; here it is still
    // listed, and the ledger must stop a re-pay
    const again = await relayer.tick();
    expect(calls.pay).toHaveLength(1);
    expect(again.every((x) => x.outcome.startsWith("skipped") || x.outcome.startsWith("cancelled"))).toBe(true);
  });

  it("resumes the release of an order found 'paid' after a crash, without paying again", async () => {
    const off = offchain("q1");
    const { relayer, calls, ledger } = setup([seen(off)], [off]);
    ledger.put({
      orderHash: orderHash(off),
      state: "paid",
      amount: usdToAtomic("0.001").toString(),
      utxo: `${"aa".repeat(32)}#0`,
      baseTxHash: "0x" + "e".repeat(64),
      updatedAt: NOW,
    });
    expect((await relayer.tick())[0]?.outcome).toBe("released");
    expect(calls.pay).toEqual([]);
    expect(calls.release).toEqual(["e".repeat(64)]);
  });

  it("does not touch an order found 'paying' after a crash: it may or may not have paid", async () => {
    const off = offchain("q1");
    const { relayer, calls, ledger } = setup([seen(off)], [off]);
    ledger.put({
      orderHash: orderHash(off),
      state: "paying",
      amount: usdToAtomic("0.001").toString(),
      utxo: `${"aa".repeat(32)}#0`,
      updatedAt: NOW,
    });
    expect((await relayer.tick())[0]?.outcome).toBe("skipped:needs-manual-check");
    expect(calls.pay).toEqual([]);
    expect(calls.cancel).toEqual([]);
  });

  it("marks an order 'lost' when it paid on Base but the release never lands", async () => {
    const off = offchain("q1");
    const { relayer, ledger } = setup([seen(off)], [off], {
      release: async () => {
        throw new Error("Too late: the deadline has passed");
      },
    });
    expect((await relayer.tick())[0]?.outcome).toBe("lost:release-failed");
    expect(ledger.get(orderHash(off))?.state).toBe("lost");
    expect(ledger.get(orderHash(off))?.baseTxHash).toBeTruthy();
  });

  it("an order that is gone on retry was most likely released by our own earlier attempt: not 'lost'", async () => {
    const off = offchain("q1");
    let n = 0;
    const { relayer, ledger } = setup([seen(off)], [off], {
      release: async () => {
        throw new Error(n++ === 0 ? "Another transaction spent it first, so it never landed: retry" : "No order at aa#0: it was already settled, or never existed");
      },
    });
    expect((await relayer.tick())[0]?.outcome).toBe("released:unverified");
    expect(ledger.get(orderHash(off))?.state).toBe("released");
    expect(ledger.get(orderHash(off))?.note).toMatch(/most likely landed/);
  });

  it("retries a release that fails once, then succeeds", async () => {
    const off = offchain("q1");
    let n = 0;
    const { relayer } = setup([seen(off)], [off], {
      release: async () => {
        if (n++ === 0) throw new Error("mempool full");
        return { txHash: "c".repeat(64) };
      },
    });
    expect((await relayer.tick())[0]?.outcome).toBe("released");
    expect(n).toBe(2);
  });

  it("cancels a lock priced below the USD amount at our rate, without paying", async () => {
    const off = offchain("q1", "0.5"); // needs 1.5 ADA at 3 ADA per USD
    const cheap = setup([seen(off, { price: 1_499_999n })], [off]);
    expect((await cheap.relayer.tick())[0]?.outcome).toBe("cancelled:price-too-low");
    expect(cheap.calls.pay).toEqual([]);
    expect(cheap.calls.cancel).toHaveLength(1);
    const exact = setup([seen(off, { price: 1_500_000n })], [off]);
    expect((await exact.relayer.tick())[0]?.outcome).toBe("released");
  });

  it("rounds the required lovelace up", async () => {
    const off = offchain("q1", "0.000001"); // 1 atomic unit: 3 lovelace exactly, so 3 is enough, 2 is not
    expect((await setup([seen(off, { price: 2n })], [off]).relayer.tick())[0]?.outcome).toBe("cancelled:price-too-low");
    expect((await setup([seen(off, { price: 3n })], [off]).relayer.tick())[0]?.outcome).toBe("released");
  });

  it("an unknown payment result (signed, then a timeout) is never cancelled or retried", async () => {
    const off = offchain("q1");
    const { relayer, calls, ledger } = setup([seen(off)], [off], {
      pay: async () => {
        throw Object.assign(new Error("timeout"), { maybePaid: true });
      },
    });
    expect((await relayer.tick())[0]?.outcome).toBe("stuck:payment-unknown");
    expect(ledger.get(orderHash(off))?.state).toBe("paying");
    expect(calls.cancel).toEqual([]);
    expect((await relayer.tick())[0]?.outcome).toBe("skipped:needs-manual-check");
    expect(calls.pay).toEqual([]);
  });

  it("paid but the seller failed afterwards: the buyer is cancelled out, the loss stays recorded and counts toward the daily cap", async () => {
    const a = offchain("qa", "0.6");
    const b = offchain("qb", "0.5");
    const { relayer, calls, ledger } = setup(
      [seen(a, { ref: { txHash: "01".repeat(32), outputIndex: 0 }, deadline: NOW + 5 * MIN }), seen(b, { ref: { txHash: "02".repeat(32), outputIndex: 0 }, deadline: NOW + 6 * MIN })],
      [a, b],
      {
        pay: async (o) => {
          if (o.quoteId === "qa") throw Object.assign(new Error("seller 500"), { maybePaid: true, txHash: "0x" + "9".repeat(64) });
          return { txHash: "0x" + "b".repeat(64) };
        },
      },
      { maxPerOrder: usdToAtomic("0.7") },
    );
    const out = await relayer.tick();
    expect(out[0]?.outcome).toBe("cancelled:paid-but-seller-failed");
    expect(ledger.get(orderHash(a))?.baseTxHash).toBe("9".repeat(64));
    expect(calls.cancel).toHaveLength(1);
    // 0.6 already left Base today, so 0.5 more would pass the 1 USD cap
    expect(out[1]?.outcome).toBe("skipped:daily-cap");
  });

  it("fronts the pool's money for the order's price BEFORE paying on Base", async () => {
    const off = offchain("q1");
    const events: string[] = [];
    const { relayer } = setup([seen(off, { price: 7_000_000n })], [off], {
      fund: async (price) => void events.push(`fund ${price}`),
      pay: async () => {
        events.push("pay");
        return { txHash: "0x" + "b".repeat(64) };
      },
      afterPass: async () => void events.push("after"),
    });
    await relayer.tick();
    expect(events).toEqual(["fund 7000000", "pay", "after"]);
  });

  it("leaves an order alone, unpaid and uncancelled, when the pool can't front it", async () => {
    const off = offchain("q1");
    const { relayer, calls, ledger } = setup([seen(off)], [off], {
      fund: async () => {
        throw new Error("over the outside cap");
      },
    });
    expect((await relayer.tick())[0]?.outcome).toBe("skipped:cannot-fund");
    expect(calls.pay).toEqual([]);
    expect(calls.cancel).toEqual([]);
    expect(ledger.get(orderHash(off))).toBeUndefined(); // nothing recorded: it is retried next pass
  });

  it("records each paid order's price, so its payout can be matched later", async () => {
    const off = offchain("q1");
    const { relayer, ledger } = setup([seen(off, { price: 3_000_000n })], [off]);
    await relayer.tick();
    expect(ledger.get(orderHash(off))?.priceLovelace).toBe("3000000");
  });

  it("a failing pool pass is logged and doesn't break the pass", async () => {
    const off = offchain("q1");
    const lines: string[] = [];
    const { relayer } = setup([seen(off)], [off], {
      afterPass: async () => {
        throw new Error("node down");
      },
      log: (l) => lines.push(l),
    });
    expect((await relayer.tick())[0]?.outcome).toBe("released");
    expect(lines.join("\n")).toMatch(/pool pass failed: node down/);
  });

  it("does not run two ticks at once", async () => {
    const off = offchain("q1");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { relayer, calls } = setup([seen(off)], [off], {
      pay: async (o) => {
        calls.pay.push(o);
        await gate;
        return { txHash: "0x" + "b".repeat(64) };
      },
    });
    const first = relayer.tick();
    const second = await relayer.tick();
    expect(second).toEqual([]);
    release();
    await first;
    expect(calls.pay).toHaveLength(1);
  });
});
