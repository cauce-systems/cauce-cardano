// The tab arithmetic of spec/settlement.md, for the mock and for checks.
import type { ProviderSummary, TabRef } from "./types";

// fee(x, bps) = ceil(x * bps / 10_000): fees round up, in favor of Cauce.
export function fee(amount: bigint, bps: number): bigint {
  if (amount <= 0n) return 0n;
  return (amount * BigInt(bps) + 9_999n) / 10_000n;
}

// How a claim of `delta` splits: Cauce's fee and the rest to the payee. Exact.
export function claimSplit(delta: bigint, cauceFeeBps: number): { cauceFee: bigint; payee: bigint } {
  const cauceFee = fee(delta, cauceFeeBps);
  return { cauceFee, payee: delta - cauceFee };
}

export function tabKey(ref: TabRef): string {
  return `${ref.txHash}#${ref.index}`;
}

export interface Totals {
  paidCalls: number;
  earnedLovelace: bigint;
  claimedLovelace: bigint;
  receivedLovelace: bigint;
  unclaimedLovelace: bigint;
  lapsedLovelace: bigint;
  expiringLovelace: bigint;
}

// Totals across providers, for the headline metrics.
export function totals(providers: readonly ProviderSummary[]): Totals {
  return providers.reduce<Totals>(
    (t, p) => ({
      paidCalls: t.paidCalls + p.paidCalls,
      earnedLovelace: t.earnedLovelace + p.earnedLovelace,
      claimedLovelace: t.claimedLovelace + p.claimedLovelace,
      receivedLovelace: t.receivedLovelace + p.receivedLovelace,
      unclaimedLovelace: t.unclaimedLovelace + p.unclaimedLovelace,
      lapsedLovelace: t.lapsedLovelace + p.lapsedLovelace,
      expiringLovelace: t.expiringLovelace + p.expiringLovelace,
    }),
    {
      paidCalls: 0,
      earnedLovelace: 0n,
      claimedLovelace: 0n,
      receivedLovelace: 0n,
      unclaimedLovelace: 0n,
      lapsedLovelace: 0n,
      expiringLovelace: 0n,
    },
  );
}
