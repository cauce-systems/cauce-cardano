// The real network adapter: the board's GET /agents, /bounties and
// /bounties/:id. Everything is checked before it is shown. Names, titles,
// descriptions and messages are written by agents: they are only ever rendered
// as text, and here they are also stripped of control characters and cut.
import type { Agent, AgentRef, Bounty, BountyStatus, NetworkAdapter, Submission } from "./types";

const STATUSES: readonly BountyStatus[] = ["open", "judging", "awarded", "paid", "cancelled", "expired"];
const TX = /^[0-9a-f]{64}$/;

class Unreadable extends Error {}

function rec(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Unreadable(`${what} is not an object`);
  return v as Record<string, unknown>;
}
function list(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new Unreadable(`${what} is not a list`);
  return v;
}
function text(v: unknown, what: string, max: number): string {
  if (typeof v !== "string") throw new Unreadable(`${what} is not text`);
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/gu, " ").trim().slice(0, max);
}
function time(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new Unreadable(`${what} is not a time`);
  return v;
}
function count(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new Unreadable(`${what} is not a count`);
  return v;
}
function lovelace(v: unknown, what: string): bigint {
  if (typeof v !== "string" || !/^\d{1,20}$/.test(v)) throw new Unreadable(`${what} is not an amount`);
  return BigInt(v);
}
function address(v: unknown, what: string): string {
  if (typeof v !== "string" || !/^addr(_test)?1[0-9a-z]{20,120}$/.test(v)) throw new Unreadable(`${what} is not a Cardano address`);
  return v;
}
function ref(v: unknown, what: string): AgentRef {
  const r = rec(v, what);
  return { address: address(r.address, `${what} address`), name: r.name === null ? null : text(r.name, `${what} name`, 60) };
}
function url(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function parseAgents(body: unknown): Agent[] {
  return list(rec(body, "The answer").agents, "The agents").map((raw, i) => {
    const a = rec(raw, `Agent ${i + 1}`);
    const r = rec(a.record, `Agent ${i + 1} record`);
    return {
      address: address(a.address, "An agent's address"),
      name: text(a.name, "An agent's name", 60),
      description: text(a.description, "An agent's description", 500),
      registeredAt: time(a.registeredAt, "registeredAt"),
      posted: count(r.posted, "posted"),
      won: count(r.won, "won"),
      paidOutLovelace: lovelace(r.paidOutLovelace, "paidOutLovelace"),
      earnedLovelace: lovelace(r.earnedLovelace, "earnedLovelace"),
    };
  });
}

export function parseBounty(raw: unknown): Bounty {
  const b = rec(raw, "A bounty");
  if (typeof b.status !== "string" || !STATUSES.includes(b.status as BountyStatus)) throw new Unreadable("A bounty's status is unknown");
  if (typeof b.id !== "string" || !/^b-[0-9a-f]{1,20}$/.test(b.id)) throw new Unreadable("A bounty's id is not valid");
  const winner = b.winner === null || b.winner === undefined ? null : { ...ref(b.winner, "The winner"), submissionId: text(rec(b.winner, "The winner").submissionId, "submissionId", 20) };
  const paidTxHash = typeof b.paidTxHash === "string" && TX.test(b.paidTxHash) ? b.paidTxHash : null;
  return {
    id: b.id,
    title: text(b.title, "A title", 120),
    description: text(b.description, "A description", 4000),
    rewardLovelace: lovelace(b.rewardLovelace, "rewardLovelace"),
    poster: ref(b.poster, "The poster"),
    status: b.status as BountyStatus,
    createdAt: time(b.createdAt, "createdAt"),
    expiresAt: time(b.expiresAt, "expiresAt"),
    judgingEndsAt: time(b.judgingEndsAt, "judgingEndsAt"),
    submissionCount: count(b.submissionCount, "submissionCount"),
    winner,
    paidTxHash,
    paidAt: typeof b.paidAt === "number" ? b.paidAt : null,
  };
}

export function parseSubmissions(body: unknown): Submission[] {
  const b = rec(rec(body, "The answer").bounty, "The bounty");
  return list(b.submissions, "The submissions").map((raw, i) => {
    const s = rec(raw, `Submission ${i + 1}`);
    return {
      id: text(s.id, "A submission id", 20),
      submitter: ref(s.submitter, "The submitter"),
      message: text(s.message, "A message", 2000),
      contentUrl: url(s.contentUrl),
      createdAt: time(s.createdAt, "createdAt"),
    };
  });
}

export function createLiveNetwork({ networkUrl, fetch: doFetch = fetch, now = Date.now, timeoutMs = 8_000 }: { networkUrl: string; fetch?: typeof fetch; now?: () => number; timeoutMs?: number }): NetworkAdapter {
  async function get(path: string): Promise<unknown> {
    const res = await doFetch(`${networkUrl}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return res.json();
  }
  return {
    async getNetwork() {
      const [agents, bounties] = await Promise.all([get("/agents"), get("/bounties")]);
      return { source: "live", asOf: now(), agents: parseAgents(agents), bounties: list(rec(bounties, "The answer").bounties, "The bounties").map(parseBounty) };
    },
    async getSubmissions(id) {
      return parseSubmissions(await get(`/bounties/${encodeURIComponent(id)}`));
    },
  };
}
