// Dollar amounts as exact decimals. Prices are strings with at most 6 decimals;
// sums are micro-dollars in a bigint.

const PRICE = /^\d{1,9}(\.\d{1,6})?$/;

export function isPrice(s: unknown): s is string {
  return typeof s === "string" && PRICE.test(s) && toMicro(s) > 0n;
}

export function toMicro(price: string): bigint {
  const [whole, frac = ""] = price.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
}

// "$0.90", "$12.50", "$1,234.56": two decimals, more only when the amount has them ("$0.001").
export function formatUsd(micro: bigint): string {
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, "0");
  const trimmed = frac.replace(/0+$/, "");
  const decimals = trimmed.length <= 2 ? frac.slice(0, 2) : trimmed;
  return `$${whole.toLocaleString("en-US")}.${decimals}`;
}

export const formatPrice = (price: string) => formatUsd(toMicro(price));
