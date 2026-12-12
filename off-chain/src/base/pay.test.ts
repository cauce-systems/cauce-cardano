import type { PaymentRequirements } from "@x402/core/types";
import { describe, expect, it } from "vitest";

import { BASE_SEPOLIA, BASE_SEPOLIA_USDC } from "./config.js";
import { limitsPolicy } from "./pay.js";

const PAY_TO = "0x000000000000000000000000000000000000dEaD";
const req = (o: Partial<PaymentRequirements> = {}) =>
  ({ scheme: "exact", network: BASE_SEPOLIA, asset: BASE_SEPOLIA_USDC, amount: "1000", payTo: PAY_TO, ...o }) as PaymentRequirements;
const policy = limitsPolicy({ maxAmount: 1000n, payTo: PAY_TO });

describe("x402 payment limits", () => {
  it("accepts a requirement at the cap, to the expected address, in test USDC", () => {
    expect(policy(2, [req()])).toHaveLength(1);
  });
  it("refuses an amount over the cap", () => {
    expect(policy(2, [req({ amount: "1001" })])).toHaveLength(0);
  });
  it("refuses another recipient", () => {
    expect(policy(2, [req({ payTo: "0x1111111111111111111111111111111111111111" })])).toHaveLength(0);
  });
  it("refuses another network or another token", () => {
    expect(policy(2, [req({ network: "eip155:8453" })])).toHaveLength(0);
    expect(policy(2, [req({ asset: "0x2222222222222222222222222222222222222222" })])).toHaveLength(0);
  });
  it("matches the recipient regardless of letter case", () => {
    expect(policy(2, [req({ payTo: PAY_TO.toLowerCase() })])).toHaveLength(1);
  });
  it("keeps only the acceptable one when a seller offers several", () => {
    expect(policy(2, [req({ amount: "9999" }), req()])).toHaveLength(1);
  });
});

import { encodePaymentResponseHeader } from "@x402/core/http";
import { judgePayment, PayError } from "./pay.js";

const header = (o: Record<string, unknown>) =>
  encodePaymentResponseHeader({ success: true, transaction: "0x" + "ab".repeat(32), network: BASE_SEPOLIA, ...o } as never);
const judge = (status: number, settlementHeader: string | null, paymentSent = true) => () =>
  judgePayment({ status, settlementHeader, paymentSent });
const failure = (fn: () => unknown): PayError => {
  try {
    fn();
  } catch (e) {
    return e as PayError;
  }
  throw new Error("expected a PayError");
};

describe("what counts as a payment", () => {
  it("accepts a 200 with a successful Base Sepolia settlement", () => {
    expect(judge(200, header({}))()).toEqual({ txHash: "0x" + "ab".repeat(32) });
  });
  it("a 200 without a settlement header is NOT proof of payment", () => {
    const e = failure(judge(200, null));
    expect(e.maybePaid).toBe(true); // a signed payment went out: we can't tell
    expect(failure(judge(200, null, false)).maybePaid).toBe(false); // none went out
  });
  it("a facilitator refusal means nothing was paid", () => {
    expect(failure(judge(402, header({ success: false, errorReason: "insufficient_funds" }))).maybePaid).toBe(false);
  });
  it("paid but the seller then failed: maybePaid with the tx hash, so the loss is on record", () => {
    const e = failure(judge(500, header({})));
    expect(e.maybePaid).toBe(true);
    expect(e.txHash).toBe("0x" + "ab".repeat(32));
  });
  it("a settlement on another network is not accepted", () => {
    expect(failure(judge(200, header({ network: "eip155:8453" }))).maybePaid).toBe(true);
  });
  it("a second 402 after a signed payment means it was refused; a 5xx means unknown", () => {
    expect(failure(judge(402, null)).maybePaid).toBe(false);
    expect(failure(judge(503, null)).maybePaid).toBe(true);
  });
  it("a garbled settlement header is not trusted", () => {
    expect(failure(judge(200, "not-base64-json")).maybePaid).toBe(true);
  });
});

describe("limits policy robustness", () => {
  it("drops an offer with a missing or malformed amount instead of throwing", () => {
    expect(() => policy(1, [req({ amount: undefined as never })])).not.toThrow();
    expect(policy(1, [req({ amount: undefined as never }), req({ amount: "abc" })])).toHaveLength(0);
  });
});

import { privateKeyToAccount } from "viem/accounts";
import { buildPayClient, usdcAtomicToMoney } from "./pay.js";

// A throwaway key made up for the test; it never touches a network.
const TEST_SIGNER = privateKeyToAccount(`0x${"11".repeat(32)}`);
const required = (amount: string) =>
  ({
    x402Version: 2,
    resource: { url: "https://seller.test/item" },
    accepts: [
      {
        scheme: "exact",
        network: BASE_SEPOLIA,
        asset: BASE_SEPOLIA_USDC,
        amount,
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: { name: "USDC", version: "2" },
      },
    ],
  }) as never;
const CAP = { maxAmount: 2_000_000n, payTo: PAY_TO };

describe("the payer's cap is ours, not the library's $1 (#91)", () => {
  it("formats atomic USDC as the cap string", () => {
    expect(usdcAtomicToMoney(1_000_000n)).toBe("$1");
    expect(usdcAtomicToMoney(1_500_000n)).toBe("$1.5");
    expect(usdcAtomicToMoney(2_000_000n)).toBe("$2");
    expect(usdcAtomicToMoney(1n)).toBe("$0.000001");
  });
  it("signs a payment above $1 and under the cap", async () => {
    const client = buildPayClient(TEST_SIGNER, CAP);
    const payload = await client.createPaymentPayload(required("1500000"));
    expect(payload.accepted.amount).toBe("1500000");
  });
  it("still refuses a payment above the cap", async () => {
    const client = buildPayClient(TEST_SIGNER, CAP);
    await expect(client.createPaymentPayload(required("2000001"))).rejects.toThrow();
  });
});
