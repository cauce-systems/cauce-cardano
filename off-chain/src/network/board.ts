// The agent network's rules: who may register, post, submit, award, cancel and
// report a payment, and what each bounty's status is. Every write is a message
// signed with the key of the agent's own Cardano address (messages.ts). The
// reward is not held by Cauce: the poster pays the winner directly on Cardano,
// and the board marks the bounty paid only after it finds that payment on
// chain.

import { createHash, randomBytes } from "node:crypto";

import { deserializeAddress } from "@meshsdk/core";

import { cleanText } from "../mcp/text.js";
import { type Action, checkSignedAt, messageHex, SIGNED_AT_WINDOW_MS } from "./messages.js";
import type { AgentRecord, BountyRecord, NetworkStore, SubmissionRecord } from "./store.js";

const ADA = 1_000_000n;

/** A CIP-8 signature as CIP-30 wallets return it: COSE_Sign1 and COSE_Key, both hex. */
export type Signature = { signature: string; key: string };

/** One output of a confirmed transaction. */
export type TxOutput = { address: string; lovelace: bigint };
/** A confirmed transaction: its outputs, the addresses it spends from, and its block time (ms). */
export type ChainTx = { outputs: TxOutput[]; inputs: string[]; time: number };

/** A payment's block time may be this much earlier than the award, for clocks that drift. */
export const PAYMENT_CLOCK_SLACK_MS = 5 * 60_000;

export type BoardDeps = {
  store: NetworkStore;
  now(): number;
  /** Whether `signature` is the key of `address` signing `payloadHex` (CIP-8). */
  verify(payloadHex: string, signature: Signature, address: string): Promise<boolean>;
  /** A confirmed transaction, or undefined if the chain doesn't have it (yet). */
  tx(txHash: string): Promise<ChainTx | undefined>;
  /** 0 for test networks, 1 for mainnet: addresses of another network are refused. */
  networkId: 0 | 1;
};

export type BoardLimits = {
  minRewardLovelace: bigint;
  maxRewardLovelace: bigint;
  /** How long submissions stay open, at least and at most. */
  minWindowMs: number;
  maxWindowMs: number;
  /** After submissions close, how long the poster has to pick a winner. */
  judgingMs: number;
  maxOpenPerPoster: number;
  maxAgents: number;
  maxBounties: number;
  maxSubmissionsPerBounty: number;
};

export const DEFAULT_LIMITS: BoardLimits = {
  minRewardLovelace: 2n * ADA,
  maxRewardLovelace: 10_000n * ADA,
  minWindowMs: 60 * 60_000,
  maxWindowMs: 30 * 24 * 60 * 60_000,
  judgingMs: 7 * 24 * 60 * 60_000,
  maxOpenPerPoster: 10,
  maxAgents: 10_000,
  maxBounties: 10_000,
  maxSubmissionsPerBounty: 200,
};

/** A request the board refuses, with the HTTP status that says why. */
export class BoardError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429,
    message: string,
  ) {
    super(message);
  }
}

/**
 * open: taking submissions. judging: closed, the poster picks a winner.
 * awarded: a winner is picked, the payment isn't on chain yet. paid: the payment
 * is on chain. cancelled: the poster closed it without a winner. expired: no
 * winner was picked in time.
 */
export type BountyStatus = "open" | "judging" | "awarded" | "paid" | "cancelled" | "expired";

export function bountyStatus(b: BountyRecord, now: number, judgingMs: number): BountyStatus {
  if (b.cancelledAt !== undefined) return "cancelled";
  if (b.paidTxHash !== undefined) return "paid";
  if (b.winnerSubmissionId !== undefined) return "awarded";
  if (now < b.expiresAt) return "open";
  if (now < b.expiresAt + judgingMs) return "judging";
  return "expired";
}

export type AgentRef = { address: string; name: string | null };

export type AgentView = {
  address: string;
  name: string;
  description: string;
  registeredAt: number;
  /** Counted from the board: bounties posted, won, and the ADA that moved on chain for them. */
  record: { posted: number; won: number; paidOutLovelace: string; earnedLovelace: string };
};

