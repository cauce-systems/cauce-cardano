// The behaviour every ProvidersAdapter must have, as a reusable vitest suite.
// The mock runs it in mock.test.ts; the real adapter should run it too, against
// a devnet with the gateway (#21) serving a few paid calls.
//
// Each check is a rule of spec/settlement.md (prepaid tabs) or of the gateway
// (#21), so numbers that pass it are numbers the chain could have produced.
//
// It compares several reads with each other, so run it against a gateway
// that isn't serving calls meanwhile (a devnet with a few calls made in setup).
import { describe, expect, it } from "vitest";
import { ProviderNotFoundError } from "./errors";
import { claimSplit, tabKey, totals } from "./math";
import { EXPIRING_SOON_MS, RECENT_LIMIT, type ProviderDetail, type ProvidersAdapter } from "./types";

const HASH = /^[0-9a-f]{64}$/;

const newestFirst = (xs: readonly { at: number }[]) => xs.every((x, i) => i === 0 || xs[i - 1]!.at >= x.at);

export function providersAdapterContract(name: string, setup: () => Promise<ProvidersAdapter>) {
  describe(`ProvidersAdapter contract: ${name}`, () => {
    async function everyDetail(): Promise<{ adapter: ProvidersAdapter; details: ProviderDetail[] }> {
      const adapter = await setup();
      const report = await adapter.listProviders();
      const details = await Promise.all(report.providers.map((p) => adapter.getProvider(p.id)));
      return { adapter, details };
    }

    it("lists providers with unique ids and a Settings fee in range", async () => {
      const report = await (await setup()).listProviders();
      expect(report.providers.length).toBeGreaterThan(0);
      expect(new Set(report.providers.map((p) => p.id)).size).toBe(report.providers.length);
      expect(report.cauceFeeBps).toBeGreaterThanOrEqual(0);
      expect(report.cauceFeeBps).toBeLessThanOrEqual(10_000);
      expect(report.asOf).toBeGreaterThan(0);
    });

    it("a provider's detail matches its summary", async () => {
      const adapter = await setup();
      const { providers } = await adapter.listProviders();
      for (const summary of providers) {
        const { asOf, tabs, recentCalls, claims, callsPerDay, ...rest } = await adapter.getProvider(summary.id);
        expect(rest).toEqual(summary);
      }
    });

    it("throws ProviderNotFoundError for an unknown id", async () => {
      const adapter = await setup();
      await expect(adapter.getProvider("no-such-provider")).rejects.toBeInstanceOf(ProviderNotFoundError);
    });

    it("earned is the newest vouchers, claimed the tabs' `claimed`; the rest is unclaimed, or lapsed once a tab expires", async () => {
      const { details } = await everyDetail();
      for (const p of details) {
        const sum = (ts: typeof p.tabs, f: (t: (typeof p.tabs)[number]) => bigint) => ts.reduce((s, t) => s + f(t), 0n);
        const owed = (t: (typeof p.tabs)[number]) => t.voucherLovelace - t.claimedLovelace;
        expect(p.earnedLovelace).toBe(sum(p.tabs, (t) => t.voucherLovelace));
        expect(p.claimedLovelace).toBe(sum(p.tabs, (t) => t.claimedLovelace));
        expect(p.unclaimedLovelace).toBe(sum(p.tabs.filter((t) => t.expiry > p.asOf), owed));
        expect(p.lapsedLovelace).toBe(sum(p.tabs.filter((t) => t.expiry <= p.asOf), owed));
        expect(p.earnedLovelace).toBe(p.claimedLovelace + p.unclaimedLovelace + p.lapsedLovelace);
      }
    });

    it("calls and claims happen only before their tab expires (Claim rule 1)", async () => {
      const { details } = await everyDetail();
      for (const p of details) {
        const expiry = new Map(p.tabs.map((t) => [tabKey(t.ref), t.expiry]));
        for (const x of [...p.recentCalls, ...p.claims]) {
          expect(x.at).toBeLessThan(expiry.get(tabKey(x.tab))!);
          expect(x.at).toBeLessThanOrEqual(p.asOf);
        }
      }
    });

    it("a tab never owes more than it can pay: voucher - claimed <= claimable (Claim rule 4)", async () => {
      const { details } = await everyDetail();
      for (const t of details.flatMap((p) => p.tabs)) {
        expect(t.claimedLovelace).toBeGreaterThanOrEqual(0n);
        expect(t.voucherLovelace).toBeGreaterThanOrEqual(t.claimedLovelace);
        expect(t.voucherLovelace - t.claimedLovelace).toBeLessThanOrEqual(t.claimableLovelace);
        expect(t.ref.txHash).toMatch(HASH);
      }
    });

    it("every claim splits delta exactly: the fee in force, rounded up, to Cauce, the rest to the provider (INV-8)", async () => {
      const { details } = await everyDetail();
      for (const p of details) {
        for (const c of p.claims) {
          expect(c.txHash).toMatch(HASH);
          expect(c.amountLovelace).toBeGreaterThan(0n);
          expect(c.cauceFeeBps).toBeGreaterThanOrEqual(0);
          expect(c.cauceFeeBps).toBeLessThanOrEqual(10_000);
          const { cauceFee, payee } = claimSplit(c.amountLovelace, c.cauceFeeBps);
          expect(c.cauceFeeLovelace).toBe(cauceFee);
          expect(c.payeeLovelace).toBe(payee);
        }
        const fees = p.claims.reduce((s, c) => s + c.cauceFeeLovelace, 0n);
        expect(p.receivedLovelace).toBe(p.claimedLovelace - fees);
      }
    });

    it("claims on a tab are a chain of newer vouchers ending at its `claimed` (INV-6)", async () => {
      const { details } = await everyDetail();
      for (const p of details) {
        expect(newestFirst(p.claims)).toBe(true);
        for (const tab of p.tabs) {
          const chain = p.claims.filter((c) => tabKey(c.tab) === tabKey(tab.ref)).reverse(); // oldest first
          let claimed = 0n;
          for (const c of chain) {
            expect(c.voucherLovelace).toBe(claimed + c.amountLovelace);
            claimed = c.voucherLovelace;
          }
          expect(claimed).toBe(tab.claimedLovelace);
        }
        // and no claim names a tab that isn't the provider's
        const keys = new Set(p.tabs.map((t) => tabKey(t.ref)));
        expect(p.claims.every((c) => keys.has(tabKey(c.tab)))).toBe(true);
      }
    });

    it("recent calls are newest first, capped, and each raises its tab's voucher by its price", async () => {
      const { details } = await everyDetail();
      for (const p of details) {
        expect(p.recentCalls.length).toBeLessThanOrEqual(Math.min(RECENT_LIMIT, p.paidCalls));
        expect(newestFirst(p.recentCalls)).toBe(true);
        expect(p.lastCallAt).toBe(p.recentCalls[0]?.at);
        const tabs = new Map(p.tabs.map((t) => [tabKey(t.ref), t]));
        const seen = new Set<string>();
        for (const call of p.recentCalls) {
          expect(call.priceLovelace).toBeGreaterThan(0n);
          const tab = tabs.get(tabKey(call.tab));
          expect(tab).toBeDefined();
          // the newest call on a tab carries the tab's newest voucher
          if (!seen.has(tabKey(call.tab))) expect(call.voucherLovelace).toBe(tab!.voucherLovelace);
          seen.add(tabKey(call.tab));
        }
        for (const key of seen) {
          const chain = p.recentCalls.filter((c) => tabKey(c.tab) === key); // newest first
          for (let i = 1; i < chain.length; i++)
            expect(chain[i - 1]!.voucherLovelace).toBe(chain[i]!.voucherLovelace + chain[i - 1]!.priceLovelace);
        }
      }
    });

    it("counts open tabs and the unclaimed balance about to expire", async () => {
      const { details } = await everyDetail();
      for (const { asOf, ...p } of details) {
        expect(p.openTabs).toBe(p.tabs.filter((t) => t.expiry > asOf).length);
        const expiring = p.tabs
          .filter((t) => t.expiry > asOf && t.expiry <= asOf + EXPIRING_SOON_MS)
          .reduce((s, t) => s + t.voucherLovelace - t.claimedLovelace, 0n);
        expect(p.expiringLovelace).toBe(expiring);
      }
    });

    it("calls per day cover the last 7 days and never exceed the total", async () => {
      const { details } = await everyDetail();
      for (const p of details) {
        expect(p.callsPerDay).toHaveLength(7);
        expect(p.callsPerDay.reduce((s, d) => s + d.calls, 0)).toBeLessThanOrEqual(p.paidCalls);
      }
    });

    it("the totals add up across providers", async () => {
      const { providers } = await (await setup()).listProviders();
      const t = totals(providers);
      expect(t.earnedLovelace).toBe(t.claimedLovelace + t.unclaimedLovelace + t.lapsedLovelace);
      expect(t.receivedLovelace).toBeLessThanOrEqual(t.claimedLovelace);
    });
  });
}
