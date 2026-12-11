// API providers as the dashboard sees them. Screens talk only to
// `ProvidersAdapter`; the mock (mock.ts) and, later, the adapter that reads the
// API gateway (#21) and the settlement contract both implement it. See
// README.md in this folder.
//
// Where the numbers come from (spec/settlement.md, prepaid tabs):
//   - An agent's owner opens a Tab for one payee (the provider) and prepays it.
//   - Every paid call, the agent signs a voucher for a growing cumulative
//     amount. The gateway keeps only the newest voucher per tab (#21).
//   - The gateway claims in batches: `Claim { amount }` pays the difference
//     since the last claim, 99% to the provider and 1% (cauce_fee_bps) to Cauce.
//
// So, per tab:  earned   = the newest voucher's cumulative amount (off-chain)
//               claimed  = the tab datum's `claimed` (on-chain)
//               unclaimed = earned - claimed, waiting for the next claim.
//
// Units: amounts of the pool asset in lovelace (bigint), never `number`. If
// K-02 (#6) makes the pool asset a stablecoin, these become its base units.

// A tab's id: the output reference its open transaction spent (`tab_id`).
export interface TabRef {
  txHash: string;
  index: number;
}

export interface ProviderSummary {
  // Stable id for the screen (the gateway's provider id).
  id: string;
  name: string;
  // What the gateway sells, e.g. "api.weather.example/v1".
  endpoint: string;
  // The tab datum's `payee`, bech32. Where 99% of every claim goes.
  payee: string;
  // Calls the gateway served and was paid for with a voucher, all time.
  paidCalls: number;
  // Sum over this provider's tabs of the newest voucher's amount.
  earnedLovelace: bigint;
  // Sum over its tabs of `claimed`: what has left the tabs in claims, before
  // Cauce's fee.
  claimedLovelace: bigint;
  // What the provider actually received: claimed minus Cauce's fees.
  receivedLovelace: bigint;
  // earned - claimed on tabs that can still be claimed (not expired).
  unclaimedLovelace: bigint;
  // earned - claimed on expired tabs: lost to the provider, the owner takes it
  // back with Close (spec/settlement.md › Close). earned = claimed + unclaimed + lapsed.
  lapsedLovelace: bigint;
  // Unclaimed on tabs that expire within EXPIRING_SOON_MS of `asOf`. Lost to
  // the provider if not claimed in time (spec/settlement.md › Trust assumptions).
  expiringLovelace: bigint;
  // Tabs that can still be claimed (not expired).
  openTabs: number;
  // POSIX ms of the newest paid call, undefined when there is none.
  lastCallAt?: number;
}

export interface Tab {
  ref: TabRef;
  // The tab datum's `owner`, bech32: the agent's mandate wallet.
  owner: string;
  // The newest voucher the gateway holds for this tab (cumulative).
  voucherLovelace: bigint;
  // The datum's `claimed`.
  claimedLovelace: bigint;
  // What the tab UTxO can still pay: v_in - tab_reserve - fees. The gateway serves a call
  // only while voucher - claimed stays within it.
  claimableLovelace: bigint;
  // POSIX ms. Claims only before it.
  expiry: number;
}

// One call the gateway served against a voucher.
export interface PaidCall {
  id: string;
  at: number;
  tab: TabRef;
  // The path called, under the provider's endpoint.
  resource: string;
  priceLovelace: bigint;
  // The voucher's cumulative amount after this call.
  voucherLovelace: bigint;
}

// One `Claim` transaction on a tab.
export interface Claim {
  txHash: string;
  at: number;
  tab: TabRef;
  // The voucher amount claimed up to (the new `claimed`).
  voucherLovelace: bigint;
  // delta = voucher - previous claimed.
  amountLovelace: bigint;
  // `cauce_fee_bps` in force when the claim was validated (Settings can change).
  cauceFeeBps: number;
  // fee(delta, cauceFeeBps), rounded up.
  cauceFeeLovelace: bigint;
  // delta - Cauce's fee.
  payeeLovelace: bigint;
}

export interface ProviderDetail extends ProviderSummary {
  // POSIX ms this detail is as of (its times count from here).
  asOf: number;
  tabs: Tab[];
  // Newest first, at most RECENT_LIMIT.
  recentCalls: PaidCall[];
  // Newest first, all of them.
  claims: Claim[];
  // Paid calls per day for the last 7 days, oldest first; the last is today.
  callsPerDay: { day: string; calls: number }[];
}

export interface ProvidersReport {
  // "sample": invented numbers from the mock. "chain": gateway records checked
  // against the settlement contract.
  source: "sample" | "chain";
  // POSIX ms the numbers are as of.
  asOf: number;
  // `cauce_fee_bps` from Settings, today.
  cauceFeeBps: number;
  providers: ProviderSummary[];
}

export interface ProvidersAdapter {
  // Every provider the gateway sells for, with its totals. Throws if the
  // gateway or the chain can't be read.
  listProviders(): Promise<ProvidersReport>;

  // One provider's tabs, recent calls and claims.
  // Throws ProviderNotFoundError for an unknown id.
  getProvider(id: string): Promise<ProviderDetail>;

  // Where a person can look a claim transaction up, or undefined (devnet, sample).
  explorerUrl(txHash: string): string | undefined;
}

export const RECENT_LIMIT = 20;
export const EXPIRING_SOON_MS = 24 * 60 * 60 * 1000;
