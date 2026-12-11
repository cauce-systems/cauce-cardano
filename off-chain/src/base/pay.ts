// Pay an x402 endpoint on Base Sepolia from a script (#5).
// `payX402` is the function the relayer (#17) calls to settle an order.

import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { BASE_SEPOLIA } from "./config.js";

export interface PayResult {
  status: number;
  body: unknown;
  /** Base Sepolia transaction hash of the settlement, when the server reports one. */
  txHash?: string;
  /** Address that paid. */
  payer: string;
}

export async function payX402(url: string, privateKey: `0x${string}`): Promise<PayResult> {
  const signer = privateKeyToAccount(privateKey);
  const client = registerExactEvmScheme(new x402Client(), {
    signer,
    networks: [BASE_SEPOLIA],
  });
  const res = await wrapFetchWithPayment(fetch, client)(url);

  const header = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
  const settled = header ? decodePaymentResponseHeader(header) : undefined;
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  return { status: res.status, body, txHash: settled?.transaction, payer: signer.address };
}
