import { describe, expect, it } from "vitest";
import { providersAdapterContract } from "./adapterContract";
import { createMockProviders } from "./mock";

const NOW = Date.UTC(2026, 11, 10, 15, 0);

providersAdapterContract("mock", async () => createMockProviders({ now: NOW }));

describe("mock providers", () => {
  it("says its numbers are sample data", async () => {
    expect((await createMockProviders({ now: NOW }).listProviders()).source).toBe("sample");
  });

  it("is the same on every load, so the demo is repeatable", async () => {
    const a = await createMockProviders({ now: NOW }).getProvider("weather");
    const b = await createMockProviders({ now: NOW }).getProvider("weather");
    expect(a).toEqual(b);
  });

  it("has earnings both claimed and waiting, and a provider with no calls yet", async () => {
    const { providers } = await createMockProviders({ now: NOW }).listProviders();
    expect(providers.some((p) => p.claimedLovelace > 0n && p.unclaimedLovelace > 0n)).toBe(true);
    expect(providers.some((p) => p.paidCalls === 0)).toBe(true);
    expect(providers.some((p) => p.expiringLovelace > 0n)).toBe(true);
    expect(providers.some((p) => p.lapsedLovelace > 0n)).toBe(true);
  });

  it("claims in batches of at least 100 ADA, so Cauce's 1% clears the min-UTxO (#21)", async () => {
    const adapter = createMockProviders({ now: NOW });
    const { providers } = await adapter.listProviders();
    for (const p of providers) {
      for (const c of (await adapter.getProvider(p.id)).claims) expect(c.amountLovelace).toBeGreaterThanOrEqual(100_000_000n);
    }
  });

  it("without a fixed clock, every read is as of now", async () => {
    const adapter = createMockProviders();
    const before = Date.now();
    expect((await adapter.listProviders()).asOf).toBeGreaterThanOrEqual(before);
    expect((await adapter.getProvider("llm")).asOf).toBeGreaterThanOrEqual(before);
  });

  it("has no explorer link for a sample transaction", () => {
    expect(createMockProviders({ now: NOW }).explorerUrl("ab".repeat(32))).toBeUndefined();
  });
});
