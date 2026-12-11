import { describe, expect, it } from "vitest";
import {
  maxRedeemable,
  payableLovelace,
  payoutForRedeem,
  POOL_MIN_LOVELACE,
  poolValue,
  positionOf,
  sharesForDeposit,
  shareValueLovelace,
} from "./math";
import type { PoolState } from "./types";

const pool = (over: Partial<PoolState> = {}): PoolState => ({
  source: "sample",
  cardanoLovelace: 30_000_000_000n,
  outsideLovelace: 10_000_000_000n,
  outsideCapLovelace: 20_000_000_000n,
  shares: 38_000_000_000n,
  cauceOwedLovelace: 0n,
  ...over,
});

describe("share math (spec/pool.md › Share math)", () => {
  it("V = B + O - F", () => {
    expect(poolValue(pool())).toBe(40_000_000_000n);
    // Cauce's held fees (cauce_owed) are not the shareholders' (INV-P11)
    expect(poolValue(pool({ cauceOwedLovelace: 25_000_000n }))).toBe(39_975_000_000n);
  });

  it("Cauce's held fees lower what a share is worth and raise what a deposit mints", () => {
    const withFees = pool({ cauceOwedLovelace: 2_000_000_000n }); // V = 38,000 ADA = S
    expect(shareValueLovelace(withFees)).toBe(1_000_000n);
    expect(sharesForDeposit(withFees, 100_000_000n)).toBe(100_000_000n);
    expect(payoutForRedeem(withFees, 100_000_000n)).toBe(100_000_000n);
  });

  it("a deposit mints floor(d * S / V)", () => {
    // 100 ADA into V = 40,000 ADA, S = 38,000 shares → 95 shares exactly
    expect(sharesForDeposit(pool(), 100_000_000n)).toBe(95_000_000n);
    // rounds down
    expect(sharesForDeposit(pool({ shares: 3n, cardanoLovelace: 7n, outsideLovelace: 0n }), 5n)).toBe(2n);
  });

  it("a deposit into a pool with V == 0 mints nothing (INV-P10)", () => {
    expect(sharesForDeposit(pool({ cardanoLovelace: 0n, outsideLovelace: 0n }), 100n)).toBe(0n);
  });

  it("a redemption pays floor(m * V / S)", () => {
    expect(payoutForRedeem(pool(), 95_000_000n)).toBe(100_000_000n);
    expect(payoutForRedeem(pool({ shares: 3n, cardanoLovelace: 7n, outsideLovelace: 0n }), 2n)).toBe(4n);
  });

  it("value per share rounds down to the lovelace (6 decimals of ADA)", () => {
    // 40,000 ADA / 38,000 shares = 1.052631578… ADA per share
    expect(shareValueLovelace(pool())).toBe(1_052_631n);
    expect(shareValueLovelace(pool({ shares: 0n }))).toBe(0n);
  });

  it("deposit then redeem never returns more than was put in (INV-P5)", () => {
    const p = pool({ shares: 7n, cardanoLovelace: 10n, outsideLovelace: 3n });
    for (let d = 1n; d < 50n; d++) {
      const m = sharesForDeposit(p, d);
      const after = { ...p, cardanoLovelace: p.cardanoLovelace + d, shares: p.shares + m };
      expect(payoutForRedeem(after, m)).toBeLessThanOrEqual(d);
    }
  });
});

describe("payableLovelace", () => {
  it("is B less Cauce's held fees and the pool UTxO's own minimum (INV-P12)", () => {
    const p = pool({ cardanoLovelace: 50_000_000n, cauceOwedLovelace: 3_000_000n });
    expect(payableLovelace(p)).toBe(50_000_000n - 3_000_000n - POOL_MIN_LOVELACE);
  });

  it("is never negative", () => {
    expect(payableLovelace(pool({ cardanoLovelace: 1_000_000n }))).toBe(0n);
  });
});

describe("positionOf", () => {
  it("values the investor's shares and caps what can be redeemed now by what the pool can pay on Cardano", () => {
    // V = 40,000 ADA, only 50 on Cardano, 2 of them the pool UTxO's minimum
    const p = pool({ cardanoLovelace: 50_000_000n, outsideLovelace: 39_950_000_000n });
    const pos = positionOf(p, 95_000_000n);
    expect(pos.shares).toBe(95_000_000n);
    expect(pos.valueLovelace).toBe(100_000_000n);
    expect(pos.redeemableNowLovelace).toBe(48_000_000n);
  });

  it("is empty for no shares", () => {
    expect(positionOf(pool(), 0n)).toEqual({ shares: 0n, valueLovelace: 0n, redeemableNowLovelace: 0n });
  });
});

describe("maxRedeemable", () => {
  it("is what the wallet holds when the Cardano balance covers it", () => {
    expect(maxRedeemable(pool(), 95_000_000n)).toBe(95_000_000n);
  });

  it("is capped so the payout fits in what the pool can pay on Cardano", () => {
    const p = pool({ cardanoLovelace: 60_000_000n, outsideLovelace: 39_950_000_000n, cauceOwedLovelace: 10_000_000n });
    const m = maxRedeemable(p, 95_000_000n);
    expect(payoutForRedeem(p, m)).toBeLessThanOrEqual(48_000_000n);
    expect(payoutForRedeem(p, m + 1n)).toBeGreaterThan(48_000_000n);
  });

  it("never burns the last share in circulation (INV-P10)", () => {
    const p = pool({ shares: 10n, cardanoLovelace: 1_000_000_000n, outsideLovelace: 0n });
    expect(maxRedeemable(p, 10n)).toBe(9n);
  });

  it("is 0 for no shares", () => {
    expect(maxRedeemable(pool(), 0n)).toBe(0n);
  });
});
