// The behaviour every PoolAdapter must have, as a reusable vitest suite. The
// mock runs it in mock.test.ts; the chain adapter should run it too, against a
// devnet (`just -f devnet/Justfile dev`), with a funded test wallet.
import { describe, expect, it } from "vitest";
import type { Cip30Api } from "../wallet/cip30";
import { PoolBusyError, PoolRuleError } from "./errors";
import { payoutForRedeem, poolValue, sharesForDeposit } from "./math";
import type { PoolAdapter } from "./types";

export interface ContractHarness {
  adapter: PoolAdapter;
  // A wallet with at least 1,000 ADA and no shares.
  wallet: Cip30Api;
  // Make the next submission lose the race for the pool UTxO, if the harness
  // can (the chain adapter's can spend the pool UTxO from a second wallet).
  makeBusy?: () => void | Promise<void>;
}

const ADA = 1_000_000n;

export function poolAdapterContract(name: string, setup: () => Promise<ContractHarness>) {
  describe(`PoolAdapter contract: ${name}`, () => {
    it("reads a launched pool", async () => {
      const { adapter } = await setup();
      const pool = await adapter.getPool();
      expect(pool.shares).toBeGreaterThan(0n);
      expect(pool.outsideLovelace).toBeGreaterThanOrEqual(0n);
      expect(pool.outsideLovelace).toBeLessThanOrEqual(pool.outsideCapLovelace);
      expect(poolValue(pool)).toBeGreaterThan(0n);
    });

    it("a confirmed deposit mints floor(d * S / V) shares and keeps V / S (INV-P3, INV-P5)", async () => {
      const { adapter, wallet } = await setup();
      const before = await adapter.getPool();
      const d = 250n * ADA;
      const expected = sharesForDeposit(before, d);

      const { txHash } = await adapter.deposit(d, wallet);
      expect(txHash).toMatch(/^[0-9a-f]{64}$/);
      await adapter.awaitConfirmation(txHash);

      const after = await adapter.getPool();
      expect(await adapter.getShares(wallet)).toBe(expected);
      expect(after.shares).toBe(before.shares + expected);
      expect(after.cardanoLovelace).toBe(before.cardanoLovelace + d);
      expect(after.outsideLovelace).toBe(before.outsideLovelace);
      // V'/S' >= V/S, compared without division
      expect(poolValue(after) * before.shares).toBeGreaterThanOrEqual(poolValue(before) * after.shares);
    });

    it("a confirmed redemption burns the shares and pays floor(m * V / S) (INV-P4)", async () => {
      const { adapter, wallet } = await setup();
      const { txHash: dep } = await adapter.deposit(100n * ADA, wallet);
      await adapter.awaitConfirmation(dep);
      const held = await adapter.getShares(wallet);
      const before = await adapter.getPool();
      const m = held / 2n;

      const { txHash } = await adapter.redeem(m, wallet);
      await adapter.awaitConfirmation(txHash);

      const after = await adapter.getPool();
      expect(await adapter.getShares(wallet)).toBe(held - m);
      expect(after.shares).toBe(before.shares - m);
      expect(after.cardanoLovelace).toBe(before.cardanoLovelace - payoutForRedeem(before, m));
    });

    it("rejects amounts that aren't positive", async () => {
      const { adapter, wallet } = await setup();
      await expect(adapter.deposit(0n, wallet)).rejects.toBeInstanceOf(PoolRuleError);
      await expect(adapter.redeem(0n, wallet)).rejects.toBeInstanceOf(PoolRuleError);
    });

    it("rejects a deposit too small to mint a share", async () => {
      const { adapter, wallet } = await setup();
      const pool = await adapter.getPool();
      if (poolValue(pool) <= pool.shares) return; // a share is worth <= 1 lovelace: every deposit mints
      await expect(adapter.deposit(1n, wallet)).rejects.toBeInstanceOf(PoolRuleError);
    });

    it("rejects redeeming more shares than the wallet holds", async () => {
      const { adapter, wallet } = await setup();
      await expect(adapter.redeem(1n, wallet)).rejects.toBeInstanceOf(PoolRuleError);
    });

    it("reports contention as PoolBusyError", async () => {
      const { adapter, wallet, makeBusy } = await setup();
      if (!makeBusy) return;
      await makeBusy();
      await expect(adapter.deposit(10n * ADA, wallet)).rejects.toBeInstanceOf(PoolBusyError);
    });

    it("doesn't count a transaction until it is confirmed", async () => {
      const { adapter, wallet } = await setup();
      const before = await adapter.getPool();
      const { txHash } = await adapter.deposit(10n * ADA, wallet);
      // Submitted but not confirmed: either unchanged, or already final. Never half.
      const mid = await adapter.getPool();
      expect([before.shares, before.shares + sharesForDeposit(before, 10n * ADA)]).toContain(mid.shares);
      await adapter.awaitConfirmation(txHash);
    });
  });
}
