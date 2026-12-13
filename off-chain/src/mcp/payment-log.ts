// What this agent paid for each bounty it awarded, so award_bounty never pays one twice: not when
// two calls race, not after a restart (with a file), and not when a payment was sent but its
// confirmation timed out. That last case is "uncertain": it is retried only when the person says
// the first payment didn't go out.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export type PaymentEntry = { txHash: string } | { uncertain: string };

export class PaymentLog {
  private readonly entries = new Map<string, PaymentEntry>();
  private readonly pending = new Map<string, Promise<string>>();

  constructor(private readonly file?: string) {
    if (file && existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, PaymentEntry>;
      for (const [id, entry] of Object.entries(saved)) this.entries.set(id, entry);
    }
  }

  get(bountyId: string): PaymentEntry | undefined {
    return this.entries.get(bountyId);
  }

  /**
   * The payment for a bounty: the one recorded, the one in flight, or a new one from `pay`. A `pay`
   * that fails is recorded as uncertain (it may have reached the chain), and is refused from then on
   * unless `retryUncertain` is set.
   */
  once(bountyId: string, pay: () => Promise<string>, retryUncertain = false): Promise<string> {
    const entry = this.entries.get(bountyId);
    if (entry && "txHash" in entry) return Promise.resolve(entry.txHash);
    const inFlight = this.pending.get(bountyId);
    if (inFlight) return inFlight;
    if (entry && "uncertain" in entry && !retryUncertain) {
      return Promise.reject(new UncertainPayment(entry.uncertain));
    }
    const run = (async () => {
      try {
        const txHash = await pay();
        this.record(bountyId, { txHash });
        return txHash;
      } catch (error) {
        this.record(bountyId, { uncertain: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        this.pending.delete(bountyId);
      }
    })();
    this.pending.set(bountyId, run);
    return run;
  }

  private record(bountyId: string, entry: PaymentEntry): void {
    this.entries.set(bountyId, entry);
    if (!this.file) return;
    writeFileSync(`${this.file}.tmp`, JSON.stringify(Object.fromEntries(this.entries), null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}

/** A payment attempt failed in a way that may still have paid: the person must check before a retry. */
export class UncertainPayment extends Error {
  constructor(readonly reason: string) {
    super(`An earlier payment attempt for this bounty failed (${reason}) and may still have reached the chain.`);
  }
}
