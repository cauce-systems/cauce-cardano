import { describe, expect, it } from "vitest";

import { canonicalOrderJson, orderHash, parseOffchainOrder, usdToAtomic } from "./order.js";

const order = {
  resource: "http://127.0.0.1:4021/quote?item=coffee",
  payTo: "0x000000000000000000000000000000000000dEaD" as const,
  amountUsd: "0.001",
  quoteId: "q-1",
};

describe("off-chain order", () => {
  it("has one canonical JSON: alphabetical keys, no spaces, whatever the input order", () => {
    const shuffled = { quoteId: "q-1", amountUsd: "0.001", resource: order.resource, payTo: order.payTo };
    expect(canonicalOrderJson(shuffled)).toBe(canonicalOrderJson(order));
    expect(canonicalOrderJson(order)).toBe(
      '{"amountUsd":"0.001","payTo":"0x000000000000000000000000000000000000dEaD","quoteId":"q-1","resource":"http://127.0.0.1:4021/quote?item=coffee"}',
    );
  });

  it("hashes to 32 bytes, and any changed field changes the hash", () => {
    const h = orderHash(order);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    for (const change of [{ amountUsd: "0.002" }, { quoteId: "q-2" }, { payTo: "0x1111111111111111111111111111111111111111" as const }, { resource: "http://evil/quote" }]) {
      expect(orderHash({ ...order, ...change })).not.toBe(h);
    }
  });

  it("converts USD to USDC atomic units exactly", () => {
    expect(usdToAtomic("0.001")).toBe(1000n);
    expect(usdToAtomic("1")).toBe(1_000_000n);
    expect(usdToAtomic("12.345678")).toBe(12_345_678n);
    expect(() => usdToAtomic("0.0000001")).toThrow();
    expect(() => usdToAtomic("-1")).toThrow();
    expect(() => usdToAtomic("1e3")).toThrow();
  });

  it("rejects a malformed order from the wire", () => {
    expect(parseOffchainOrder(order)).toEqual(order);
    expect(() => parseOffchainOrder({ ...order, payTo: "0x12" })).toThrow();
    expect(() => parseOffchainOrder({ ...order, resource: "ftp://x" })).toThrow();
    expect(() => parseOffchainOrder({ ...order, quoteId: "" })).toThrow();
    expect(() => parseOffchainOrder(null)).toThrow();
  });
});
