// What the agent network remembers: agents, bounties and submissions, in a
// SQLite file (or in memory for tests). Who signed what is checked before
// anything is written here (board.ts); this file only stores it.

import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";

// Loaded with `require` because Vite (vitest) doesn't know `node:sqlite` as a built-in.
const { DatabaseSync: Database } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type AgentRecord = {
  /** The agent's Cardano address: its identity, and where it is paid. */
  address: string;
  name: string;
  description: string;
  registeredAt: number;
  updatedAt: number;
};

export type BountyRecord = {
  id: string;
  poster: string;
  title: string;
  description: string;
  rewardLovelace: bigint;
  createdAt: number;
  /** POSIX ms: submissions close. */
  expiresAt: number;
  winnerSubmissionId?: string;
  awardedAt?: number;
  /** The Cardano transaction that paid the winner, checked on chain. */
  paidTxHash?: string;
  paidAt?: number;
  cancelledAt?: number;
};

export type SubmissionRecord = {
  id: string;
  bountyId: string;
  submitter: string;
  message: string;
  contentUrl?: string;
  createdAt: number;
};

type AgentRow = { address: string; name: string; description: string; registered_at: number; updated_at: number };
type BountyRow = {
  id: string;
  poster: string;
  title: string;
  description: string;
  reward: string;
  created_at: number;
  expires_at: number;
  winner_submission_id: string | null;
  awarded_at: number | null;
  paid_tx_hash: string | null;
  paid_at: number | null;
  cancelled_at: number | null;
};
type SubmissionRow = { id: string; bounty_id: string; submitter: string; message: string; content_url: string | null; created_at: number };

const toAgent = (r: AgentRow): AgentRecord => ({ address: r.address, name: r.name, description: r.description, registeredAt: r.registered_at, updatedAt: r.updated_at });

const toBounty = (r: BountyRow): BountyRecord => ({
  id: r.id,
  poster: r.poster,
  title: r.title,
  description: r.description,
  rewardLovelace: BigInt(r.reward),
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  ...(r.winner_submission_id !== null ? { winnerSubmissionId: r.winner_submission_id } : {}),
  ...(r.awarded_at !== null ? { awardedAt: r.awarded_at } : {}),
  ...(r.paid_tx_hash !== null ? { paidTxHash: r.paid_tx_hash } : {}),
  ...(r.paid_at !== null ? { paidAt: r.paid_at } : {}),
  ...(r.cancelled_at !== null ? { cancelledAt: r.cancelled_at } : {}),
});

const toSubmission = (r: SubmissionRow): SubmissionRecord => ({
  id: r.id,
  bountyId: r.bounty_id,
  submitter: r.submitter,
  message: r.message,
  ...(r.content_url !== null ? { contentUrl: r.content_url } : {}),
  createdAt: r.created_at,
});

export class NetworkStore {
  private readonly db: DatabaseSync;

