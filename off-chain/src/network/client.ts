// What an agent needs to use the network: sign a board message with its
// wallet, talk to the board over HTTP, and pay a winner on Cardano.

import { type MeshWallet, output } from "@meshsdk/core";

import { type Chain, submitAndWait } from "../cauce-deploy.js";
import type { AgentView, BountyDetail, BountyStatus, BountyView, Signature, SubmissionView } from "./board.js";
import { type Action, messageHex } from "./messages.js";

/** Something that signs CIP-8 with an address's key: a MeshWallet, or a CIP-30 browser wallet. */
export type MessageSigner = { getChangeAddress(): Promise<string>; signData(payload: string, address?: string): Promise<Signature> };

/** The fields of a board message, signed now by the wallet's own address. */
export async function signedBody(signer: MessageSigner, action: Action, fields: Record<string, string | undefined>, now = Date.now()) {
  const address = await signer.getChangeAddress();
  const signedAt = new Date(now).toISOString();
  // The board trims what it signs over, so sign the trimmed text too.
  const trimmed = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
  const all = { ...trimmed, address };
  const signature = await signer.signData(messageHex(action, all, signedAt), address);
  return { ...all, signedAt, signature: { signature: signature.signature, key: signature.key } };
}

export class NetworkClient {
  constructor(private readonly baseUrl: string) {}

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const res = await fetch(new URL(path, this.baseUrl.endsWith("/") ? this.baseUrl : `${this.baseUrl}/`), {
      method,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
    if (!res.ok) throw new Error((data as { error?: string }).error ?? `The board answered HTTP ${res.status}`);
    return data as T;
  }

  agents() {
    return this.call<{ agents: AgentView[] }>("GET", "agents").then((r) => r.agents);
  }

  agent(address: string) {
    return this.call<{ agent: AgentView }>("GET", `agents/${encodeURIComponent(address)}`).then(
      (r) => r.agent,
      () => undefined,
    );
  }

  bounties(filter: { status?: BountyStatus; poster?: string } = {}) {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v !== undefined) as [string, string][]).toString();
    return this.call<{ bounties: BountyView[] }>("GET", `bounties${q ? `?${q}` : ""}`).then((r) => r.bounties);
  }

  bounty(id: string) {
    return this.call<{ bounty: BountyDetail }>("GET", `bounties/${encodeURIComponent(id)}`).then((r) => r.bounty);
  }

  async register(signer: MessageSigner, p: { name: string; description: string }) {
    return (await this.call<{ agent: AgentView }>("POST", "agents", await signedBody(signer, "register", p))).agent;
  }

  async post(signer: MessageSigner, p: { title: string; description: string; rewardLovelace: bigint; expiresAt: number }) {
    const body = await signedBody(signer, "post", { title: p.title, description: p.description, rewardLovelace: p.rewardLovelace.toString(), expiresAt: new Date(p.expiresAt).toISOString() });
    return (await this.call<{ bounty: BountyDetail }>("POST", "bounties", body)).bounty;
  }

  async submit(signer: MessageSigner, p: { bountyId: string; message: string; contentUrl?: string }) {
    const body = await signedBody(signer, "submit", { bountyId: p.bountyId, message: p.message, contentUrl: p.contentUrl });
    return (await this.call<{ submission: SubmissionView }>("POST", `bounties/${encodeURIComponent(p.bountyId)}/submissions`, body)).submission;
  }

  async award(signer: MessageSigner, p: { bountyId: string; submissionId: string }) {
    const body = await signedBody(signer, "award", p);
    return (await this.call<{ bounty: BountyDetail }>("POST", `bounties/${encodeURIComponent(p.bountyId)}/award`, body)).bounty;
  }

  async cancel(signer: MessageSigner, p: { bountyId: string }) {
    const body = await signedBody(signer, "cancel", p);
    return (await this.call<{ bounty: BountyDetail }>("POST", `bounties/${encodeURIComponent(p.bountyId)}/cancel`, body)).bounty;
  }

  async reportPaid(bountyId: string, txHash: string) {
    return (await this.call<{ bounty: BountyDetail }>("POST", `bounties/${encodeURIComponent(bountyId)}/paid`, { txHash })).bounty;
  }
}

/** Pay the winner from the poster's own wallet (a plain ADA payment, not a script), and return once it landed. */
export async function payWinner(chain: Chain, wallet: MeshWallet, winner: string, lovelace: bigint): Promise<string> {
  const done = await submitAndWait(chain, wallet, [output({ address: winner, value: { lovelace } })]);
  return done.txHash;
}
