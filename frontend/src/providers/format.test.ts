import { describe, expect, it } from "vitest";
import { formatAgo, formatExpiry, shortTab } from "./format";

const NOW = Date.UTC(2026, 11, 10, 15, 0);
const MIN = 60_000;

describe("provider screen formatting", () => {
  it("says how long ago, then the date", () => {
    expect(formatAgo(NOW - 10_000, NOW)).toBe("just now");
    expect(formatAgo(NOW - 12 * MIN, NOW)).toBe("12 min ago");
    expect(formatAgo(NOW - 3 * 60 * MIN, NOW)).toBe("3 h ago");
    expect(formatAgo(NOW - 3 * 24 * 60 * MIN, NOW)).toMatch(/^Dec [6-8], \d\d:\d\d$/);
  });

  it("says when a tab expires", () => {
    expect(formatExpiry(NOW - 1, NOW)).toBe("expired");
    expect(formatExpiry(NOW + 20 * MIN, NOW)).toBe("in 20 min");
    expect(formatExpiry(NOW + 10 * 60 * MIN, NOW)).toBe("in 10 h");
    expect(formatExpiry(NOW + 24 * 60 * MIN, NOW)).toBe("in 1 day");
    expect(formatExpiry(NOW + 5 * 24 * 60 * MIN, NOW)).toBe("in 5 days");
  });

  it("shortens a tab id", () => {
    expect(shortTab({ txHash: "ab".repeat(32), index: 2 })).toBe("ababab…abab#2");
  });
});
