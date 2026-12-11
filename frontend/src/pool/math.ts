// The share math of spec/pool.md, rounded exactly as the validator rounds
// (down, in the pool's favour). The dashboard uses it for estimates; the
// validator is what enforces it.
import { POOL_MIN_ADA } from "cauce-cardano-off-chain";
import type { PoolState, Position } from "./types";

// `pool_min_ada`: the pool UTxO's own minimum, which no redemption may take
// (spec/pool.md, INV-P12). From the off-chain library, which mirrors the
// validator's constant.
export const POOL_MIN_LOVELACE: bigint = POOL_MIN_ADA;

// V = B + O - F. F is Cauce's fees held in the pool UTxO (`cauce_owed`): they
// sit in B but belong to Cauce's treasury, not the shareholders (INV-P11).
export function poolValue(pool: PoolState): bigint {
  return pool.cardanoLovelace + pool.outsideLovelace - pool.cauceOwedLovelace;
}

// What redemptions can pay on Cardano right now: B less Cauce's fees and the
// pool UTxO's own minimum (B_out >= cauce_owed + pool_min_ada, INV-P12).
export function payableLovelace(pool: PoolState): bigint {
  const room = pool.cardanoLovelace - pool.cauceOwedLovelace - POOL_MIN_LOVELACE;
  return room > 0n ? room : 0n;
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
  const v = poolValue(pool);
  return v > 0n ? (shares * v) / pool.shares : 0n;
}

// The value of one displayed share (10^6 base units), in lovelace.
export function shareValueLovelace(pool: PoolState): bigint {
  return payoutForRedeem(pool, 1_000_000n);
}

export function positionOf(pool: PoolState, shares: bigint): Position {
  const valueLovelace = payoutForRedeem(pool, shares);
  const payable = payableLovelace(pool);
  const redeemableNowLovelace = valueLovelace < payable ? valueLovelace : payable;
  return { shares, valueLovelace, redeemableNowLovelace };
}

// The most shares this wallet can redeem right now: what it holds, never the
// last share in circulation, and no more than the pool can pay on Cardano
// (P = payableLovelace): the largest m with floor(m * V / S) <= P, i.e.
// m * V < (P + 1) * S.
export function maxRedeemable(pool: PoolState, held: bigint): bigint {
  let cap = held < pool.shares ? held : pool.shares - 1n;
  const v = poolValue(pool);
  if (v > 0n) {
    const byBalance = ((payableLovelace(pool) + 1n) * pool.shares - 1n) / v;
    if (byBalance < cap) cap = byBalance;
  }
  return cap > 0n ? cap : 0n;
}
