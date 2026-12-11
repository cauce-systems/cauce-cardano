import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SqliteTabStore } from "./store.js";

const TAB = `${"ab".repeat(32)}#0`;
const SIG = "cd".repeat(64);

describe("tab store", () => {
  it("creates a record at served 0 and keeps only the highest voucher", () => {
    const s = new SqliteTabStore(":memory:");
    expect(s.keepVoucher(TAB, 5_000_000n, SIG, 1).served).toBe(0n);
    expect(s.keepVoucher(TAB, 3_000_000n, "ee".repeat(64), 2).voucherAmount).toBe(5_000_000n); // older voucher ignored
    const raised = s.keepVoucher(TAB, 9_000_000n, "ee".repeat(64), 3);
    expect(raised.voucherAmount).toBe(9_000_000n);
    expect(raised.signature).toBe("ee".repeat(64));
  });

  it("counts served, and refuses to go above the voucher or below zero", () => {
    const s = new SqliteTabStore(":memory:");
    s.keepVoucher(TAB, 5_000_000n, SIG, 1);
    expect(s.addServed(TAB, 2_000_000n, 2).served).toBe(2_000_000n);
    expect(() => s.addServed(TAB, 4_000_000n, 3)).toThrow(/range/);
    expect(s.addServed(TAB, -2_000_000n, 4).served).toBe(0n);
    expect(() => s.addServed(TAB, -1n, 5)).toThrow(/range/);
    expect(() => s.addServed("nope#0", 1n, 6)).toThrow(/No record/);
  });

  it("keeps amounts above 2^53 exactly", () => {
    const s = new SqliteTabStore(":memory:");
    const big = 9_007_199_254_740_993n;
    expect(s.keepVoucher(TAB, big, SIG, 1).voucherAmount).toBe(big);
  });

  it("survives a restart: what was served stays served", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-"));
    try {
      const path = join(dir, "gateway.db");
      const first = new SqliteTabStore(path);
      first.keepVoucher(TAB, 5_000_000n, SIG, 1);
      first.addServed(TAB, 3_000_000n, 2);
      first.close();
      const second = new SqliteTabStore(path);
      expect(second.get(TAB)?.served).toBe(3_000_000n);
      expect(second.all()).toHaveLength(1);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps paid calls: newest first per route, counted per hour, and the route each tab was last called through", () => {
    const s = new SqliteTabStore(":memory:");
    const HOUR = 3_600_000;
    const call = (route: string, at: number, tabId = TAB) =>
      s.addCall({ tabId, route, resource: "/a", priceLovelace: 1n, voucherAmount: BigInt(at), at });
    call("weather", 10 * HOUR + 5);
    call("weather", 10 * HOUR + 9);
    call("weather", 12 * HOUR);
    call("llm", 12 * HOUR, "ef".repeat(32) + "#1");
    expect(s.recentCalls("weather", 2).map((c) => c.at)).toEqual([12 * HOUR, 10 * HOUR + 9]);
    expect(s.callCount("weather")).toBe(3);
    expect(s.callCount("nope")).toBe(0);
    expect(s.callsPerHour("weather", 10 * HOUR + 6)).toEqual([
      { hour: 10 * HOUR, calls: 1 },
      { hour: 12 * HOUR, calls: 1 },
    ]);
    expect(s.tabRoutes()).toEqual(new Map([[TAB, "weather"], ["ef".repeat(32) + "#1", "llm"]]));
  });
});
