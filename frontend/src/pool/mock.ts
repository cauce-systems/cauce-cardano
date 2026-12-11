// A PoolAdapter with invented numbers, for building the screen before the pool
// validator (#11) and its transactions (#20) exist. It follows the share math
// and the rules of spec/pool.md, so the screen behaves as it will on chain.
// Its state lives in memory and resets on reload.
import type { Cip30Api } from "../wallet/cip30";
import { formatAda } from "./amounts";
import { PoolBusyError, PoolRuleError } from "./errors";
import { payableLovelace, payoutForRedeem, poolValue, sharesForDeposit } from "./math";
import type { PoolAdapter, PoolState, Submitted } from "./types";

const ADA = 1_000_000n;

export const SAMPLE_POOL: PoolState = {
  source: "sample",
  cardanoLovelace: 38_400n * ADA,
  outsideLovelace: 9_600n * ADA,
  outsideCapLovelace: 15_000n * ADA,
  shares: 46_000n * ADA,
  cauceOwedLovelace: 120n * ADA,
  feesEarnedLovelace: 2_000n * ADA,
};

export interface MockPool extends PoolAdapter {
  // The next `n` submissions lose the race for the pool UTxO.
  simulateBusy(n: number): void;
}

function randomHash(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createMockPool({
  initial = SAMPLE_POOL,
  // How long a sample transaction takes to "confirm". Preprod takes ~20 s.
  confirmAfterMs = 6000,
  // How long building and signing take, so the button's spinner shows.
  buildMs = 0,
  busy = 0,
}: { initial?: PoolState; confirmAfterMs?: number; buildMs?: number; busy?: number } = {}): MockPool {
  let pool = { ...initial };
  const holdings = new Map<string, bigint>();
  const pending = new Map<string, Promise<void>>();
  let busyLeft = busy;

  const owner = (wallet: Cip30Api) => wallet.getChangeAddress();

  // Like the chain: one pool UTxO, so a second transaction while one is in
  // flight (or one someone else won) is rejected as contention.
  const build = () => new Promise((resolve) => setTimeout(resolve, buildMs));

  // Synchronous, right before settle(): no await between the rule checks,
  // the amounts and the pool claim, so they all see the same pool state.
  function claimPool() {
    if (busyLeft > 0) {
      busyLeft--;
      throw new PoolBusyError();
    }
    if (pending.size > 0) throw new PoolBusyError();
  }

  function settle(apply: () => void): Submitted {
    const txHash = randomHash();
    const done = new Promise<void>((resolve) =>
      setTimeout(() => {
        apply();
        pending.delete(txHash);
        resolve();
      }, confirmAfterMs),
    );
    pending.set(txHash, done);
    return { txHash };
  }

  return {
    async getPool() {
      return { ...pool };
    },

    async getShares(wallet) {
      return holdings.get(await owner(wallet)) ?? 0n;
    },

    async deposit(lovelace, wallet) {
      const who = await owner(wallet);
      await build();
      if (lovelace <= 0n) throw new PoolRuleError("Enter more than 0 ADA.");
      if (poolValue(pool) <= 0n) throw new PoolRuleError("The pool has no value left, so it can't take deposits.");
      const minted = sharesForDeposit(pool, lovelace);
      if (minted <= 0n) throw new PoolRuleError("This deposit is too small to mint a share. Deposit more.");
      claimPool();
      return settle(() => {
        pool = { ...pool, cardanoLovelace: pool.cardanoLovelace + lovelace, shares: pool.shares + minted };
        holdings.set(who, (holdings.get(who) ?? 0n) + minted);
      });
    },

    async redeem(shares, wallet) {
      const who = await owner(wallet);
      await build();
      if (shares <= 0n) throw new PoolRuleError("Enter more than 0 shares.");
      const held = holdings.get(who) ?? 0n;
      if (shares > held) throw new PoolRuleError("You don't hold that many shares.");
      if (shares >= pool.shares) throw new PoolRuleError("The last share in the pool can't be redeemed.");
      const paid = payoutForRedeem(pool, shares);
      if (paid > payableLovelace(pool))
        throw new PoolRuleError(
          `Only ${formatAda(payableLovelace(pool))} can be paid on Cardano right now. Redeem fewer shares, or wait for the relayer to bring money back.`,
        );
      claimPool();
      return settle(() => {
        pool = { ...pool, cardanoLovelace: pool.cardanoLovelace - paid, shares: pool.shares - shares };
        holdings.set(who, (holdings.get(who) ?? 0n) - shares);
      });
    },

    async awaitConfirmation(txHash) {
      await pending.get(txHash);
    },

    explorerUrl() {
      return undefined;
    },

    simulateBusy(n) {
      busyLeft = n;
    },
  };
}
