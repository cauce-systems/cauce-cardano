// The off-chain half of an order: what the relayer pays for. The lock on
// Cardano carries only its blake2b-256 hash (`order_hash`), so the relayer can
// pay exactly what the buyer agreed to and nothing else (spec/settlement.md).

import { blake2b } from "@meshsdk/core-cst";

/** x402 USDC on Base Sepolia has 6 decimals. */
export const USDC_DECIMALS = 6;

export type OffchainOrder = {
  /** The x402 resource URL the relayer pays. */
  resource: string;
  /** The Base address that receives the USDC. */
  payTo: `0x${string}`;
  /** The USD amount, as a decimal string, e.g. "0.001". */
  amountUsd: string;
  /** The id of the quote the buyer accepted. */
  quoteId: string;
};

/** USD decimal string to USDC atomic units, exactly (no floats). */
export function usdToAtomic(usd: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(usd);
  if (!m) throw new Error(`Not a USD amount with at most ${USDC_DECIMALS} decimals: ${usd}`);
  return BigInt(m[1]!) * 10n ** BigInt(USDC_DECIMALS) + BigInt((m[2] ?? "").padEnd(USDC_DECIMALS, "0"));
}

/**
 * Canonical JSON: the four fields, keys in alphabetical order, no spaces. The
 * lock builder (#19) and the relayer must produce the same bytes, so both call
 * this.
 */
export function canonicalOrderJson(order: OffchainOrder): string {
  return JSON.stringify({
    amountUsd: order.amountUsd,
    payTo: order.payTo,
    quoteId: order.quoteId,
    resource: order.resource,
  });
}

/** `order_hash`: blake2b-256 of the canonical JSON, 32 bytes as hex. */
export function orderHash(order: OffchainOrder): string {
  return blake2b.hash(Buffer.from(canonicalOrderJson(order), "utf8").toString("hex"), 32);
}

/** Check a value that arrived over HTTP before it is trusted as an order. */
export function parseOffchainOrder(value: unknown): OffchainOrder {
  const v = value as Record<string, unknown> | null;
  if (typeof v !== "object" || v === null) throw new Error("The order must be a JSON object");
  const { resource, payTo, amountUsd, quoteId } = v;
  if (typeof resource !== "string" || !/^https?:\/\//.test(resource)) throw new Error("resource must be an http(s) URL");
  if (typeof payTo !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error("payTo must be a 0x EVM address");
  if (typeof amountUsd !== "string") throw new Error("amountUsd must be a decimal string");
  usdToAtomic(amountUsd);
  if (typeof quoteId !== "string" || quoteId === "") throw new Error("quoteId must be a non-empty string");
  return { resource, payTo: payTo as `0x${string}`, amountUsd, quoteId };
}
