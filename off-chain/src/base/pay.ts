// Pay an x402 endpoint on Base Sepolia from a script (#5).
// `payX402` is the function the relayer (#17) calls to settle an order.

import { type PaymentPolicy, x402Client } from "@x402/core/client";
import { wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { BASE_SEPOLIA, BASE_SEPOLIA_USDC } from "./config.js";

/**
 * A payment that did not complete. `maybePaid` is the part the relayer needs:
 * `false` means nothing was signed or the facilitator refused, so the order can
 * be cancelled safely; `true` means money may have left, so cancelling or
 * paying again could be wrong and a human has to look. `txHash` is set when a
 * settlement is known.
 */
export class PayError extends Error {
  constructor(
    message: string,
    readonly maybePaid: boolean,
    readonly txHash?: string,
  ) {
    super(message);
  }
}

export interface PayResult {
  status: number;
  body: unknown;
  /** Base Sepolia transaction hash of the settlement. */
  txHash: string;
  /** Address that paid. */
  payer: string;
}

/** What the payer is willing to sign. Anything outside it is refused before any signature exists. */
export type PayLimits = {
  /** Largest amount in USDC atomic units (6 decimals). */
  maxAmount: bigint;
  /** The only address that may receive it. */
  payTo: string;
};

/**
 * A payment policy for the x402 client: keep only requirements that pay the
 * expected address, in Base Sepolia test USDC, for no more than the cap. If
 * none is left the client throws and nothing is signed, so a seller can't
 * charge more or redirect the money by changing its 402 response.
 */
export function limitsPolicy(limits: PayLimits): PaymentPolicy {
  return (_version, requirements) =>
    requirements.filter((r) => {
      try {
        return (
          r.network === BASE_SEPOLIA &&
          r.asset.toLowerCase() === BASE_SEPOLIA_USDC.toLowerCase() &&
          r.payTo.toLowerCase() === limits.payTo.toLowerCase() &&
          BigInt(r.amount) <= limits.maxAmount
        );
      } catch {
        return false; // a missing or malformed amount is never acceptable
      }
    });
}

/** How long the whole exchange (402, sign, retry, settle) may take before we give up. */
export const PAY_TIMEOUT_MS = 30_000;

/**
 * Decide what an exchange amounted to. A 200 alone proves nothing: only a
 * settlement header with `success: true` is proof that a payment cleared.
 */
export function judgePayment(p: {
  status: number;
  settlementHeader: string | null;
  paymentSent: boolean;
}): { txHash: string } {
  let settled: { success: boolean; transaction?: string; network?: string; errorReason?: string } | undefined;
  if (p.settlementHeader) {
    try {
      settled = decodePaymentResponseHeader(p.settlementHeader);
    } catch {
      throw new PayError("The settlement header could not be decoded", p.paymentSent);
    }
  }
  if (settled) {
    if (!settled.success) {
      throw new PayError(`The facilitator refused the payment: ${settled.errorReason ?? "no reason given"}`, false);
    }
    if (settled.network !== BASE_SEPOLIA || !settled.transaction) {
      throw new PayError("The settlement is not a Base Sepolia transaction", true, settled.transaction);
    }
    if (p.status !== 200) {
      throw new PayError(`Paid, but the seller answered HTTP ${p.status}`, true, settled.transaction);
    }
    return { txHash: settled.transaction };
  }
  if (!p.paymentSent) throw new PayError(`No payment was made (HTTP ${p.status})`, false);
  // A signed payment went out and no settlement came back. A 4xx (a second 402) means it was
  // refused; a 200 or a 5xx means we can't tell.
  const refused = p.status >= 400 && p.status < 500;
  throw new PayError(`No settlement proof (HTTP ${p.status})`, !refused);
}

/** USDC atomic units (6 decimals) as the "$1.5" string the x402 client takes for its cap. */
export function usdcAtomicToMoney(atomic: bigint): `$${string}` {
  const whole = atomic / 1_000_000n;
  const frac = (atomic % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `$${whole}${frac ? `.${frac}` : ""}`;
}

/**
 * The x402 client for one payment. The library caps every payment at $1 unless told
 * otherwise (#91), which silently sat under our own cap. With limits, its cap is
 * the same one `limitsPolicy` enforces, so there is one number and it is ours.
 * Without limits (the `cli.ts pay` script) the library's $1 default stays.
 */
export function buildPayClient(signer: ReturnType<typeof privateKeyToAccount>, limits?: PayLimits): x402Client {
  const client = registerExactEvmScheme(new x402Client(), {
    signer,
    networks: [BASE_SEPOLIA],
    ...(limits ? { policies: [limitsPolicy(limits)] } : {}),
  });
  if (limits) client.setSpendControls({ maxAmountPerPayment: usdcAtomicToMoney(limits.maxAmount) });
  return client;
}

export async function payX402(url: string, privateKey: `0x${string}`, limits?: PayLimits): Promise<PayResult> {
  const signer = privateKeyToAccount(privateKey);
  const client = buildPayClient(signer, limits);

  // Note whether a request carrying a payment ever left, to tell "never paid" from "can't tell".
  let paymentSent = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAY_TIMEOUT_MS);
  const watched: typeof fetch = async (input, init) => {
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
    if (headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT")) paymentSent = true;
    return fetch(input, { ...init, signal: controller.signal });
  };

  try {
    const res = await wrapFetchWithPayment(watched, client)(url);
    const text = await res.text();
    const { txHash } = judgePayment({
      status: res.status,
      settlementHeader: res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE"),
      paymentSent,
    });
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* keep raw text */
    }
    return { status: res.status, body, txHash, payer: signer.address };
  } catch (error) {
    if (error instanceof PayError) throw error;
    // Thrown before a payment went out (policy refused, connection refused): safe. After: unknown.
    throw new PayError(error instanceof Error ? error.message : String(error), paymentSent);
  } finally {
    clearTimeout(timer);
  }
}
