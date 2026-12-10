import { describe, expect, it } from "vitest";
import { claimSplit, fee, totals } from "./math";
import type { ProviderSummary } from "./types";

describe("tab math (spec/settlement.md › Claim)", () => {
  it("fee rounds up, in favor of Cauce", () => {
    expect(fee(100_000_000n, 100)).toBe(1_000_000n); // 1% of 100 ADA
    expect(fee(101n, 100)).toBe(2n); // 1.01 → 2
    expect(fee(1n, 100)).toBe(1n);
    expect(fee(0n, 100)).toBe(0n);
    expect(fee(500n, 0)).toBe(0n);
  });

  it("a claim splits delta exactly, no unit lost or created (INV-8)", () => {
    for (const delta of [1n, 99n, 101n, 123_456_789n]) {
      const { cauceFee, payee } = claimSplit(delta, 100);
      expect(cauceFee + payee).toBe(delta);
      expect(cauceFee).toBe(fee(delta, 100));
    }
  });

  it("totals add the providers up", () => {
    const p = (earned: bigint, claimed: bigint, calls: number): ProviderSummary => ({
      id: String(earned),
      name: "",
      endpoint: "",
      payee: "",
      paidCalls: calls,
      earnedLovelace: earned,
      claimedLovelace: claimed,
      receivedLovelace: claimed - fee(claimed, 100),
      unclaimedLovelace: earned - claimed,
      lapsedLovelace: 0n,
      expiringLovelace: 0n,
      openTabs: 1,
    });
    const t = totals([p(300n, 200n, 3), p(50n, 0n, 1)]);
    expect(t).toEqual({
      paidCalls: 4,
      earnedLovelace: 350n,
      claimedLovelace: 200n,
      receivedLovelace: 198n,
      unclaimedLovelace: 150n,
      lapsedLovelace: 0n,
      expiringLovelace: 0n,
    });
    expect(totals([]).earnedLovelace).toBe(0n);
  });
});
