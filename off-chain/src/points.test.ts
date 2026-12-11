import { describe, expect, it } from "vitest";

import { earnedPoints, isScriptAddress, POINT_DISCOUNT, pointsDiscount, rankHolders, usefulPoints } from "./points.js";

describe("points math (#30, spec/settlement.md › Points)", () => {
  it("earns 1 point per whole ADA of the price, rounded down", () => {
    expect(earnedPoints(10_000_000n)).toBe(10n);
    expect(earnedPoints(10_999_999n)).toBe(10n);
    expect(earnedPoints(999_999n)).toBe(0n);
  });

  it("discounts Cauce's fee, never past it, and says how many points cancel it", () => {
    expect(pointsDiscount(0n, 100_000n)).toBe(0n);
    expect(pointsDiscount(10n, 100_000n)).toBe(10n * POINT_DISCOUNT);
    expect(pointsDiscount(1_000n, 100_000n)).toBe(100_000n);
    expect(usefulPoints(100_000n)).toBe(20n);
    expect(usefulPoints(100_001n)).toBe(21n);
  });

  it("ranks holders by points, leaving out the settlement script and empty balances", () => {
    const ranked = rankHolders(
      [
        { address: "addr_b", quantity: "5" },
        { address: "addr_script", quantity: "40" },
        { address: "addr_a", quantity: "12" },
        { address: "addr_c", quantity: "5" },
        { address: "addr_z", quantity: "0" },
        { address: "addr_test1wr8qj9nlr4x3838m882tz70u09h5x2qc05gstzyqnjw2t6q2w724u", quantity: "9" },
      ],
      ["addr_script"],
    );
    expect(isScriptAddress("addr_test1wr8qj9nlr4x3838m882tz70u09h5x2qc05gstzyqnjw2t6q2w724u")).toBe(true);
    expect(isScriptAddress("addr_test1qpemalsq5kju6np36lln4ssn7yq878z803mc5uq24dqqddq43ksvrdscvzhaka5gmy2thusadtsykgq82m5z23lcdctqxz6cte")).toBe(false);
    expect(ranked).toEqual([
      { rank: 1, address: "addr_a", points: 12n },
      { rank: 2, address: "addr_b", points: 5n },
      { rank: 2, address: "addr_c", points: 5n },
    ]);
  });
});
