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
});
