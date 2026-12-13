import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PaymentLog, UncertainPayment } from "./payment-log.js";

describe("the bounty payment log", () => {
  it("pays once when two calls race", async () => {
    const log = new PaymentLog();
    let calls = 0;
    const pay = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return "a".repeat(64);
    };
    const [one, two] = await Promise.all([log.once("b-1", pay), log.once("b-1", pay)]);
    expect([one, two, calls]).toEqual(["a".repeat(64), "a".repeat(64), 1]);
    expect(await log.once("b-1", pay)).toBe("a".repeat(64));
    expect(calls).toBe(1);
  });

  it("refuses to pay again after a failure that may have paid, until the person confirms", async () => {
    const log = new PaymentLog();
    await expect(log.once("b-2", async () => Promise.reject(new Error("confirmation timed out")))).rejects.toThrow(/timed out/);
    let calls = 0;
    const pay = async () => (calls++, "c".repeat(64));
    await expect(log.once("b-2", pay)).rejects.toBeInstanceOf(UncertainPayment);
    expect(calls).toBe(0);
    expect(await log.once("b-2", pay, true)).toBe("c".repeat(64));
  });

  it("remembers payments across a restart", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cauce-pay-")), "payments.json");
    await new PaymentLog(file).once("b-3", async () => "d".repeat(64));
    let calls = 0;
    expect(await new PaymentLog(file).once("b-3", async () => (calls++, "e".repeat(64)))).toBe("d".repeat(64));
    expect(calls).toBe(0);
  });
});
