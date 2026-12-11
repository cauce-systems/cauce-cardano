// The pool as the dashboard sees it. Screens talk only to `PoolAdapter`; the
// mock (mock.ts) and, later, the chain adapter that calls the off-chain/
// library (D-02) both implement it. See README.md in this folder.
//
// Units, everywhere in this folder:
//   - amounts of the pool asset are lovelace (bigint). If K-02 (#6) makes the
//     pool asset a stablecoin, these become that token's base units.
//   - shares are the share token's base units (bigint). The dashboard shows
//     them with 6 decimals, like ADA, so one displayed share is 1,000,000
//     base units (SHARE_DECIMALS in amounts.ts).
// Never `number`: lovelace overflows Number.MAX_SAFE_INTEGER at ~9 billion ADA,
// and share math must round exactly as the validator does.

import type { Cip30Api } from "../wallet/cip30";

export interface PoolState {
  // "sample": invented numbers from the mock. "chain": read from the pool UTxO,
  // after checking its address and datum (spec/pool.md › Trust assumptions).
  source: "sample" | "chain";
  // B: the pool asset in the pool UTxO. Cauce's held fees (below) are part of
  // it. Payouts waiting at the pool address are not: only a relayer Rebalance
  // collects them, and until then their price is still counted in O.
  cardanoLovelace: bigint;
  // O: `outside` in the pool datum, the relayer's balance on Base as last
  // reported. Counted in the share price, not redeemable until brought back.
  outsideLovelace: bigint;
  // `outside_cap` from Settings.
  outsideCapLovelace: bigint;
  // S: `shares` in the pool datum, the total in circulation.
  shares: bigint;
  // F: `cauce_owed` in the pool datum, Cauce's fees held in the pool UTxO for
  // the treasury. Not the shareholders': V = B + O - F (spec/pool.md, INV-P11).
  cauceOwedLovelace: bigint;
  // Payouts waiting at the pool address for the relayer to collect (released
  // orders, closed tabs), when the adapter reads them. Informational: they
  // enter B, and leave O, only when a Rebalance collects them.
  payoutsLovelace?: bigint;
  // Pool fees earned since launch, when the adapter can tell. Not in the
  // datum: the chain adapter would sum release payouts, or leave it undefined.
  feesEarnedLovelace?: bigint;
}

// What one wallet holds in the pool. Computed by positionOf() in math.ts from
// the pool state and the wallet's share balance.
export interface Position {
  shares: bigint;
  // floor(shares * V / S): what the shares are worth.
  valueLovelace: bigint;
  // What a redemption could pay right now: capped by what the pool can pay on
  // Cardano (B less Cauce's fees and the pool UTxO's minimum, payableLovelace),
  // since redemptions are paid on Cardano only.
  redeemableNowLovelace: bigint;
}

// A transaction the wallet signed and the adapter submitted.
export interface Submitted {
  txHash: string;
}

export interface PoolAdapter {
  // The pool's current state. Throws if the pool can't be read.
  getPool(): Promise<PoolState>;

  // Share tokens held by this wallet (base units). 0n when none.
  getShares(wallet: Cip30Api): Promise<bigint>;

  // Deposit `lovelace` of the pool asset for floor(d * S / V) shares.
  // Builds the transaction against the latest pool UTxO, asks the wallet to
  // sign it and submits it. Resolves once submitted, not confirmed.
  // Throws:
  //   PoolBusyError    the pool UTxO was spent first (contention). The caller
  //                    retries once with fresh state (withContentionRetry).
  //   PoolRuleError    the validator would reject it (mints 0 shares, V == 0).
  //   WalletError      the person declined, or the wallet failed.
  deposit(lovelace: bigint, wallet: Cip30Api): Promise<Submitted>;

  // Burn `shares` for floor(m * V / S) of the pool asset, paid on Cardano.
  // Same lifecycle and errors as deposit. PoolRuleError also covers: more
  // shares than the wallet holds, the last share in circulation, a payout
  // larger than what the pool can pay on Cardano (payableLovelace).
  redeem(shares: bigint, wallet: Cip30Api): Promise<Submitted>;

  // Resolves when the transaction is on chain (the numbers can be refetched).
  // Rejects if it never lands (rolled back or expired).
  awaitConfirmation(txHash: string): Promise<void>;

  // Where a person can look the transaction up, or undefined (devnet, sample).
  explorerUrl(txHash: string): string | undefined;
}