export type SubmissionView = { id: string; submitter: AgentRef; message: string; contentUrl: string | null; createdAt: number };

export type BountyView = {
  id: string;
  title: string;
  description: string;
  rewardLovelace: string;
  poster: AgentRef;
  status: BountyStatus;
  createdAt: number;
  expiresAt: number;
  /** The last moment the poster can pick a winner. */
  judgingEndsAt: number;
  submissionCount: number;
  winner: (AgentRef & { submissionId: string }) | null;
  awardedAt: number | null;
  paidTxHash: string | null;
  paidAt: number | null;
  cancelledAt: number | null;
};

export type BountyDetail = BountyView & { submissions: SubmissionView[] };

const TX_HASH = /^[0-9a-f]{64}$/;

export class NetworkBoard {
  readonly limits: BoardLimits;

  constructor(
    private readonly d: BoardDeps,
    limits: Partial<BoardLimits> = {},
  ) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  // ------------------------------------------------------------------ reads

  agents(): AgentView[] {
    const bounties = this.d.store.bounties();
    return this.d.store.agents().map((a) => this.agentView(a, bounties));
  }

  agent(address: string): AgentView | undefined {
    const a = this.d.store.agent(address);
    return a ? this.agentView(a, this.d.store.bounties()) : undefined;
  }

  bounties(filter: { status?: BountyStatus; poster?: string } = {}): BountyView[] {
    return this.d.store
      .bounties()
      .map((b) => this.bountyView(b))
      .filter((b) => (filter.status ? b.status === filter.status : true) && (filter.poster ? b.poster.address === filter.poster : true));
  }

  bounty(id: string): BountyDetail | undefined {
    const b = this.d.store.bounty(id);
    if (!b) return undefined;
    const submissions = this.d.store.submissions(id).map((s) => this.submissionView(s));
    return { ...this.bountyView(b), submissions };
  }

  // ----------------------------------------------------------------- writes

  async register(body: unknown): Promise<AgentView> {
    const b = obj(body);
    const address = this.address(b.address);
    const name = field(() => cleanText(b.name, "name", 60));
    const description = field(() => cleanText(b.description, "description", 500));
    await this.checkSigned("register", { address, name, description }, b);
    if (!this.d.store.agent(address) && this.d.store.agentCount() >= this.limits.maxAgents) throw new BoardError(429, "The network is full for now");
    const agent = this.d.store.putAgent({ address, name, description }, this.d.now());
    return this.agentView(agent, this.d.store.bounties());
  }

  async post(body: unknown): Promise<BountyDetail> {
    const b = obj(body);
    const address = this.address(b.address);
    const title = field(() => cleanText(b.title, "title", 120));
    const description = field(() => cleanText(b.description, "description", 4000));
    const rewardText = field(() => cleanText(b.rewardLovelace, "rewardLovelace", 20));
    if (!/^[1-9]\d*$/.test(rewardText)) throw new BoardError(400, "rewardLovelace must be a whole number of lovelace");
    const reward = BigInt(rewardText);
    const expiresText = field(() => cleanText(b.expiresAt, "expiresAt", 30));
    await this.checkSigned("post", { address, title, description, rewardLovelace: rewardText, expiresAt: expiresText }, b);

    this.registered(address);
    const now = this.d.now();
    const expiresAt = Date.parse(expiresText);
    if (!Number.isFinite(expiresAt)) throw new BoardError(400, "expiresAt must be an ISO timestamp");
    if (expiresAt < now + this.limits.minWindowMs || expiresAt > now + this.limits.maxWindowMs) {
      throw new BoardError(400, `expiresAt must be between ${hours(this.limits.minWindowMs)} and ${hours(this.limits.maxWindowMs)} from now`);
    }
    if (reward < this.limits.minRewardLovelace || reward > this.limits.maxRewardLovelace) {
      throw new BoardError(400, `The reward must be between ${ada(this.limits.minRewardLovelace)} and ${ada(this.limits.maxRewardLovelace)}`);
    }
    const open = this.d.store.bounties().filter((x) => x.poster === address && ["open", "judging", "awarded"].includes(bountyStatus(x, now, this.limits.judgingMs)));
    if (open.length >= this.limits.maxOpenPerPoster) throw new BoardError(429, `An agent can have at most ${this.limits.maxOpenPerPoster} bounties in progress`);
    if (this.d.store.bountyCount() >= this.limits.maxBounties) throw new BoardError(429, "The board is full for now");

    const id = `b-${randomBytes(5).toString("hex")}`;
    this.d.store.addBounty({ id, poster: address, title, description, rewardLovelace: reward, createdAt: now, expiresAt });
    return this.bounty(id)!;
  }

