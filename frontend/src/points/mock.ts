import { rankHolders } from "./rank";
import { POINT_DISCOUNT_LOVELACE, type PointsAdapter } from "./types";

// Sample holders, for a network where we don't know the points policy yet.
const SAMPLE = [
  { address: "addr_test1qz7agentweather0000000000000000000000000000000000000000q8kd2w", quantity: "184" },
  { address: "addr_test1qr2agentresearch0000000000000000000000000000000000000000x3m9pa", quantity: "131" },
  { address: "addr_test1qp9agenttravel0000000000000000000000000000000000000000t7hvc4", quantity: "96" },
  { address: "addr_test1qx4agentnews0000000000000000000000000000000000000000n2jq8e", quantity: "96" },
  { address: "addr_test1qv6agentmaps0000000000000000000000000000000000000000w5zr6l", quantity: "42" },
  { address: "addr_test1qd3agentstocks0000000000000000000000000000000000000000c9fy1u", quantity: "17" },
];

export function createMockPoints({ delayMs = 0 }: { delayMs?: number } = {}): PointsAdapter {
  return {
    async getLeaderboard() {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const entries = rankHolders(SAMPLE);
      return {
        source: "sample",
        entries,
        totalPoints: entries.reduce((s, e) => s + e.points, 0n),
        pointDiscountLovelace: POINT_DISCOUNT_LOVELACE,
      };
    },
  };
}
