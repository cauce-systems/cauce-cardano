import { describe, expect, it } from "vitest";

import type { MandateWallet } from "../mandate-wallet-deploy.js";
import { allowsSettlement, reviveMandate, serializeMandate } from "./preprod.js";

describe("remembering the agent's wallet between runs", () => {
  const wallet = {
    networkId: 0,
    caps: { perPurchaseMax: 51_000_000n, periodMax: 250_000_000n, periodMs: 2_592_000_000 },
    ownerKeyHash: "aa".repeat(28),
    walletScript: { code: "4e4d01000033", version: "V3" },
    scripts: { perPurchase: { code: "01", version: "V3" }, period: { code: "02", version: "V3" }, allowList: { code: "03", version: "V3" } },
    allowed: [{ kind: "script", hash: "bb".repeat(28) }, { kind: "key", hash: "cc".repeat(28) }],
  } as unknown as MandateWallet;

  it("round-trips the caps as exact bigints and everything else unchanged", () => {
    const back = reviveMandate(serializeMandate(wallet));
    expect(back).toEqual(wallet);
    expect(typeof back.caps.perPurchaseMax).toBe("bigint");
    expect(back.caps.periodMs).toBe(2_592_000_000); // a plain number stays a number
  });

  it("keeps lovelace beyond 2^53 exactly", () => {
    const big = { ...wallet, caps: { ...wallet.caps, periodMax: 9_007_199_254_740_993n } } as MandateWallet;
    expect(reviveMandate(serializeMandate(big)).caps.periodMax).toBe(9_007_199_254_740_993n);
  });

  it("doesn't turn a hash that happens to be all digits into a number", () => {
    const digits = { ...wallet, ownerKeyHash: "1234567890123456789012345678" } as MandateWallet;
    expect(reviveMandate(serializeMandate(digits)).ownerKeyHash).toBe("1234567890123456789012345678");
  });

  it("is reused only when it pays the settlement script that is deployed now", () => {
    expect(allowsSettlement(wallet, "bb".repeat(28))).toBe(true);
    expect(allowsSettlement(wallet, "dd".repeat(28))).toBe(false); // Cauce was deployed again since
    expect(allowsSettlement(wallet, "cc".repeat(28))).toBe(false); // a key is not a script
  });
});