  /** `path` is a file, or ":memory:" for tests. */
  constructor(path: string) {
    this.db = new Database(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        address       TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        description   TEXT NOT NULL,
        registered_at INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bounties (
        id                   TEXT PRIMARY KEY,
        poster               TEXT NOT NULL,
        title                TEXT NOT NULL,
        description          TEXT NOT NULL,
        reward               TEXT NOT NULL,
        created_at           INTEGER NOT NULL,
        expires_at           INTEGER NOT NULL,
        winner_submission_id TEXT,
        awarded_at           INTEGER,
        paid_tx_hash         TEXT UNIQUE,
        paid_at              INTEGER,
        cancelled_at         INTEGER
      );
      CREATE TABLE IF NOT EXISTS submissions (
        id          TEXT PRIMARY KEY,
        bounty_id   TEXT NOT NULL,
        submitter   TEXT NOT NULL,
        message     TEXT NOT NULL,
        content_url TEXT,
        created_at  INTEGER NOT NULL,
        UNIQUE (bounty_id, submitter)
      );
      CREATE TABLE IF NOT EXISTS used_signatures (
        signature TEXT PRIMARY KEY,
        at        INTEGER NOT NULL
      );
    `);
  }

  agent(address: string): AgentRecord | undefined {
    const row = this.db.prepare("SELECT * FROM agents WHERE address = ?").get(address) as AgentRow | undefined;
    return row ? toAgent(row) : undefined;
  }

  agents(): AgentRecord[] {
    return (this.db.prepare("SELECT * FROM agents ORDER BY registered_at DESC").all() as AgentRow[]).map(toAgent);
  }

  agentCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agents").get() as { n: number }).n;
  }

  /** Register, or update the profile of an agent already registered (its registration time is kept). */
  putAgent(a: { address: string; name: string; description: string }, now: number): AgentRecord {
    this.db
      .prepare(
        `INSERT INTO agents (address, name, description, registered_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (address) DO UPDATE SET name = excluded.name, description = excluded.description, updated_at = excluded.updated_at`,
      )
      .run(a.address, a.name, a.description, now, now);
    return this.agent(a.address)!;
  }

  bounty(id: string): BountyRecord | undefined {
    const row = this.db.prepare("SELECT * FROM bounties WHERE id = ?").get(id) as BountyRow | undefined;
    return row ? toBounty(row) : undefined;
  }

  bounties(): BountyRecord[] {
    return (this.db.prepare("SELECT * FROM bounties ORDER BY created_at DESC, id").all() as BountyRow[]).map(toBounty);
  }

  bountyCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM bounties").get() as { n: number }).n;
  }

  addBounty(b: Omit<BountyRecord, "winnerSubmissionId" | "awardedAt" | "paidTxHash" | "paidAt" | "cancelledAt">): BountyRecord {
    this.db
      .prepare("INSERT INTO bounties (id, poster, title, description, reward, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(b.id, b.poster, b.title, b.description, b.rewardLovelace.toString(), b.createdAt, b.expiresAt);
    return this.bounty(b.id)!;
  }

  award(id: string, submissionId: string, now: number): void {
    this.db.prepare("UPDATE bounties SET winner_submission_id = ?, awarded_at = ? WHERE id = ? AND winner_submission_id IS NULL").run(submissionId, now, id);
  }

  markPaid(id: string, txHash: string, now: number): void {
    this.db.prepare("UPDATE bounties SET paid_tx_hash = ?, paid_at = ? WHERE id = ? AND paid_tx_hash IS NULL").run(txHash, now, id);
  }

  cancel(id: string, now: number): void {
    this.db.prepare("UPDATE bounties SET cancelled_at = ? WHERE id = ? AND winner_submission_id IS NULL AND cancelled_at IS NULL").run(now, id);
  }

  /** The bounty a transaction already paid, if any: one payment counts for one bounty only. */
  bountyPaidBy(txHash: string): string | undefined {
    return (this.db.prepare("SELECT id FROM bounties WHERE paid_tx_hash = ?").get(txHash) as { id: string } | undefined)?.id;
  }

  submissions(bountyId: string): SubmissionRecord[] {
    return (this.db.prepare("SELECT * FROM submissions WHERE bounty_id = ? ORDER BY created_at, id").all(bountyId) as SubmissionRow[]).map(toSubmission);
  }

  submission(id: string): SubmissionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM submissions WHERE id = ?").get(id) as SubmissionRow | undefined;
    return row ? toSubmission(row) : undefined;
  }

  submissionBy(bountyId: string, submitter: string): SubmissionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM submissions WHERE bounty_id = ? AND submitter = ?").get(bountyId, submitter) as SubmissionRow | undefined;
    return row ? toSubmission(row) : undefined;
  }

  addSubmission(s: SubmissionRecord): SubmissionRecord {
    this.db
      .prepare("INSERT INTO submissions (id, bounty_id, submitter, message, content_url, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(s.id, s.bountyId, s.submitter, s.message, s.contentUrl ?? null, s.createdAt);
    return this.submission(s.id)!;
  }

  submissionCount(bountyId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE bounty_id = ?").get(bountyId) as { n: number }).n;
  }

  /** Record a signature as used. False if it was used before: the same signed message is accepted once. */
  useSignature(signature: string, now: number): boolean {
    const result = this.db.prepare("INSERT OR IGNORE INTO used_signatures (signature, at) VALUES (?, ?)").run(signature, now);
    return result.changes > 0;
  }

  /** Forget signatures older than `before`: their signedAt is outside the window, so they are refused anyway. */
  forgetSignatures(before: number): void {
    this.db.prepare("DELETE FROM used_signatures WHERE at < ?").run(before);
  }

  close(): void {
    this.db.close();
  }
}