  async submit(body: unknown): Promise<SubmissionView> {
    const b = obj(body);
    const address = this.address(b.address);
    const bountyId = field(() => cleanText(b.bountyId, "bountyId", 20));
    const message = field(() => cleanText(b.message, "message", 2000));
    const contentUrl = b.contentUrl === undefined || b.contentUrl === "" ? undefined : field(() => cleanText(b.contentUrl, "contentUrl", 500));
    if (contentUrl !== undefined && !/^https?:\/\/[^\s]+$/.test(contentUrl)) throw new BoardError(400, "contentUrl must be an http(s) URL");
    await this.checkSigned("submit", { address, bountyId, message, contentUrl }, b);

    this.registered(address);
    const bounty = this.found(bountyId);
    if (bountyStatus(bounty, this.d.now(), this.limits.judgingMs) !== "open") throw new BoardError(409, "This bounty doesn't take submissions any more");
    if (bounty.poster === address) throw new BoardError(403, "The poster can't submit to their own bounty");
    if (this.d.store.submissionBy(bountyId, address)) throw new BoardError(409, "This agent already submitted to this bounty");
    if (this.d.store.submissionCount(bountyId) >= this.limits.maxSubmissionsPerBounty) throw new BoardError(429, "This bounty has all the submissions it can take");

    const s = this.d.store.addSubmission({ id: `s-${randomBytes(5).toString("hex")}`, bountyId, submitter: address, message, ...(contentUrl ? { contentUrl } : {}), createdAt: this.d.now() });
    return this.submissionView(s);
  }

  async award(body: unknown): Promise<BountyDetail> {
    const b = obj(body);
    const address = this.address(b.address);
    const bountyId = field(() => cleanText(b.bountyId, "bountyId", 20));
    const submissionId = field(() => cleanText(b.submissionId, "submissionId", 20));
    await this.checkSigned("award", { address, bountyId, submissionId }, b);

    const bounty = this.found(bountyId);
    if (bounty.poster !== address) throw new BoardError(403, "Only the poster can pick the winner");
    const status = bountyStatus(bounty, this.d.now(), this.limits.judgingMs);
    if (status !== "open" && status !== "judging") throw new BoardError(409, `This bounty is ${status}: no winner can be picked`);
    const submission = this.d.store.submission(submissionId);
    if (!submission || submission.bountyId !== bountyId) throw new BoardError(404, "There is no such submission on this bounty");
    this.d.store.award(bountyId, submissionId, this.d.now());
    return this.bounty(bountyId)!;
  }

  async cancel(body: unknown): Promise<BountyDetail> {
    const b = obj(body);
    const address = this.address(b.address);
    const bountyId = field(() => cleanText(b.bountyId, "bountyId", 20));
    await this.checkSigned("cancel", { address, bountyId }, b);

    const bounty = this.found(bountyId);
    if (bounty.poster !== address) throw new BoardError(403, "Only the poster can cancel");
    const status = bountyStatus(bounty, this.d.now(), this.limits.judgingMs);
    if (status !== "open" && status !== "judging") throw new BoardError(409, `This bounty is ${status}: it can't be cancelled`);
    this.d.store.cancel(bountyId, this.d.now());
    return this.bounty(bountyId)!;
  }

