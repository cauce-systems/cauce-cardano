import { describe, expect, it } from "vitest";
import { sampleWallet } from "../wallet/sampleWallet";
import { poolAdapterContract } from "./adapterContract";
import { PoolBusyError, PoolRuleError } from "./errors";
import { createMockPool, SAMPLE_POOL } from "./mock";

poolAdapterContract("mock", async () => {
  const adapter = createMockPool({ confirmAfterMs: 0 });
  return {
    adapter,
    wallet: sampleWallet(),
    makeBusy: () => adapter.simulateBusy(1),
  };
});

describe("mock pool", () => {
  it("says its numbers are sample data", async () => {
    expect((await createMockPool().getPool()).source).toBe("sample");
  });

  it("can stay busy for several submissions, to show the retry and the Notice", async () => {
    const adapter = createMockPool({ confirmAfterMs: 0 });
    adapter.simulateBusy(2);
    const wallet = sampleWallet();
    await expect(adapter.deposit(10_000_000n, wallet)).rejects.toBeInstanceOf(PoolBusyError);
    await expect(adapter.deposit(10_000_000n, wallet)).rejects.toBeInstanceOf(PoolBusyError);
    await expect(adapter.deposit(10_000_000n, wallet)).resolves.toHaveProperty("txHash");
  });

  it("checks a transaction against the pool as it is when it is claimed, not when it started", async () => {
    const ADA = 1_000_000n;
    const initial = { ...SAMPLE_POOL, cardanoLovelace: 0n, outsideLovelace: 1_000n * ADA, shares: 1_000n * ADA, cauceOwedLovelace: 0n };
    const adapter = createMockPool({ initial, confirmAfterMs: 5, buildMs: 20 });
    const wallet = sampleWallet();
    const dep = await adapter.deposit(1_000n * ADA, wallet); // 1,000 shares; 1,000 ADA on Cardano
    await adapter.awaitConfirmation(dep.txHash);

    const a = await adapter.redeem(600n * ADA, wallet); // leaves 400 ADA on Cardano
    // B starts while A is pending, and A confirms while B is building. Against
    // the old state B fits; against the state it actually spends, it doesn't.
    const b = adapter.redeem(500n * ADA, wallet);
    await adapter.awaitConfirmation(a.txHash);
    await expect(b).rejects.toBeInstanceOf(PoolRuleError);
    expect((await adapter.getPool()).cardanoLovelace).toBe(400n * ADA);
  });

  it("has no explorer link for a sample transaction", async () => {
    expect(createMockPool().explorerUrl("ab".repeat(32))).toBeUndefined();
  });

  it("keeps each wallet's shares apart", async () => {
    const adapter = createMockPool({ confirmAfterMs: 0 });
    const a = sampleWallet("01".repeat(28));
    const b = sampleWallet("02".repeat(28));
    const { txHash } = await adapter.deposit(10_000_000n, a);
    await adapter.awaitConfirmation(txHash);
    expect(await adapter.getShares(a)).toBeGreaterThan(0n);
    expect(await adapter.getShares(b)).toBe(0n);
  });
});
