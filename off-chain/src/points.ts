// Cauce's loyalty points (#30), off-chain: the same numbers the settlement
// script's `mint` handler and `Release` enforce (spec/settlement.md › Points).
// Pure: no chain access, so the browser bundle can use it.

import type { UTxO } from "@meshsdk/core";

/** Asset name of the points token, "points" in hex. The policy id is the settlement script hash. */
export const POINTS_TOKEN_NAME_HEX = "706f696e7473";

/** A release earns `price / LOVELACE_PER_POINT` points: 1 per whole ADA. */
export const LOVELACE_PER_POINT = 1_000_000n;

/** Each point in an order takes this much lovelace off Cauce's fee. */
export const POINT_DISCOUNT = 5_000n;

/**
 * The relayer grants points only on orders at least this big: the points need
 * their own output to the buyer, whose minimum ADA the relayer pays.
 * Off-chain only; the script doesn't know it.
 */
export const POINTS_MIN_PRICE = 10_000_000n;

/** Lovelace on the output that carries a buyer's new points (min-UTxO with margin). */
export const POINTS_OUTPUT_LOVELACE = 1_500_000n;

/** The asset unit (policy id + name) of the points of a settlement deployment. */
export function pointsUnit(settlementHash: string): string {
  return settlementHash + POINTS_TOKEN_NAME_HEX;
}

/** Points a release of an order at `price` earns, rounded down. */
export function earnedPoints(price: bigint): bigint {
  return price / LOVELACE_PER_POINT;
}

/** What `points` take off Cauce's fee `fullFee`: never more than the fee. */
export function pointsDiscount(points: bigint, fullFee: bigint): bigint {
  const off = points * POINT_DISCOUNT;
  return off < fullFee ? off : fullFee;
}

/** The most points worth putting in an order: enough to cancel Cauce's whole fee. */
export function usefulPoints(fullFee: bigint): bigint {
  return (fullFee + POINT_DISCOUNT - 1n) / POINT_DISCOUNT;
}

/** Points held in a UTxO. */
export function pointsIn(utxo: UTxO, settlementHash: string): bigint {
  const unit = pointsUnit(settlementHash);
  return utxo.output.amount.filter((a) => a.unit === unit).reduce((s, a) => s + BigInt(a.quantity), 0n);
}

/**
 * Whether a Shelley address pays a script: the header's type (its first
 * bech32 character after "addr1" / "addr_test1") is 1, 3, 5 or 7, which
 * encode as z, x, 2 and w. Buyers are key addresses; points at a script (the
 * settlement script, inside open orders) aren't anyone's yet.
 */
export function isScriptAddress(address: string): boolean {
  const m = /^addr(?:_test)?1(.)/.exec(address);
  return m !== null && "zx2w".includes(m[1]);
}

export type LeaderboardEntry = { rank: number; address: string; points: bigint };

/**
 * The points leaderboard from the token's holders (as a Blockfrost-style
 * `assets/{unit}/addresses` answers): most points first, ties share a rank,
 * addresses in `exclude` (the settlement script, where points wait inside
 * orders) left out.
 */
export function rankHolders(holders: { address: string; quantity: string }[], exclude: string[] = []): LeaderboardEntry[] {
  const sorted = holders
    .filter((h) => !exclude.includes(h.address) && !isScriptAddress(h.address))
    .map((h) => ({ address: h.address, points: BigInt(h.quantity) }))
    .filter((h) => h.points > 0n)
    .sort((a, b) => (a.points === b.points ? a.address.localeCompare(b.address) : a.points > b.points ? -1 : 1));
  const ranked: LeaderboardEntry[] = [];
  sorted.forEach((h, i) => {
    const rank = i > 0 && sorted[i - 1].points === h.points ? ranked[i - 1].rank : i + 1;
    ranked.push({ rank, ...h });
  });
  return ranked;
}