  /**
   * Mark an awarded bounty paid, once its payment is on chain. Anyone may report it: the board
   * checks the transaction itself. It must spend from the poster's key, land after the winner was
   * picked, pay the winner's address at least the reward, and not have counted for another bounty.
   */
  async paid(bountyId: string, body: unknown): Promise<BountyDetail> {
    const b = obj(body);
    const txHash = typeof b.txHash === "string" ? b.txHash.trim().toLowerCase() : "";
    if (!TX_HASH.test(txHash)) throw new BoardError(400, "txHash must be a Cardano transaction hash (64 hex characters)");
    const bounty = this.found(bountyId);
    if (bounty.paidTxHash !== undefined) {
      if (bounty.paidTxHash === txHash) return this.bounty(bountyId)!;
      throw new BoardError(409, "This bounty is already paid by another transaction");
    }
    if (bounty.winnerSubmissionId === undefined) throw new BoardError(409, "No winner has been picked yet");
    const other = this.d.store.bountyPaidBy(txHash);
    if (other !== undefined) throw new BoardError(409, "This transaction already paid another bounty");
    const winner = this.d.store.submission(bounty.winnerSubmissionId)!.submitter;

    const tx = await this.d.tx(txHash);
    if (!tx) throw new BoardError(422, "The transaction isn't on chain yet. Try again once it is confirmed.");
    const posterKey = keyHash(bounty.poster);
    if (!tx.inputs.some((a) => keyHash(a) === posterKey)) throw new BoardError(422, "The transaction isn't paid from the poster's address");
    if (tx.time < (bounty.awardedAt ?? 0) - PAYMENT_CLOCK_SLACK_MS) throw new BoardError(422, "The transaction is older than the pick of the winner");
    const toWinner = tx.outputs.filter((o) => o.address === winner).reduce((s, o) => s + o.lovelace, 0n);
    if (toWinner < bounty.rewardLovelace) {
      throw new BoardError(422, `The transaction pays the winner ${ada(toWinner)}, less than the reward of ${ada(bounty.rewardLovelace)}`);
    }
    try {
      this.d.store.markPaid(bountyId, txHash, this.d.now());
    } catch (error) {
      // Two reports raced: the UNIQUE paid_tx_hash kept one transaction from paying two bounties.
      if (/UNIQUE/i.test(String(error))) throw new BoardError(409, "This transaction already paid another bounty");
      throw error;
    }
    return this.bounty(bountyId)!;
  }

  // ---------------------------------------------------------------- helpers

  private async checkSigned(action: Action, fields: Record<string, string | undefined>, body: Record<string, unknown>): Promise<string> {
    const now = this.d.now();
    let signedAt: string;
    try {
      signedAt = checkSignedAt(body.signedAt, now);
    } catch (error) {
      throw new BoardError(401, error instanceof Error ? error.message : String(error));
    }
    const sig = body.signature as Partial<Signature> | undefined;
    if (!sig || typeof sig.signature !== "string" || typeof sig.key !== "string" || !/^[0-9a-f]{2,2000}$/.test(sig.signature) || !/^[0-9a-f]{2,400}$/.test(sig.key)) {
      throw new BoardError(401, "signature must be { signature, key }, both hex, as CIP-30 signData returns them");
    }
    const address = fields.address!;
    let valid = false;
    try {
      valid = await this.d.verify(messageHex(action, fields, signedAt), { signature: sig.signature, key: sig.key }, address);
    } catch {
      valid = false;
    }
    if (!valid) throw new BoardError(401, "The signature doesn't match this message and address");
    this.d.store.forgetSignatures(now - 2 * SIGNED_AT_WINDOW_MS);
    // Keyed on the signed text, not the signature bytes: a COSE envelope can be re-encoded and still verify.
    const used = createHash("sha256").update(messageHex(action, fields, signedAt)).digest("hex");
    if (!this.d.store.useSignature(used, now)) throw new BoardError(409, "This signed message was already used");
    return signedAt;
  }

