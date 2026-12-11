// Loyalty points as the dashboard sees them (#30, spec/settlement.md › Points).
// Screens talk only to `PointsAdapter`; the chain adapter (chain.ts) reads the
// token's holders, the mock (mock.ts) is the fallback when we don't know the
// points policy for this network.
//
//   - A buyer earns 1 point per whole ADA of every order the relayer settles
//     (orders of at least 10 ADA: below that the relayer skips them, since it
//     pays the points' minimum ADA).
//   - Points put in a later order take 0.005 ADA each off Cauce's 1% fee.
//
// The policy id is the settlement script hash: the same script mints them.

export interface LeaderboardEntry {
  rank: number;
  // The holder's bech32 address: the buyer named in the orders it settled.
  address: string;
  points: bigint;
}

export interface PointsReport {
  source: "chain" | "sample";
  // The points policy (settlement script hash), when known.
  policyId?: string;
  entries: LeaderboardEntry[];
  totalPoints: bigint;
  // Lovelace one point takes off Cauce's fee.
  pointDiscountLovelace: bigint;
}

export interface PointsAdapter {
  getLeaderboard(): Promise<PointsReport>;
}

export const POINTS_TOKEN_NAME_HEX = "706f696e7473";
export const POINT_DISCOUNT_LOVELACE = 5_000n;
export const LOVELACE_PER_POINT = 1_000_000n;
