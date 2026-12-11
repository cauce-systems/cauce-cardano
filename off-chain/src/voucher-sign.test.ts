import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { agentVkeyOf, signVoucher, verifyVoucher } from "./voucher-sign.js";

// The shared test vector of voucher.test.ts and on-chain tab_test.ak (INV-13).
describe("signVoucher", () => {
  const seed = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
  const voucher = {
    scriptHash: "5e771e00000000000000000000000000000000000000000000000000",
    payee: serializeAddressObj(pubKeyAddress("aa".repeat(28), "bb".repeat(28)), 0),
    tabId: { txHash: "7a".repeat(32), outputIndex: 1 },
    amount: 5_000_000n,
  };

  it("gives the vector's agent_vkey and signature", () => {
    expect(agentVkeyOf(seed)).toBe("03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8");
    expect(signVoucher(voucher, seed)).toBe(
      "d5d722a226ccf2e1532b53dfab52d269b2d2239660640fa01955f6a145bc0c6d" +
        "7e41ebafab7ad5c6f7f089102399120ea9235fcf5e1bb0e9f4e33cad86ca7506",
    );
  });

  it("verifies only the agent's signature over this exact voucher", () => {
    const vkey = agentVkeyOf(seed);
    const signature = signVoucher(voucher, seed);
    expect(verifyVoucher(voucher, vkey, signature)).toBe(true);
    expect(verifyVoucher({ ...voucher, amount: 5_000_001n }, vkey, signature)).toBe(false);
    expect(verifyVoucher(voucher, agentVkeyOf("ff".repeat(32)), signature)).toBe(false);
  });

  it("refuses a key that isn't a 32-byte seed", () => {
    expect(() => signVoucher(voucher, "00")).toThrow(/32-byte/);
  });
});