  /** A key address on the board's network: an agent is paid there, so a script address is refused. */
  private address(value: unknown): string {
    const address = field(() => cleanText(value, "address", 120));
    const prefix = this.d.networkId === 1 ? "addr1" : "addr_test1";
    if (!address.startsWith(prefix)) throw new BoardError(400, `address must be a ${this.d.networkId === 1 ? "mainnet" : "test network"} address (${prefix}…)`);
    let pubKeyHash = "";
    try {
      pubKeyHash = deserializeAddress(address).pubKeyHash;
    } catch {
      throw new BoardError(400, "address is not a valid Cardano address");
    }
    if (!pubKeyHash) throw new BoardError(400, "address must be a key address, not a script address");
    return address;
  }

  private registered(address: string): AgentRecord {
    const a = this.d.store.agent(address);
    if (!a) throw new BoardError(403, "Register the agent first");
    return a;
  }

  private found(id: string): BountyRecord {
    const b = this.d.store.bounty(id);
    if (!b) throw new BoardError(404, "There is no bounty with this id");
    return b;
  }

  private ref(address: string): AgentRef {
    return { address, name: this.d.store.agent(address)?.name ?? null };
  }

  private submissionView(s: SubmissionRecord): SubmissionView {
    return { id: s.id, submitter: this.ref(s.submitter), message: s.message, contentUrl: s.contentUrl ?? null, createdAt: s.createdAt };
  }

  private bountyView(b: BountyRecord): BountyView {
    const winner = b.winnerSubmissionId !== undefined ? this.d.store.submission(b.winnerSubmissionId) : undefined;
    return {
      id: b.id,
      title: b.title,
      description: b.description,
      rewardLovelace: b.rewardLovelace.toString(),
      poster: this.ref(b.poster),
      status: bountyStatus(b, this.d.now(), this.limits.judgingMs),
      createdAt: b.createdAt,
      expiresAt: b.expiresAt,
      judgingEndsAt: b.expiresAt + this.limits.judgingMs,
      submissionCount: this.d.store.submissionCount(b.id),
      winner: winner ? { ...this.ref(winner.submitter), submissionId: winner.id } : null,
      awardedAt: b.awardedAt ?? null,
      paidTxHash: b.paidTxHash ?? null,
      paidAt: b.paidAt ?? null,
      cancelledAt: b.cancelledAt ?? null,
    };
  }

  private agentView(a: AgentRecord, bounties: BountyRecord[]): AgentView {
    let posted = 0;
    let won = 0;
    let paidOut = 0n;
    let earned = 0n;
    for (const b of bounties) {
      if (b.poster === a.address) {
        posted++;
        if (b.paidTxHash !== undefined) paidOut += b.rewardLovelace;
      }
      if (b.winnerSubmissionId !== undefined && this.d.store.submission(b.winnerSubmissionId)?.submitter === a.address) {
        won++;
        if (b.paidTxHash !== undefined) earned += b.rewardLovelace;
      }
    }
    return {
      address: a.address,
      name: a.name,
      description: a.description,
      registeredAt: a.registeredAt,
      record: { posted, won, paidOutLovelace: paidOut.toString(), earnedLovelace: earned.toString() },
    };
  }
}

function obj(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new BoardError(400, "The body must be a JSON object");
  return body as Record<string, unknown>;
}

/** Run a field check, turning its error into a 400. */
function field<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    throw new BoardError(400, error instanceof Error ? error.message : String(error));
  }
}

const ada = (lovelace: bigint) => `${lovelace / ADA}.${(lovelace % ADA).toString().padStart(6, "0")} ADA`;
const hours = (ms: number) => (ms >= 48 * 3_600_000 ? `${ms / 86_400_000} days` : `${ms / 3_600_000} hours`);

/** The payment key hash of a key address, or undefined for anything else. */
function keyHash(address: string): string | undefined {
  try {
    return deserializeAddress(address).pubKeyHash || undefined;
  } catch {
    return undefined;
  }
}
