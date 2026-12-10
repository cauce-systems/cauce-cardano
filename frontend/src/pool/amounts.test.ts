import { describe, expect, it } from "vitest";
import { formatAda, formatShares, parseAda, parseShares } from "./amounts";

describe("parseAda: ADA typed by a person → lovelace", () => {
  it.each([
    ["250", 250_000_000n],
    ["0.5", 500_000n],
    ["12.345678", 12_345_678n],
    [" 1,000.25 ", 1_000_250_000n],
    ["1000.", 1_000_000_000n],
    [".5", 500_000n],
    ["0.000001", 1n],
  ])("%s ADA is %s lovelace", (text, lovelace) => {
    expect(parseAda(text)).toEqual({ ok: true, value: lovelace });
  });

  it.each(["2,5", "1,00", "12,3456", ",5"])("refuses %j: a decimal comma would read 10x too large", (text) => {
    expect(parseAda(text)).toEqual({ ok: false, error: "Use a dot for decimals, like 2.5" });
  });

  it("keeps precision past Number.MAX_SAFE_INTEGER", () => {
    expect(parseAda("45000000000.000001")).toEqual({ ok: true, value: 45_000_000_000_000_001n });
  });

  it.each([
    ["", "Enter an amount in ADA, like 250"],
    ["abc", "Enter an amount in ADA, like 250"],
    ["1e6", "Enter an amount in ADA, like 250"],
    ["-5", "Enter an amount in ADA, like 250"],
    ["1.2.3", "Enter an amount in ADA, like 250"],
    ["0", "Enter more than 0 ADA"],
    ["0.0000001", "Use at most 6 decimals"],
  ])("rejects %j with a message that says how to fix it", (text, error) => {
    expect(parseAda(text)).toEqual({ ok: false, error });
  });
});

describe("parseShares: shares are shown with 6 decimals, like ADA", () => {
  it("converts to base units", () => {
    expect(parseShares("120")).toEqual({ ok: true, value: 120_000_000n });
    expect(parseShares("0.5")).toEqual({ ok: true, value: 500_000n });
  });
  it("names shares in its errors", () => {
    expect(parseShares("x")).toEqual({ ok: false, error: "Enter a number of shares, like 120" });
    expect(parseShares("0")).toEqual({ ok: false, error: "Enter more than 0 shares" });
  });
});

describe("formatAda", () => {
  it.each([
    [48_210_000_000n, undefined, "48,210 ADA"],
    [12_500_000n, undefined, "12.5 ADA"],
    [1_234_567n, undefined, "1.23 ADA"],
    [1_234_567n, 6, "1.234567 ADA"],
    [0n, undefined, "0 ADA"],
    [999n, undefined, "0 ADA"],
  ])("%s lovelace (max %s decimals) is %s", (lovelace, decimals, text) => {
    expect(formatAda(lovelace, decimals)).toBe(text);
  });

  it("rounds down, never showing more than there is", () => {
    expect(formatAda(1_999_999n)).toBe("1.99 ADA");
  });

  it("formats a negative change", () => {
    expect(formatAda(-2_500_000n)).toBe("-2.5 ADA");
  });

  it("round-trips with parseAda", () => {
    expect(parseAda(formatAda(12_345_678n, 6).replace(" ADA", ""))).toEqual({ ok: true, value: 12_345_678n });
  });
});

describe("formatShares", () => {
  it("shows base units as shares with grouping", () => {
    expect(formatShares(1_250_500_000n)).toBe("1,250.5 shares");
    expect(formatShares(1_000_000n)).toBe("1 share");
  });
});
