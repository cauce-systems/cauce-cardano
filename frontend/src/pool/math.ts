// The share math of spec/pool.md, rounded exactly as the validator rounds
// (down, in the pool's favour). The dashboard uses it for estimates; the
// validator is what enforces it.
import type { PoolState, Position } from "./types";

// V = B + O
export function poolValue(pool: PoolState): bigint {
  return pool.cardanoLovelace + pool.outsideLovelace;
}

// m = floor(d * S / V). 0 when V == 0: the pool takes no deposits then.
export function sharesForDeposit(pool: PoolState, lovelace: bigint): bigint {
  const v = poolValue(pool);
  if (v <= 0n || lovelace <= 0n) return 0n;
  return (lovelace * pool.shares) / v;
}

// p = floor(m * V / S)
export function payoutForRedeem(pool: PoolState, shares: bigint): bigint {
  if (pool.shares <= 0n || shares <= 0n) return 0n;
  return (shares * poolValue(pool)) / pool.shares;
}

// The value of one displayed share (10^6 base units), in lovelace.
export function shareValueLovelace(pool: PoolState): bigint {
  return payoutForRedeem(pool, 1_000_000n);
}

export function positionOf(pool: PoolState, shares: bigint): Position {
  const valueLovelace = payoutForRedeem(pool, shares);
  const redeemableNowLovelace = valueLovelace < pool.cardanoLovelace ? valueLovelace : pool.cardanoLovelace;
  return { shares, valueLovelace, redeemableNowLovelace };
}

// The most shares this wallet can redeem right now: what it holds, never the
// last share in circulation, and no more than the Cardano balance B can pay:
// the largest m with floor(m * V / S) <= B, i.e. m * V < (B + 1) * S.
export function maxRedeemable(pool: PoolState, held: bigint): bigint {
  let cap = held < pool.shares ? held : pool.shares - 1n;
  const v = poolValue(pool);
  if (v > 0n) {
    const byBalance = ((pool.cardanoLovelace + 1n) * pool.shares - 1n) / v;
    if (byBalance < cap) cap = byBalance;
  }
  return cap > 0n ? cap : 0n;
}
