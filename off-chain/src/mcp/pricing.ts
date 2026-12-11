// What a purchase costs, computed by the server. The agent never sends a
// price: it names an API and gets this back.
//
// Price source: ONE fixed rate, set by the operator at startup
// (`LOVELACE_PER_USD`, lovelace per US dollar). There is no live feed in the
// MVP, so the operator sets it a little on the safe side of the market and
// restarts to change it. Every quote states the rate it used.
//
// The 2% is the settlement fees from the Settings instance, 1% to the pool and
// 1% to Cauce at launch, charged on top of the price (spec/settlement.md).

import { feeOf, orderLockLovelace } from "../mandate-wallet.js";

export type PriceQuote = {
  /** What the relayer pays on Base, in lovelace at our rate. This is the order's `price`. */
  priceLovelace: bigint;
  poolFeeLovelace: bigint;
  cauceFeeLovelace: bigint;
  /** What the buyer locks: price plus both fees. */
  totalLovelace: bigint;
};

export class PriceError extends Error {}

export function priceOf(p: {
  /** USDC atomic units (6 decimals) the API asks for. */
  amountAtomic: bigint;
  lovelacePerUsd: bigint;
  poolFeeBps: bigint;
  cauceFeeBps: bigint;
  /** Orders cheaper than this are refused: below it the lock can't hold its fees (see below). */
  minPriceLovelace: bigint;
  /** The Settings cap on an order's price. */
  maxPriceLovelace: bigint;
}): PriceQuote {
  if (p.amountAtomic <= 0n) throw new PriceError("The API asks for nothing: there is nothing to buy");
  // ceil(amount * rate / 1e6): the same rounding the relayer uses to check the lock.
  const priceLovelace = (p.amountAtomic * p.lovelacePerUsd + 999_999n) / 1_000_000n;
  if (priceLovelace < p.minPriceLovelace) {
    throw new PriceError(
      `This call costs ${priceLovelace} lovelace, under the ${p.minPriceLovelace} lovelace minimum for a single purchase ` +
        "(the lock must hold the price plus the fees above the ledger's minimum). Cheap calls belong on a prepaid tab.",
    );
  }
  if (priceLovelace > p.maxPriceLovelace) {
    throw new PriceError(`This call costs ${priceLovelace} lovelace, over the ${p.maxPriceLovelace} lovelace cap on one order`);
  }
  return {
    priceLovelace,
    poolFeeLovelace: feeOf(priceLovelace, p.poolFeeBps),
    cauceFeeLovelace: feeOf(priceLovelace, p.cauceFeeBps),
    totalLovelace: orderLockLovelace(priceLovelace, p.poolFeeBps, p.cauceFeeBps),
  };
}

/** USDC atomic units to a decimal USD string, exactly: 1000n -> "0.001". */
export function atomicToUsd(atomic: bigint): string {
  const whole = atomic / 1_000_000n;
  const frac = (atomic % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac === "" ? whole.toString() : `${whole}.${frac}`;
}
