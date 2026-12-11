import {
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr,
  mConStr0,
  mConStr1,
  mConStr2,
  mint,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  serializeAddressObj,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";

import { validitySlackMs } from "./wait.js";
import {
  checkMandateSpend,
  feeOf,
  isKeyAddress,
  lovelaceOf,
  type MandateSpendParams,
  mandateSpendParts,
  type OrderDatum,
  orderDatumToData,
} from "./mandate-wallet.js";
import { earnedPoints, POINTS_OUTPUT_LOVELACE, POINTS_TOKEN_NAME_HEX, pointsDiscount, pointsIn, pointsUnit, usefulPoints } from "./points.js";
import { type CauceSettings } from "./settings.js";
import { addressToData, type TabId, voucherMessage } from "./voucher.js";

// The settlement contract's transactions (spec/settlement.md › Transactions),
// as MeshJS 2 parts: Lock and Open pay into the script, Release, Refund,
// Cancel, Claim and Close spend from it. Each `*Parts` function checks, before
// anything is built, what the validator would refuse, so a caller gets a
// readable reason instead of a script failure. Encoding only, safe in a
// browser; submitting is in src/cauce-deploy.ts (Node).

/** Lovelace a tab always keeps for its owner (`tab_reserve`). */
export const TAB_RESERVE = 3_000_000n;

/** The least lovelace a payout output carries (`fee_envelope`). */
export const FEE_ENVELOPE = 1_500_000n;

/**
 * How long a settlement spend stays valid at most, in ms. Release and Claim
 * are also cut at the order's deadline or the tab's expiry.
 *
 * 4 minutes keeps the upper bound inside Yaci's devnet horizon: with k = 100,
 * f = 1 and 1 s slots it knows slot times only 3k/f = 300 s past its tip, and
 * its built-in node (yano) rejects a later bound with PastHorizon (#65).
 * The horizon counts from the tip, which lags the clock, so keep at least
 * 60 s of margin: don't raise this above 240 s. Preprod's horizon is 36 h, and 4 minutes is still ample to land a
 * transaction.
 */
export const SPEND_TTL_MS = 4 * 60 * 1000;

/** How far before now a validity window starts, in ms: nodes' tips lag the clock. */
export const SPEND_SLACK_MS = 10_000;

// ------------------------------------------------------------ data

/** An output reference as Plutus data: `Constr 0 [tx_hash, index]`. */
export function outRefToData(ref: TabId): Data {
  return mConStr0([ref.txHash, BigInt(ref.outputIndex)]);
}

/** The tag on every output a settlement transaction pays: `Payout { ref, cauce_fee }`. */
export function payoutTag(ref: TabId, cauceFee: bigint): Data {
  return mConStr0([outRefToData(ref), cauceFee]);
}

/** The settlement redeemers, in the Aiken constructor order. */
export const settlementRedeemer = {
  release: (baseTxHash: string): Data => mConStr0([baseTxHash]),
  refund: (): Data => mConStr1([]),
  cancel: (): Data => mConStr2([]),
  claim: (amount: bigint, signature: string): Data => mConStr(3, [amount, signature]),
  close: (): Data => mConStr(4, []),
};

/** Mirror of the Aiken `Tab` of `SettlementDatum` (on-chain/lib/cauce/types.ak). */
export type TabDatum = {
  /** Gets the unclaimed balance at close. A key address. */
  owner: string;
  /** ed25519 key that signs vouchers, hex, 32 bytes. */
  agentVkey: string;
  /** Gets each claim: a key address, or the pool address. */
  payee: string;
  tabId: TabId;
  /** Cumulative amount already claimed, in lovelace. */
  claimed: bigint;
  /** Cauce fees accrued by claims to a provider, in lovelace. */
  fees: bigint;
  /** POSIX ms. Claims before it, close after it. */
  expiry: bigint;
};

/** `SettlementDatum.Tab` as Plutus data: `Constr 1 [owner, agent_vkey, payee, tab_id, claimed, fees, expiry]`. */
export function tabDatumToData(tab: TabDatum): Data {
  return mConStr1([
    addressToData(tab.owner),
    tab.agentVkey,
    addressToData(tab.payee),
    outRefToData(tab.tabId),
    tab.claimed,
    tab.fees,
    tab.expiry,
  ]);
}

type JsonData = {
  constructor?: number | bigint;
  fields?: JsonData[];
  int?: number | bigint;
  bytes?: string;
};

function constr(d: JsonData | undefined, index: number, arity: number, what: string): JsonData[] {
  if (d?.constructor === undefined || Number(d.constructor) !== index || d.fields?.length !== arity) {
    throw new Error(`${what} is not Constr ${index} with ${arity} fields`);
  }
  return d.fields;
}

function int(d: JsonData | undefined, what: string): bigint {
  if (d?.int === undefined) throw new Error(`${what} is not an integer`);
  return BigInt(d.int);
}

function bytes(d: JsonData | undefined, what: string, length?: number): string {
  if (typeof d?.bytes !== "string") throw new Error(`${what} is not a byte string`);
  if (length !== undefined && d.bytes.length !== length * 2) {
    throw new Error(`${what} is not ${length} bytes`);
  }
  return d.bytes;
}

/**
 * Aiken `Address` data back to bech32: `Constr 0 [payment, stake]`, with
 * `VerificationKey(h) = Constr 0 [h]`, `Script(h) = Constr 1 [h]`,
 * `Some(Inline(c)) = Constr 0 [Constr 0 [c]]` and `None = Constr 1 []`.
 * Pointer stake credentials throw.
 */
export function addressFromData(d: JsonData, networkId: 0 | 1): string {
  const [payment, stake] = constr(d, 0, 2, "An address");
  const paymentIndex = Number(payment?.constructor);
  if (paymentIndex !== 0 && paymentIndex !== 1) throw new Error("A payment credential is malformed");
  bytes(constr(payment, paymentIndex, 1, "A payment credential")[0], "A payment credential", 28);
  if (Number(stake?.constructor) === 1) {
    constr(stake, 1, 0, "A stake credential");
  } else {
    const [inline] = constr(stake, 0, 1, "A stake credential");
    const [credential] = constr(inline, 0, 1, "A stake credential (only inline ones)");
    const index = Number(credential?.constructor);
    if (index !== 0 && index !== 1) throw new Error("A stake credential is malformed");
    bytes(constr(credential, index, 1, "A stake credential")[0], "A stake credential", 28);
  }
  // Mesh's address JSON is this same shape.
  return serializeAddressObj(d as Parameters<typeof serializeAddressObj>[0], networkId);
}

function outRefFromData(d: JsonData | undefined): TabId {
  const [hash, index] = constr(d, 0, 2, "An output reference");
  return { txHash: bytes(hash, "A transaction id"), outputIndex: Number(int(index, "An output index")) };
}

/**
 * Decode a settlement UTxO's inline datum (CBOR hex) as an `Order` or a `Tab`,
 * as loosely as the validator does: byte strings of any length, so a
 * malformed order or tab can still be refunded, cancelled or closed (the
 * validator pays a malformed tab back to its owner). Throws otherwise.
 * Addresses must hold 28-byte credentials, or they have no bech32 form.
 */
export function decodeSettlementDatum(
  cbor: string,
  networkId: 0 | 1,
): { kind: "order"; order: OrderDatum } | { kind: "tab"; tab: TabDatum } {
  const d = deserializeDatum<JsonData>(cbor);
  if (Number(d.constructor) === 0) {
    const [buyer, hash, price, deadline] = constr(d, 0, 4, "The Order datum");
    return {
      kind: "order",
      order: {
        buyer: addressFromData(buyer, networkId),
        orderHash: bytes(hash, "order_hash"),
        price: int(price, "price"),
        deadline: int(deadline, "deadline"),
      },
    };
  }
  const [owner, vkey, payee, tabId, claimed, fees, expiry] = constr(d, 1, 7, "The Tab datum");
  return {
    kind: "tab",
    tab: {
      owner: addressFromData(owner, networkId),
      agentVkey: bytes(vkey, "agent_vkey"),
      payee: addressFromData(payee, networkId),
      tabId: outRefFromData(tabId),
      claimed: int(claimed, "claimed"),
      fees: int(fees, "fees"),
      expiry: int(expiry, "expiry"),
    },
  };
}

// ------------------------------------------------------------ readers

export type OrderUtxo = { utxo: UTxO; order: OrderDatum; lovelace: bigint };
export type TabUtxo = { utxo: UTxO; tab: TabDatum; lovelace: bigint };
export type Unreadable = { utxo: UTxO; reason: string };

/**
 * Sort the UTxOs at the settlement address into orders, tabs and the ones we
 * can't read. A UTxO counts only if its payment credential is the settlement
 * script and its inline datum decodes; anyone can pay this address anything,
 * so callers show `unreadable` apart instead of trusting it.
 */
export function readSettlementUtxos(
  utxos: UTxO[],
  settlementHash: string,
  networkId: 0 | 1,
): { orders: OrderUtxo[]; tabs: TabUtxo[]; unreadable: Unreadable[] } {
  const orders: OrderUtxo[] = [];
  const tabs: TabUtxo[] = [];
  const unreadable: Unreadable[] = [];
  for (const utxo of utxos) {
    try {
      if (deserializeAddress(utxo.output.address).scriptHash !== settlementHash) {
        throw new Error("Not at the settlement script");
      }
      if (!utxo.output.plutusData) throw new Error("No inline datum");
      const decoded = decodeSettlementDatum(utxo.output.plutusData, networkId);
      const lovelace = lovelaceOf(utxo);
      if (decoded.kind === "order") orders.push({ utxo, order: decoded.order, lovelace });
      else tabs.push({ utxo, tab: decoded.tab, lovelace });
    } catch (error) {
      unreadable.push({ utxo, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { orders, tabs, unreadable };
}

// ------------------------------------------------------------ windows

/** A validity window that ends by `deadline` (Release, Claim): from a little before now. */
export function windowBefore(now: number, deadline: bigint): { from: number; until: number } {
  const until = Math.min(now + SPEND_TTL_MS, Number(deadline));
  const from = now - validitySlackMs(SPEND_SLACK_MS);
  if (until <= now) throw new Error("Too late: the deadline has passed");
  return { from, until };
}

/** A validity window that starts strictly after `deadline` (Refund, Close). */
export function windowAfter(now: number, deadline: bigint): { from: number; until: number } {
  const from = Number(deadline) + 1;
  const slack = validitySlackMs(SPEND_SLACK_MS);
  if (from > now - slack) {
    const wait = Math.ceil((from - (now - slack)) / 1000);
    throw new Error(`Too early: the deadline hasn't passed yet (try again in about ${wait} s)`);
  }
  return { from, until: now + SPEND_TTL_MS };
}

// ------------------------------------------------------------ order

export type SettlementDeployment = {
  networkId: 0 | 1;
  settingsPolicy: string;
  relayer: string;
  poolAddress: string;
  settlementScript: PlutusScript;
  settlementHash: string;
  settlementAddress: string;
};

/**
 * Lock an order from any key wallet (the mandate wallet has its own lock:
 * `lockOrderParts`): pay `lovelace` into settlement with an inline `Order`.
 * Refuses a buyer that isn't a key address, a price that isn't positive or is
 * over the cap, a deadline already past, and less than price plus both fees.
 */
export function lockParts(p: {
  settlementAddress: string;
  order: OrderDatum;
  lovelace: bigint;
  settings: CauceSettings;
  now: number;
  /** Points to put in the order for a discount on Cauce's fee (spec › Points). Needs `settlementHash`. */
  points?: bigint;
  settlementHash?: string;
}): PartEntry[] {
  const points = p.points ?? 0n;
  if (points < 0n) throw new Error("Points can't be negative");
  if (points > 0n && !p.settlementHash) throw new Error("Putting points in an order needs the settlement hash (their policy)");
  if (!isKeyAddress(p.order.buyer)) {
    throw new Error("The order's buyer must be a key address: a refund to a script could never be spent");
  }
  if (p.order.price <= 0n) throw new Error("The order's price must be positive");
  if (p.order.deadline <= BigInt(p.now)) throw new Error("The order's deadline has already passed");
  const fullFee = feeOf(p.order.price, p.settings.cauceFeeBps);
  if (points > usefulPoints(fullFee)) {
    throw new Error(`${points} points is more than this order can use: ${usefulPoints(fullFee)} cancel Cauce's whole fee, and the rest would be burned for nothing`);
  }
  const least = p.order.price + feeOf(p.order.price, p.settings.poolFeeBps) + fullFee - pointsDiscount(points, fullFee);
  if (p.order.price > p.settings.maxOrderPrice) {
    throw new Error(`The price is over the cap of ${p.settings.maxOrderPrice} lovelace`);
  }
  if (p.lovelace < least) {
    throw new Error(`Lock at least ${least} lovelace: the price plus both fees${points > 0n ? ", less the points' discount" : ""}`);
  }
  const value: Record<string, bigint> = { lovelace: p.lovelace };
  if (points > 0n) value[pointsUnit(p.settlementHash!)] = points;
  return [
    output({
      address: p.settlementAddress,
      value,
      datum: { type: "inline", data: orderDatumToData(p.order) },
    }),
  ];
}

/**
 * Release: the relayer reports the payment and the whole order goes to the
 * pool, tagged with Cauce's fee. Reads Settings by reference. Valid until the
 * deadline at most.
 *
 * Points (spec › Points): an order holding points gets their discount on
 * Cauce's fee and the points are burned. An order without points earns
 * `earnedPoints(price)` to the buyer when `earn` is set (the relayer pays
 * the output's minimum ADA).
 */
export function releaseParts(p: {
  deployment: SettlementDeployment;
  order: OrderUtxo;
  settingsUtxo: UTxO;
  settings: CauceSettings;
  baseTxHash: string;
  now: number;
  earn?: boolean;
}): PartEntry[] {
  const { order, settings } = p;
  const held = pointsIn(order.utxo, p.deployment.settlementHash);
  if (!/^[0-9a-f]{64}$/.test(p.baseTxHash)) throw new Error("The Base tx hash must be 32 bytes of hex");
  if (order.order.price <= 0n || order.order.price > settings.maxOrderPrice) {
    throw new Error(`The order's price is outside (0, ${settings.maxOrderPrice}]: it can only be refunded or cancelled`);
  }
  const fullFee = feeOf(order.order.price, settings.cauceFeeBps);
  const cauceFee = fullFee - pointsDiscount(held, fullFee);
  const least = order.order.price + feeOf(order.order.price, settings.poolFeeBps) + cauceFee;
  if (order.lovelace < least) {
    throw new Error(`The order holds ${order.lovelace} lovelace, less than price plus fees (${least})`);
  }
  const toPool = valueOf(order.utxo);
  delete toPool[pointsUnit(p.deployment.settlementHash)];
  const earned = p.earn && held === 0n ? earnedPoints(order.order.price) : 0n;
  const pointsParts: PartEntry[] = [];
  if (held > 0n) {
    pointsParts.push(
      mint.plutus({ script: p.deployment.settlementScript, redeemer: { data: mConStr0([]) }, assets: { [POINTS_TOKEN_NAME_HEX]: -held } }),
    );
  } else if (earned > 0n) {
    pointsParts.push(
      mint.plutus({ script: p.deployment.settlementScript, redeemer: { data: mConStr0([]) }, assets: { [POINTS_TOKEN_NAME_HEX]: earned } }),
      output({
        address: order.order.buyer,
        value: { lovelace: POINTS_OUTPUT_LOVELACE, [pointsUnit(p.deployment.settlementHash)]: earned },
      }),
    );
  }
  return [
    guard.pubKey({ keyHash: p.deployment.relayer }),
    validity(windowBefore(p.now, order.order.deadline)),
    spend.plutus({
      utxo: order.utxo,
      script: p.deployment.settlementScript,
      redeemer: { data: settlementRedeemer.release(p.baseTxHash) },
    }),
    referenceInput({ utxo: p.settingsUtxo }),
    output({
      address: p.deployment.poolAddress,
      value: toPool,
      datum: { type: "inline", data: payoutTag(order.utxo.input, cauceFee) },
    }),
    ...pointsParts,
  ];
}

/** Refund: after the deadline, anyone sends the whole order back to the buyer. */
export function refundParts(p: { deployment: SettlementDeployment; order: OrderUtxo; now: number }): PartEntry[] {
  return [
    validity(windowAfter(p.now, p.order.order.deadline)),
    ...backToBuyer(p.deployment, p.order, settlementRedeemer.refund()),
  ];
}

/** Cancel: the relayer sends the whole order back to the buyer, at any time. */
export function cancelParts(p: { deployment: SettlementDeployment; order: OrderUtxo }): PartEntry[] {
  return [
    guard.pubKey({ keyHash: p.deployment.relayer }),
    ...backToBuyer(p.deployment, p.order, settlementRedeemer.cancel()),
  ];
}

function backToBuyer(deployment: SettlementDeployment, order: OrderUtxo, redeemer: Data): PartEntry[] {
  return [
    spend.plutus({ utxo: order.utxo, script: deployment.settlementScript, redeemer: { data: redeemer } }),
    output({
      address: order.order.buyer,
      value: valueOf(order.utxo),
      datum: { type: "inline", data: payoutTag(order.utxo.input, 0n) },
    }),
  ];
}

/** A UTxO's whole value as a MeshJS value: lovelace and every token. */
function valueOf(utxo: UTxO): Record<string, bigint> {
  const value: Record<string, bigint> = {};
  for (const a of utxo.output.amount) value[a.unit] = (value[a.unit] ?? 0n) + BigInt(a.quantity);
  return value;
}

// ------------------------------------------------------------ tab

/**
 * Open a tab: spend `idUtxo` (its reference becomes `tab_id`, so it is unique)
 * and pay `TAB_RESERVE + balance` into settlement with a `Tab` datum
 * (`claimed = fees = 0`). Refuses an owner that isn't a key address, a payee
 * that is neither a key address nor the pool, and an agent key that isn't 32
 * bytes.
 */
export function openTabParts(p: {
  deployment: SettlementDeployment;
  idUtxo: UTxO;
  owner: string;
  agentVkey: string;
  payee: string;
  balance: bigint;
  expiry: bigint;
  now: number;
}): PartEntry[] {
  if (p.expiry <= BigInt(p.now)) throw new Error("The tab's expiry has already passed: no one could claim from it");
  if (!isKeyAddress(p.owner)) throw new Error("The tab's owner must be a key address");
  if (!isKeyAddress(p.payee) && p.payee !== p.deployment.poolAddress) {
    throw new Error("The tab's payee must be a key address or the pool address");
  }
  if (!/^[0-9a-f]{64}$/.test(p.agentVkey)) throw new Error("The agent key must be 32 bytes of hex");
  if (p.balance <= 0n) throw new Error("Prepay a positive balance");
  const tab: TabDatum = {
    owner: p.owner,
    agentVkey: p.agentVkey,
    payee: p.payee,
    tabId: p.idUtxo.input,
    claimed: 0n,
    fees: 0n,
    expiry: p.expiry,
  };
  return [
    spend.pubKey({ utxo: p.idUtxo }),
    output({
      address: p.deployment.settlementAddress,
      value: { lovelace: TAB_RESERVE + p.balance },
      datum: { type: "inline", data: tabDatumToData(tab) },
    }),
  ];
}

/**
 * Open a tab from the agent's wallet instead of a key wallet: the tab's money
 * is a spend of the wallet, so the wallet's caps bind it (a tab can't hold more
 * than one purchase may). The `tab_id` is the wallet UTxO this spends, which the
 * spec allows: any input of the open transaction will do, and it is unique
 * because the wallet UTxO changes with every spend. The tab's `owner` (who gets
 * the unclaimed balance at close) is the human who owns the wallet, not the
 * wallet: a refund to a script address could never be spent.
 */
export function openTabFromMandateParts(
  p: Omit<MandateSpendParams, "payout"> & {
    deployment: SettlementDeployment;
    /** The wallet owner's key address. */
    owner: string;
    /** The ed25519 key that signs the tab's vouchers, hex, 32 bytes. */
    agentVkey: string;
    payee: string;
    /** The prepaid balance, on top of `TAB_RESERVE`. */
    balance: bigint;
    expiry: bigint;
  },
): PartEntry[] {
  if (p.expiry <= BigInt(p.until)) throw new Error("The tab's expiry must be after the transaction's validity window");
  if (!isKeyAddress(p.owner)) throw new Error("The tab's owner must be a key address");
  if (!isKeyAddress(p.payee) && p.payee !== p.deployment.poolAddress) {
    throw new Error("The tab's payee must be a key address or the pool address");
  }
  if (!/^[0-9a-f]{64}$/.test(p.agentVkey)) throw new Error("The agent key must be 32 bytes of hex");
  if (p.balance <= 0n) throw new Error("Prepay a positive balance");
  const lovelace = TAB_RESERVE + p.balance;
  checkMandateSpend(p, lovelace);
  return mandateSpendParts({
    ...p,
    payout: { address: p.deployment.settlementAddress, lovelace, datum: tabDatumToData(openedTab(p)) },
  });
}

/** The datum of a tab opened from the wallet: its `tab_id` is the wallet UTxO that is spent. */
export function openedTab(p: { walletUtxo: UTxO; owner: string; agentVkey: string; payee: string; expiry: bigint }): TabDatum {
  return {
    owner: p.owner,
    agentVkey: p.agentVkey,
    payee: p.payee,
    tabId: p.walletUtxo.input,
    claimed: 0n,
    fees: 0n,
    expiry: p.expiry,
  };
}

/** What a claim up to `amount` pays and accrues (rule 6 of `Claim`). */
export function claimSplit(
  tab: TabDatum,
  amount: bigint,
  cauceFeeBps: bigint,
  poolAddress: string,
): { delta: bigint; cauceFee: bigint; out: bigint; accrued: bigint; toPool: boolean } {
  const delta = amount - tab.claimed;
  const cauceFee = feeOf(delta, cauceFeeBps);
  const toPool = tab.payee === poolAddress;
  return toPool
    ? { delta, cauceFee, out: delta, accrued: 0n, toPool }
    : { delta, cauceFee, out: delta - cauceFee, accrued: cauceFee, toPool };
}

/** The voucher message for a tab and a cumulative amount. */
export function tabVoucherMessage(deployment: SettlementDeployment, tab: TabDatum, amount: bigint): string {
  return voucherMessage({ scriptHash: deployment.settlementHash, payee: tab.payee, tabId: tab.tabId, amount });
}

/**
 * Claim up to a cumulative voucher: pay the payee, and continue the tab with
 * the new `claimed` and `fees`. Reads Settings by reference. Refuses a voucher
 * that isn't newer, a payout under `FEE_ENVELOPE` (the ledger's minimum is
 * about 1.2 ADA; wait for more vouchers, spec › Claim batching) and a claim
 * that would eat the owner's reserve or the fees owed.
 */
export function claimParts(p: {
  deployment: SettlementDeployment;
  tab: TabUtxo;
  settingsUtxo: UTxO;
  settings: CauceSettings;
  amount: bigint;
  signature: string;
  now: number;
}): PartEntry[] {
  const { tab, deployment } = p;
  if (!/^[0-9a-f]{128}$/.test(p.signature)) throw new Error("The voucher signature must be 64 bytes of hex");
  if (!isKeyAddress(tab.tab.payee) && tab.tab.payee !== deployment.poolAddress) {
    throw new Error("This tab's payee is a script other than the pool: it can only be closed");
  }
  if (tab.tab.claimed < 0n || tab.tab.fees < 0n) throw new Error("This tab is malformed: it can only be closed");
  if (!/^[0-9a-f]{64}$/.test(tab.tab.agentVkey)) {
    throw new Error("This tab's agent key isn't 32 bytes, so no voucher can pass: it can only be closed");
  }
  const split = claimSplit(tab.tab, p.amount, p.settings.cauceFeeBps, deployment.poolAddress);
  if (split.delta <= 0n) {
    throw new Error(`The voucher (${p.amount}) isn't above what was already claimed (${tab.tab.claimed})`);
  }
  // Policy, not a chain rule: the ledger's minimum is about 1.2 ADA, and the
  // spec's claim batching waits for more (spec › Claim batching).
  if (split.out < FEE_ENVELOPE) {
    throw new Error(
      `This claim pays the payee ${split.out} lovelace, under ${FEE_ENVELOPE}: wait for more vouchers`,
    );
  }
  const keeps = tab.lovelace - split.out;
  if (keeps < TAB_RESERVE + tab.tab.fees + split.accrued) {
    throw new Error(
      `The tab can't cover this voucher: it holds ${tab.lovelace} lovelace and must keep ` +
        `${TAB_RESERVE + tab.tab.fees + split.accrued} (reserve plus fees)`,
    );
  }
  const next: TabDatum = { ...tab.tab, claimed: p.amount, fees: tab.tab.fees + split.accrued };
  const rest = valueOf(tab.utxo);
  rest.lovelace -= split.out;
  return [
    validity(windowBefore(p.now, tab.tab.expiry)),
    spend.plutus({
      utxo: tab.utxo,
      script: deployment.settlementScript,
      redeemer: { data: settlementRedeemer.claim(p.amount, p.signature) },
    }),
    referenceInput({ utxo: p.settingsUtxo }),
    output({
      address: tab.tab.payee,
      value: { lovelace: split.out },
      datum: { type: "inline", data: payoutTag(tab.utxo.input, split.toPool ? split.cauceFee : 0n) },
    }),
    output({
      address: tab.utxo.output.address,
      value: rest,
      datum: { type: "inline", data: tabDatumToData(next) },
    }),
  ];
}

/**
 * Close: after expiry, anyone pays the accrued fees to the pool (at least a
 * `FEE_ENVELOPE`) and the rest back to the owner.
 */
export function closeParts(p: { deployment: SettlementDeployment; tab: TabUtxo; now: number }): PartEntry[] {
  const { tab, deployment } = p;
  const value = valueOf(tab.utxo);
  const owesFees =
    tab.tab.claimed >= 0n && tab.tab.fees > 0n && tab.tab.fees <= tab.lovelace - TAB_RESERVE;
  const envelope = tab.tab.fees > FEE_ENVELOPE ? tab.tab.fees : FEE_ENVELOPE;
  const toPool: PartEntry[] = [];
  if (owesFees) {
    value.lovelace -= envelope;
    toPool.push(
      output({
        address: deployment.poolAddress,
        value: { lovelace: envelope },
        datum: { type: "inline", data: payoutTag(tab.utxo.input, tab.tab.fees) },
      }),
    );
  }
  return [
    validity(windowAfter(p.now, tab.tab.expiry)),
    spend.plutus({ utxo: tab.utxo, script: deployment.settlementScript, redeemer: { data: settlementRedeemer.close() } }),
    ...toPool,
    output({
      address: tab.tab.owner,
      value,
      datum: { type: "inline", data: payoutTag(tab.utxo.input, 0n) },
    }),
  ];
}
