import { describe, expect, it } from "vitest";
import { sampleWallet } from "../wallet/sampleWallet";
import { poolAdapterContract } from "./adapterContract";
import { PoolBusyError } from "./errors";
import { createMockPool } from "./mock";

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
