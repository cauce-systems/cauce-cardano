import { describe, expect, it } from "vitest";
import { formatPrice, formatUsd, isPrice, toMicro } from "./usd";

describe("dollar amounts", () => {
  it("reads a price exactly", () => {
    expect(toMicro("0.90")).toBe(900_000n);
    expect(toMicro("12.5")).toBe(12_500_000n);
    expect(toMicro("0.000001")).toBe(1n);
    expect(toMicro("3")).toBe(3_000_000n);
  });

  it("accepts only plain positive decimals with at most 6 decimals", () => {
    for (const ok of ["0.90", "1", "12.5", "0.000001"]) expect(isPrice(ok)).toBe(true);
    for (const bad of ["", "0", "0.0", "-1", "1e3", "1.1234567", " 1", "$1", "1,5", "<b>1</b>", 1, null, undefined]) expect(isPrice(bad)).toBe(false);
  });

  it("formats with two decimals, or more when the amount has them", () => {
    expect(formatUsd(0n)).toBe("$0.00");
    expect(formatUsd(900_000n)).toBe("$0.90");
    expect(formatUsd(1_000_000n)).toBe("$1.00");
    expect(formatUsd(1_000n)).toBe("$0.001");
    expect(formatUsd(1_234_560_000n)).toBe("$1,234.56");
    expect(formatPrice("12.5")).toBe("$12.50");
  });
});
