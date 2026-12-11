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

/** One call the gateway served and was paid for. Kept so a dashboard can show paid calls (#46). */
export type CallRecord = {
  /** Row id: unique and growing. */
  id: number;
  tabId: string;
  route: string;
  /** The path called, as `publicResource` shows it: its first segment, no query (the rest may carry the caller's data). */
  resource: string;
  priceLovelace: bigint;
  /** The newest voucher the tab had when the call was served (cumulative). */
  voucherAmount: bigint;
  at: number;
};

export interface TabStore {
  get(tabId: string): TabRecord | undefined;
  all(): TabRecord[];
  /** Create the record, or raise its voucher. A lower voucher never replaces a higher one. */
  keepVoucher(tabId: string, amount: bigint, signature: string, now: number): TabRecord;
  /** Add `delta` (may be negative, to give back a call that failed upstream) to `served`. */
  addServed(tabId: string, delta: bigint, now: number): TabRecord;
  /** Remember a call that was served and charged. */
  addCall(call: Omit<CallRecord, "id">): CallRecord;
  /** A route's calls, newest first, at most `limit`. */
  recentCalls(route: string, limit: number): CallRecord[];
  /** How many calls a route served, all time. */
  callCount(route: string): number;
  /** A route's calls since `since` (POSIX ms), counted per hour; only hours with calls. */
  callsPerHour(route: string, since: number): { hour: number; calls: number }[];
  /** The route each tab was last called through. */
  tabRoutes(): Map<string, string>;
  close(): void;
}

type CallRow = { id: number; tab_id: string; route: string; resource: string; price: string; voucher_amount: string; at: number };

const toCall = (r: CallRow): CallRecord => ({
  id: r.id,
  tabId: r.tab_id,
  route: r.route,
  resource: r.resource,
  priceLovelace: BigInt(r.price),
  voucherAmount: BigInt(r.voucher_amount),
  at: r.at,
});

const HOUR_MS = 3_600_000;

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
      );
      CREATE TABLE IF NOT EXISTS calls (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        tab_id         TEXT NOT NULL,
        route          TEXT NOT NULL,
        resource       TEXT NOT NULL,
        price          TEXT NOT NULL,
        voucher_amount TEXT NOT NULL,
        at             INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS calls_by_route ON calls (route, at);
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

  addCall(call: Omit<CallRecord, "id">): CallRecord {
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO calls (tab_id, route, resource, price, voucher_amount, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(call.tabId, call.route, call.resource, call.priceLovelace.toString(), call.voucherAmount.toString(), call.at);
    return { id: Number(lastInsertRowid), ...call };
  }

  recentCalls(route: string, limit: number): CallRecord[] {
    const rows = this.db.prepare("SELECT * FROM calls WHERE route = ? ORDER BY at DESC, id DESC LIMIT ?").all(route, limit) as CallRow[];
    return rows.map(toCall);
  }

  callCount(route: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM calls WHERE route = ?").get(route) as { n: number }).n);
  }

  callsPerHour(route: string, since: number): { hour: number; calls: number }[] {
    const rows = this.db
      .prepare(`SELECT (at / ${HOUR_MS}) * ${HOUR_MS} AS hour, COUNT(*) AS calls FROM calls WHERE route = ? AND at >= ? GROUP BY hour ORDER BY hour`)
      .all(route, since) as { hour: number; calls: number }[];
    return rows.map((r) => ({ hour: Number(r.hour), calls: Number(r.calls) }));
  }

  tabRoutes(): Map<string, string> {
    const rows = this.db
      .prepare("SELECT tab_id, route FROM calls WHERE id IN (SELECT MAX(id) FROM calls GROUP BY tab_id)")
      .all() as { tab_id: string; route: string }[];
    return new Map(rows.map((r) => [r.tab_id, r.route]));
  }

  close(): void {
    this.db.close();
  }
}
