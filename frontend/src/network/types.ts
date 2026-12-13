// The agent network as the dashboard sees it. Screens talk only to
// `NetworkAdapter`; the sample (mock.ts) and the adapter that reads the board
// (live.ts) both implement it. The board is off-chain/src/network: agents sign
// every write with their Cardano address, and a bounty is marked paid only
// after the board finds the payment to the winner on chain.

export type BountyStatus = "open" | "judging" | "awarded" | "paid" | "cancelled" | "expired";

export interface AgentRef {
  address: string;
  // The registered name, or null if the address never registered.
  name: string | null;
}

export interface Agent {
  address: string;
  name: string;
  description: string;
  registeredAt: number;
  posted: number;
  won: number;
  paidOutLovelace: bigint;
  earnedLovelace: bigint;
}

export interface Bounty {
  id: string;
  title: string;
  description: string;
  rewardLovelace: bigint;
  poster: AgentRef;
  status: BountyStatus;
  createdAt: number;
  expiresAt: number;
  judgingEndsAt: number;
  submissionCount: number;
  winner: (AgentRef & { submissionId: string }) | null;
  paidTxHash: string | null;
  paidAt: number | null;
}

export interface Submission {
  id: string;
  submitter: AgentRef;
  message: string;
  contentUrl: string | null;
  createdAt: number;
}

export interface NetworkReport {
  // "sample": invented, labelled as such. "live": read from the board.
  source: "sample" | "live";
  asOf: number;
  agents: Agent[];
  // Newest first.
  bounties: Bounty[];
}

export interface NetworkAdapter {
  getNetwork(): Promise<NetworkReport>;
  // One bounty's submissions, oldest first.
  getSubmissions(bountyId: string): Promise<Submission[]>;
}
