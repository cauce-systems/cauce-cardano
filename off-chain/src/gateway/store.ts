// What the gateway remembers about each tab it serves, in a SQLite file
// (docs/tech-decisions.md D-06). Everything else is read from the chain.
//
// Why it must remember: a voucher is cumulative and stays valid, so without a
// record of how much of it was already spent on calls, the same voucher could
// buy the same calls forever.

import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";

// Loaded with `require` because Vite (vitest) doesn't know `node:sqlite` as a built-in.
const { DatabaseSync: Database } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type TabRecord = {
  /** `txHash#index` of the tab's `tab_id`: stable across claims. */
  tabId: string;
  /** The newest voucher that passed every check: cumulative lovelace and its signature. */
  voucherAmount: bigint;
  signature: string;
  /** Lovelace of calls served so far against this tab. Never above `voucherAmount`. */
  served: bigint;
  updatedAt: number;
};

export interface TabStore {
  get(tabId: string): TabRecord | undefined;
  all(): TabRecord[];
  /** Create the record, or raise its voucher. A lower voucher never replaces a higher one. */
  keepVoucher(tabId: string, amount: bigint, signature: string, now: number): TabRecord;
  /** Add `delta` (may be negative, to give back a call that failed upstream) to `served`. */
  addServed(tabId: string, delta: bigint, now: number): TabRecord;
  close(): void;
}

type Row = { tab_id: string; voucher_amount: string; signature: string; served: string; updated_at: number };

const toRecord = (r: Row): TabRecord => ({
  tabId: r.tab_id,
  voucherAmount: BigInt(r.voucher_amount),
  signature: r.signature,
  served: BigInt(r.served),
  updatedAt: r.updated_at,
});

export class SqliteTabStore implements TabStore {
  private readonly db: DatabaseSync;

  /** `path` is a file, or ":memory:" for tests. */
  constructor(path: string) {
    this.db = new Database(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tabs (
        tab_id         TEXT PRIMARY KEY,
        voucher_amount TEXT NOT NULL,
        signature      TEXT NOT NULL,
        served         TEXT NOT NULL,
        updated_at     INTEGER NOT NULL
      )
    `);
  }

  get(tabId: string): TabRecord | undefined {
    const row = this.db.prepare("SELECT * FROM tabs WHERE tab_id = ?").get(tabId) as Row | undefined;
    return row ? toRecord(row) : undefined;
  }

  all(): TabRecord[] {
    return (this.db.prepare("SELECT * FROM tabs").all() as Row[]).map(toRecord);
  }

  keepVoucher(tabId: string, amount: bigint, signature: string, now: number): TabRecord {
    const current = this.get(tabId);
    if (!current) {
      this.db
        .prepare("INSERT INTO tabs (tab_id, voucher_amount, signature, served, updated_at) VALUES (?, ?, ?, '0', ?)")
        .run(tabId, amount.toString(), signature, now);
    } else if (amount > current.voucherAmount) {
      this.db
        .prepare("UPDATE tabs SET voucher_amount = ?, signature = ?, updated_at = ? WHERE tab_id = ?")
        .run(amount.toString(), signature, now, tabId);
    }
    return this.get(tabId)!;
  }

  addServed(tabId: string, delta: bigint, now: number): TabRecord {
    const current = this.get(tabId);
    if (!current) throw new Error(`No record for tab ${tabId}`);
    const served = current.served + delta;
    if (served < 0n || served > current.voucherAmount) throw new Error("Served would leave the range [0, voucher]");
    this.db.prepare("UPDATE tabs SET served = ?, updated_at = ? WHERE tab_id = ?").run(served.toString(), now, tabId);
    return this.get(tabId)!;
  }

  close(): void {
    this.db.close();
  }
}
