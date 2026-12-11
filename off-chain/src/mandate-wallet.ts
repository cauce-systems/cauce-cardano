import { pointsDiscount } from "./points.js";
import {
  addressToData,
  type Credential,
  invokeWithdrawalScript,
  lovelaceSpendingLimitScript,
  lovelaceSpendingPeriodLimitScript,
  paymentStakingAllowListScript,
  type SpendingPeriodState,
  spendingPeriodStateToData,
  type WalletDatum,
  walletDatumToData,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";
import { validitySlackMs } from "./wait.js";
import {
  applyParamsToScript,
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr0,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";

import { bundledBlueprint, findValidator, LANGUAGE_VERSION, VALIDATOR_TITLES } from "./contract.js";

// The agent's mandate wallet (A-06, #14; spike #7): a ContractsLibrary smart
// wallet that holds the owner's money and lets the agent spend it only
//
//   - one purchase at a time below a per-purchase cap (`lovelace_spending_limit`),
//   - up to a cap per fixed 30-day period (`lovelace_spending_period_limit`),
//   - into allow-listed destinations (`payment_staking_allow_list`).
//
// The wallet reads its signer floor (the agent's key, 1 of 1) from a Settings
// instance of its own, separate from our Cauce Settings (#12). A lock pays the
// settlement script with an inline `Order` datum. The library's spend builder
// pays without a datum, so `lockOrderParts` composes the spend from the
// library's pieces (spec/settlement.md › Transactions › Lock (Order)).
//
// Everything here only encodes and composes parts, so it is safe in a browser.
// Launching a wallet and submitting a lock is Node-only
// (src/mandate-wallet-deploy.ts).

/** Asset name of the wallet NFT, hex of "mandate". */
export const MANDATE_TOKEN_NAME_HEX = "6d616e64617465";

/** One "month" of the period cap: 30 days in ms. */
export const PERIOD_30_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/** Smallest validity window a lock asks for, in ms. Closer to a period's end it waits. */
export const MIN_LOCK_WINDOW_MS = 30_000;

/** How far before now a lock's validity starts, in ms: nodes' tips lag the clock. */
export const LOCK_SLACK_MS = 10_000;

/**
 * How long a lock stays valid at most, in ms (it is cut at the period's end).
 * At least 60 s inside the devnet's 300 s horizon, like `SPEND_TTL_MS` in
 * settlement.ts (#65).
 */
export const LOCK_TTL_MS = 4 * 60 * 1000;

/**
 * Caps for the demo. Per purchase: the largest lock is a 50 ADA order
 * (`max_order_price`) plus 1% pool fee plus 1% Cauce fee = 51 ADA. Per 30-day
 * period: 250 ADA, about five maximal purchases.
 */
export const DEMO_CAPS = {
  perPurchaseMax: 51_000_000n,
  periodMax: 250_000_000n,
  periodMs: PERIOD_30_DAYS_MS,
} as const;

export type MandateCaps = {
  /** The most lovelace one spend may take out of the wallet (inclusive). */
  perPurchaseMax: bigint;
  /** The most lovelace all spends in one period may take out (inclusive). */
  periodMax: bigint;
  /**
   * Period length in ms. Periods are fixed `[k * periodMs, (k + 1) * periodMs)`
   * buckets of POSIX time: calendar months can't be expressed, so "monthly"
   * means 30 days.
   */
  periodMs: number;
};

/** The three spender scripts of one wallet, in the order the datum lists them. */
export type MandateScripts = {
  perPurchase: PlutusScript;
  period: PlutusScript;
  allowList: PlutusScript;
};

/** A key or script hash from an address's payment credential. */
export function paymentCredentialOf(address: string): Credential {
  const { pubKeyHash, scriptHash } = deserializeAddress(address);
  if (scriptHash) return { kind: "script", hash: scriptHash };
  if (pubKeyHash) return { kind: "key", hash: pubKeyHash };
  throw new Error(`No payment credential in ${address}`);
}

/** Whether an address's payment credential is a verification key. */
export function isKeyAddress(address: string): boolean {
  try {
    return paymentCredentialOf(address).kind === "key";
  } catch {
    return false;
  }
}

function checkCaps(caps: MandateCaps): void {
  if (caps.perPurchaseMax <= 0n) throw new Error("perPurchaseMax must be positive");
  if (caps.periodMax < caps.perPurchaseMax) {
    throw new Error("periodMax must be at least perPurchaseMax");
  }
  if (!Number.isSafeInteger(caps.periodMs) || caps.periodMs <= 0) {
    throw new Error("periodMs must be a positive whole number of ms");
  }
}

/**
 * The allow-list's payment credentials: the settlement script, then every
 * extra credential (the agent's key: its change comes back to it, and the list
 * checks every output; see #7). Duplicates count once.
 */
export function allowedPayments(settlementHash: string, extra: Credential[]): Credential[] {
  const list: Credential[] = [{ kind: "script", hash: settlementHash }];
  for (const c of extra) {
    if (!list.some((x) => x.kind === c.kind && x.hash === c.hash)) list.push(c);
  }
  return list;
}

/**
 * The spender scripts pinned to one wallet. `lovelace_spending_limit` is strict
 * (`outflow < bound`), so its bound is `perPurchaseMax + 1`.
 */
export function mandateScripts(options: {
  walletHash: string;
  caps: MandateCaps;
  settlementHash: string;
  extraAllowed: Credential[];
  walletTokenName?: string;
}): MandateScripts {
  checkCaps(options.caps);
  const wallet: Credential = { kind: "script", hash: options.walletHash };
  const walletTokenName = options.walletTokenName ?? MANDATE_TOKEN_NAME_HEX;
  return {
    perPurchase: lovelaceSpendingLimitScript({
      wallet,
      walletTokenName,
      bound: Number(options.caps.perPurchaseMax + 1n),
    }),
    period: lovelaceSpendingPeriodLimitScript({
      wallet,
      walletTokenName,
      interval: options.caps.periodMs,
      maxSpend: Number(options.caps.periodMax),
    }),
    allowList: paymentStakingAllowListScript({
      wallet,
      walletTokenName,
      allowedPayments: allowedPayments(options.settlementHash, options.extraAllowed),
      allowedStakings: [],
    }),
  };
}

export function scriptHashOf(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}

/** The scripts as a list, in datum order. */
export function scriptList(scripts: MandateScripts): PlutusScript[] {
  return [scripts.perPurchase, scripts.period, scripts.allowList];
}

/** The wallet datum for a period state. Stateless scripts carry the marker `0`. */
export function mandateDatum(scripts: MandateScripts, period: SpendingPeriodState): WalletDatum {
  return {
    spenders: [
      { scriptHash: scriptHashOf(scripts.perPurchase), data: 0 },
      { scriptHash: scriptHashOf(scripts.period), data: spendingPeriodStateToData(period) },
      { scriptHash: scriptHashOf(scripts.allowList), data: 0 },
    ],
    depositors: [],
  };
}

/** The datum a new wallet starts with: no period charged yet. */
export function initialMandateDatum(scripts: MandateScripts): WalletDatum {
  return mandateDatum(scripts, { period: 0, accSpend: 0 });
}

type JsonData = {
  constructor?: number | bigint;
  fields?: JsonData[];
  int?: number | bigint;
  bytes?: string;
  map?: { k: JsonData; v: JsonData }[];
};

/** Read the period state the wallet UTxO's inline datum holds for `periodHash`. */
export function readPeriodState(walletUtxo: UTxO, periodHash: string): SpendingPeriodState {
  if (!walletUtxo.output.plutusData) throw new Error("The wallet UTxO has no inline datum");
  const datum = deserializeDatum<JsonData>(walletUtxo.output.plutusData);
  const spenders = datum.fields?.[0]?.map;
  const entry = spenders?.find((e) => e.k.bytes === periodHash);
  const fields = entry?.v.fields;
  if (!fields || fields.length !== 2 || fields[0].int === undefined || fields[1].int === undefined) {
    throw new Error("The wallet datum has no period state for this period script");
  }
  return { period: Number(fields[0].int), accSpend: Number(fields[1].int) };
}

/** End (exclusive, POSIX ms) of the fixed period that contains `time`. */
export function periodEnd(time: number, periodMs: number): number {
  return (Math.floor(time / periodMs) + 1) * periodMs;
}

/**
 * The state after spending `spend` lovelace in a transaction whose validity
 * starts at `from`: the same period accumulates, a later one starts over. The
 * period script checks exactly this transition and the cap.
 */
export function nextPeriodState(
  current: SpendingPeriodState,
  from: number,
  periodMs: number,
  spend: bigint,
): SpendingPeriodState {
  const period = periodEnd(from, periodMs);
  if (period < current.period) throw new Error("The validity starts in a past period");
  const acc = period === current.period ? BigInt(current.accSpend) + spend : spend;
  return { period, accSpend: Number(acc) };
}

/** Lovelace already spent in the period containing `now`, and what is left. */
export function periodBudget(
  current: SpendingPeriodState,
  now: number,
  caps: MandateCaps,
): { spent: bigint; left: bigint } {
  const spent = periodEnd(now, caps.periodMs) === current.period ? BigInt(current.accSpend) : 0n;
  return { spent, left: caps.periodMax - spent };
}

/**
 * A validity window inside one period, or how long to wait. It starts
 * `slackMs` before `now`, because nodes check the start against their tip,
 * which lags the clock, and ends `LOCK_TTL_MS` later or at the period's end,
 * whichever is first. Near a period's edge a spend waits (#14): when fewer
 * than `MIN_LOCK_WINDOW_MS` remain, until the next period has run `slackMs`;
 * when the period started less than `slackMs` ago, until it has.
 */
export function lockWindow(
  now: number,
  periodMs: number,
  options: { slackMs?: number; ttlMs?: number; minWindowMs?: number } = {},
): { from: number; until: number } | { waitMs: number } {
  const slack = options.slackMs ?? validitySlackMs(LOCK_SLACK_MS);
  const ttl = options.ttlMs ?? LOCK_TTL_MS;
  const minWindow = options.minWindowMs ?? MIN_LOCK_WINDOW_MS;
  const end = periodEnd(now, periodMs);
  const start = end - periodMs;
  if (end - now < minWindow) return { waitMs: end - now + slack };
  if (now - start < slack) return { waitMs: start + slack - now };
  return { from: now - slack, until: Math.min(now + ttl, end) };
}

// ------------------------------------------------------------ settlement

/** Mirror of the Aiken `Order` of `SettlementDatum` (on-chain/lib/cauce/types.ak). */
export type OrderDatum = {
  /** Gets the refund. Must be a key address, never the wallet's (spec › Trust assumptions). */
  buyer: string;
  /** blake2b-256 of the off-chain order, hex, 32 bytes. */
  orderHash: string;
  /** What the relayer pays outside Cardano, in lovelace. */
  price: bigint;
  /** POSIX ms. Release before it, refund after it. */
  deadline: bigint;
};

/**
 * `SettlementDatum.Order` as Plutus data: `Constr 0 [buyer, order_hash, price,
 * deadline]`. Refuses a buyer that is not a key address: refunds and cancels
 * pay `buyer` with a `Payout` datum, and at a script (the mandate wallet
 * among them) that UTxO could never be spent.
 */
export function orderDatumToData(order: OrderDatum): Data {
  if (!isKeyAddress(order.buyer)) {
    throw new Error(
      "The order's buyer must be a key address: a refund to a script address " +
        "(such as the mandate wallet) could never be spent",
    );
  }
  if (!/^[0-9a-f]{64}$/.test(order.orderHash)) {
    throw new Error("order_hash must be 32 bytes of hex");
  }
  if (order.price <= 0n) throw new Error("The order's price must be positive");
  return mConStr0([addressToData(order.buyer), order.orderHash, order.price, order.deadline]);
}

/** `fee(x, bps) = ceil(x * bps / 10_000)`, as the validators compute it. */
export function feeOf(amount: bigint, bps: bigint): bigint {
  return (amount * bps + 9_999n) / 10_000n;
}

/**
 * The least lovelace an Order must lock: price plus both fees, less what
 * `points` put in the order take off Cauce's fee (spec › Lock (Order), › Points).
 */
export function orderLockLovelace(price: bigint, poolFeeBps: bigint, cauceFeeBps: bigint, points = 0n): bigint {
  const cauceFee = feeOf(price, cauceFeeBps);
  return price + feeOf(price, poolFeeBps) + cauceFee - pointsDiscount(points, cauceFee);
}

/** The settlement validator's parameters (spec/settlement.md › Parameters). */
export type SettlementParams = {
  settingsPolicy: string;
  relayer: string;
  /** bech32 pool script address. */
  poolAddress: string;
};

/**
 * The settlement script with its parameters applied, taken from the bundled
 * blueprint (golden rule 1). Returns null when no blueprint was bundled, so
 * callers can say "build the on-chain component first" instead of crashing.
 */
export function settlementScript(params: SettlementParams): PlutusScript | null {
  if (bundledBlueprint === null) return null;
  const code = findValidator(bundledBlueprint, VALIDATOR_TITLES.settlement);
  return {
    code: applyParamsToScript(
      code,
      [params.settingsPolicy, params.relayer, addressToData(params.poolAddress)],
      "Mesh",
    ),
    version: LANGUAGE_VERSION,
  };
}

/** The settlement address (no stake credential) for a script hash. */
export function settlementAddress(settlementHash: string, networkId: 0 | 1): string {
  return serializeAddressObj(scriptAddress(settlementHash), networkId);
}

// ------------------------------------------------------------ spend

export type MandateSpendParams = {
  walletScript: PlutusScript;
  walletUtxo: UTxO;
  /** The wallet's own Settings UTxO (its `WalletConfig`), read by reference. */
  walletSettingsUtxo: UTxO;
  scripts: MandateScripts;
  caps: MandateCaps;
  /** The agent's key hash: the wallet's 1-of-1 member, signs the spend. */
  agentKeyHash: string;
  /** Where the money goes, how much, and the inline datum it carries, if any. */
  payout: { address: string; lovelace: bigint; datum?: Data };
  /** Validity window inside one period (see `lockWindow`). */
  from: number;
  until: number;
};

export function lovelaceOf(utxo: UTxO): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

/**
 * Lovelace that must stay in the wallet UTxO: its NFT and a datum listing
 * three scripts need about 1.52 ADA at today's parameters, so 2 ADA leaves a
 * margin. That much of the owner's fund can't be spent by the agent; the
 * owner gets it back when closing the wallet.
 */
export const WALLET_MIN_LOVELACE = 2_000_000n;

/** The wallet NFT's unit: the wallet script hash (= its policy) and the token name. */
export function walletNftUnit(walletUtxo: UTxO): string {
  const policy = deserializeAddress(walletUtxo.output.address).scriptHash;
  const unit = policy + MANDATE_TOKEN_NAME_HEX;
  if (!walletUtxo.output.amount.some((a) => a.unit === unit && a.quantity === "1")) {
    throw new Error("The wallet UTxO doesn't hold the wallet NFT");
  }
  return unit;
}

/**
 * The continuation a spend writes: the wallet's lovelace minus the payout, the
 * NFT, and the datum with the new period state. Every other token in the
 * wallet (anyone can deposit tokens: the wallet has no depositor scripts) is
 * left out, so the builder returns it to the agent's change: junk deposited
 * into the wallet can't grow every later lock past the size limit.
 */
export function continuationOf(p: MandateSpendParams): {
  lovelace: bigint;
  nftUnit: string;
  period: SpendingPeriodState;
  datum: Data;
} {
  const current = readPeriodState(p.walletUtxo, scriptHashOf(p.scripts.period));
  const period = nextPeriodState(current, p.from, p.caps.periodMs, p.payout.lovelace);
  return {
    lovelace: lovelaceOf(p.walletUtxo) - p.payout.lovelace,
    nftUnit: walletNftUnit(p.walletUtxo),
    period,
    datum: walletDatumToData(mandateDatum(p.scripts, period)),
  };
}

/**
 * One spend from the wallet, without off-chain guards: the chain decides. The
 * same parts as the library's `walletSpendParts`, except that the payout may
 * carry an inline datum and other tokens go to the agent's change: the
 * agent's signature, a withdraw-0 for each spender script, the validity
 * window, the wallet input, its Settings by reference, the payout, and the
 * continuation (see `continuationOf`).
 *
 * Fees and collateral come from the payer (the agent), whose change returns to
 * its own address: that address's payment credential must be allow-listed (#7).
 * Lock orders with `lockOrderParts`; this is exported so tests can show the
 * scripts refusing what its guards stop earlier.
 */
export function mandateSpendParts(p: MandateSpendParams): PartEntry[] {
  const next = continuationOf(p);
  const datum = p.payout.datum;
  return [
    guard.pubKey({ keyHash: p.agentKeyHash }),
    scriptList(p.scripts).map(invokeWithdrawalScript),
    validity({ from: p.from, until: p.until }),
    spend.plutus({
      utxo: p.walletUtxo,
      script: p.walletScript,
      redeemer: { data: walletSpendRedeemer() },
    }),
    referenceInput({ utxo: p.walletSettingsUtxo }),
    datum === undefined
      ? output({ address: p.payout.address, value: { lovelace: p.payout.lovelace } })
      : output({
          address: p.payout.address,
          value: { lovelace: p.payout.lovelace },
          datum: { type: "inline", data: datum },
        }),
    output({
      address: p.walletUtxo.output.address,
      value: { lovelace: next.lovelace, [next.nftUnit]: 1n },
      datum: { type: "inline", data: next.datum },
    }),
  ];
}

// ------------------------------------------------------------ lock

/**
 * What the wallet's scripts, the ledger or the relayer would refuse about a
 * spend of `lovelace`, checked before anything is built: a non-positive amount,
 * one over the per-purchase cap or over what is left of the period cap, a
 * window that crosses a period boundary, and a spend that would leave less than
 * `WALLET_MIN_LOVELACE` in the wallet. Shared by every spend from the wallet.
 */
export function checkMandateSpend(p: Omit<MandateSpendParams, "payout">, lovelace: bigint): void {
  if (lovelace <= 0n) throw new Error("Lock a positive amount");
  if (lovelace > p.caps.perPurchaseMax) {
    throw new Error(`The lock exceeds the per-purchase cap of ${p.caps.perPurchaseMax} lovelace`);
  }
  if (p.from >= p.until || periodEnd(p.from, p.caps.periodMs) < p.until) {
    throw new Error("The validity window must sit inside one period");
  }
  const spendable = lovelaceOf(p.walletUtxo) - WALLET_MIN_LOVELACE;
  if (lovelace > spendable) {
    throw new Error(
      `The wallet can't cover the lock: it can spend ${spendable < 0n ? 0n : spendable} lovelace ` +
        `and must keep ${WALLET_MIN_LOVELACE}`,
    );
  }
  const current = readPeriodState(p.walletUtxo, scriptHashOf(p.scripts.period));
  const { left } = periodBudget(current, p.from, p.caps);
  if (lovelace > left) {
    throw new Error(`The lock exceeds what is left of the period cap (${left} lovelace)`);
  }
}

export type LockOrderParams = Omit<MandateSpendParams, "payout"> & {
  settlementAddress: string;
  order: OrderDatum;
  /** Lovelace to lock: price plus both fees, at least. */
  lovelace: bigint;
};

/**
 * Lock an order from the wallet: pay `lovelace` into the settlement script
 * with an inline `Order` datum (spec/settlement.md › Lock (Order)). Refuses,
 * before anything is built, what the wallet's scripts, the ledger or the
 * relayer would refuse later: a buyer that is not a key address (the wallet
 * included), an amount over the per-purchase cap or over what is left of the
 * period cap, a window that crosses a period boundary, and a lock that would
 * leave less than `WALLET_MIN_LOVELACE` in the wallet.
 */
export function lockOrderParts(p: LockOrderParams): PartEntry[] {
  checkMandateSpend(p, p.lovelace);
  return mandateSpendParts({
    ...p,
    payout: { address: p.settlementAddress, lovelace: p.lovelace, datum: orderDatumToData(p.order) },
  });
}
