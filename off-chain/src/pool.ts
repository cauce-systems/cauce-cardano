import {
  applyParamsToScript,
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
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  spend,
  type UTxO,
} from "@meshsdk/core";

import { type Blueprint, bundledBlueprint, findValidator, LANGUAGE_VERSION, VALIDATOR_TITLES } from "./contract.js";
import { lovelaceOf, settlementAddress, settlementScript } from "./mandate-wallet.js";
import { outRefToData, type SettlementDeployment } from "./settlement.js";
import { addressToData, type TabId } from "./voucher.js";

// The liquidity pool and its share token (spec/pool.md): the scripts with
// their parameters applied, the pool datum, reading the pool UTxO, the share
// math, and the Launch, Deposit, Redeem, Rebalance and PayTreasury
// transactions as MeshJS 2 parts. Encoding only, safe in a browser;
// submitting is in src/cauce-deploy.ts (Node).

/** Asset name of the pool NFT, hex of "pool". */
export const POOL_TOKEN_NAME_HEX = "706f6f6c";

/** Asset name of the shares, hex of "share". */
export const SHARE_TOKEN_NAME_HEX = "7368617265";

/** The pool UTxO's own minimum lovelace, never owed to Cauce (`pool_min_ada`). */
export const POOL_MIN_ADA = 2_000_000n;

/** The most payouts one rebalance collects, so it stays within the transaction limits. */
export const MAX_PAYOUTS_PER_REBALANCE = 10;

/** Cauce's fees go to the treasury only once they reach this (`min_treasury_payout`). */
export const MIN_TREASURY_PAYOUT = 10_000_000n;

/** Mirror of the Aiken `PoolDatum`. */
export type PoolDatum = {
  /** Total shares in circulation. */
  shares: bigint;
  /** Recorded outside-Cardano balance, in lovelace. */
  outside: bigint;
  /** Cauce fees held for the treasury, in lovelace. */
  cauceOwed: bigint;
};

/** `PoolDatum` as Plutus data: `Constr 0 [shares, outside, cauce_owed]`. */
export function poolDatumToData(d: PoolDatum): Data {
  return mConStr0([d.shares, d.outside, d.cauceOwed]);
}

type JsonData = { constructor?: number | bigint; fields?: JsonData[]; int?: number | bigint; bytes?: string };

/** Decode the pool UTxO's inline datum (CBOR hex). Throws unless it is a `PoolDatum`. */
export function decodePoolDatum(cbor: string): PoolDatum {
  const d = deserializeDatum<JsonData>(cbor);
  if (Number(d.constructor) !== 0 || d.fields?.length !== 3 || d.fields.some((f) => f.int === undefined)) {
    throw new Error("The pool datum is not Constr 0 [Int, Int, Int]");
  }
  const [shares, outside, cauceOwed] = d.fields.map((f) => BigInt(f.int as bigint));
  return { shares, outside, cauceOwed };
}

/**
 * The `cauce_fee` of a payout's inline `Payout { ref, cauce_fee }` datum, the
 * way the pool reads it: 0 when there's no datum or it has another shape (a
 * donation). Null when the fee is out of `[0, lovelace]`: the pool validator
 * would fail, so the relayer leaves that payout out. Null too for a payout
 * whose datum is held only by its hash: it can't be spent without the datum.
 */
export function payoutCauceFee(utxo: UTxO): bigint | null {
  // A datum held only by hash can't be spent without the datum itself, which
  // we don't have: leave it out, or every collect would fail to build.
  if (!utxo.output.plutusData) return utxo.output.dataHash ? null : 0n;
  let d: JsonData;
  try {
    d = deserializeDatum<JsonData>(utxo.output.plutusData);
  } catch {
    return 0n;
  }
  const [ref, fee] = d.fields ?? [];
  const isPayout =
    Number(d.constructor) === 0 &&
    d.fields?.length === 2 &&
    Number(ref?.constructor) === 0 &&
    ref?.fields?.length === 2 &&
    typeof ref.fields[0].bytes === "string" &&
    ref.fields[1].int !== undefined &&
    fee?.int !== undefined;
  if (!isPayout) return 0n;
  const cauceFee = BigInt(fee.int as bigint);
  return cauceFee < 0n || cauceFee > lovelaceOf(utxo) ? null : cauceFee;
}

/** The pool redeemers, in the Aiken constructor order. */
export const poolRedeemer = {
  deposit: (): Data => mConStr0([]),
  redeem: (): Data => mConStr1([]),
  rebalance: (outside: bigint): Data => mConStr2([outside]),
  payTreasury: (): Data => mConStr(3, []),
};

// ------------------------------------------------------------ scripts

/** What a whole Cauce instance is built from: build order share → pool → settlement. */
export type CauceParams = {
  networkId: 0 | 1;
  settingsPolicy: string;
  /** The UTxO the pool launch spends: makes the share policy one-shot. */
  shareSeed: TabId;
  /** The relayer's key hash. */
  relayer: string;
  /** Cauce's treasury, a bech32 key address. */
  treasury: string;
};

export type CauceDeployment = CauceParams &
  SettlementDeployment & {
    shareScript: PlutusScript;
    sharePolicy: string;
    poolScript: PlutusScript;
    poolHash: string;
  };

/**
 * Every script of one Cauce instance with its parameters applied, from a
 * blueprint (golden rule 1): `share(seed)`, then `pool`, then `settlement`
 * with the pool's address. Null when there's no blueprint, so a caller can
 * say "build the on-chain component first" instead of crashing.
 */
export function cauceDeployment(
  params: CauceParams,
  blueprint: Blueprint | null = bundledBlueprint,
): CauceDeployment | null {
  if (blueprint === null) return null;
  const shareScript: PlutusScript = {
    code: applyParamsToScript(
      findValidator(blueprint, VALIDATOR_TITLES.share),
      [outRefToData(params.shareSeed)],
      "Mesh",
    ),
    version: LANGUAGE_VERSION,
  };
  const sharePolicy = resolveScriptHash(shareScript.code, shareScript.version);
  const poolScript: PlutusScript = {
    code: applyParamsToScript(
      findValidator(blueprint, VALIDATOR_TITLES.pool),
      [params.settingsPolicy, sharePolicy, params.relayer, addressToData(params.treasury)],
      "Mesh",
    ),
    version: LANGUAGE_VERSION,
  };
  const poolHash = resolveScriptHash(poolScript.code, poolScript.version);
  const poolAddress = serializeAddressObj(scriptAddress(poolHash), params.networkId);
  const settlement =
    blueprint === bundledBlueprint
      ? settlementScript({ settingsPolicy: params.settingsPolicy, relayer: params.relayer, poolAddress })
      : {
          code: applyParamsToScript(
            findValidator(blueprint, VALIDATOR_TITLES.settlement),
            [params.settingsPolicy, params.relayer, addressToData(poolAddress)],
            "Mesh",
          ),
          version: LANGUAGE_VERSION,
        };
  if (settlement === null) return null;
  const settlementHash = resolveScriptHash(settlement.code, settlement.version);
  return {
    ...params,
    shareScript,
    sharePolicy,
    poolScript,
    poolHash,
    poolAddress,
    settlementScript: settlement,
    settlementHash,
    settlementAddress: settlementAddress(settlementHash, params.networkId),
  };
}

// ------------------------------------------------------------ reading

export type PoolPayout = { utxo: UTxO; cauceFee: bigint };

export type PoolState = {
  utxo: UTxO;
  datum: PoolDatum;
  /** The pool UTxO's lovelace (B without the payouts). */
  lovelace: bigint;
  /** V = B + O − F with no payouts collected: what the shares are worth. */
  value: bigint;
  /** Payouts waiting at the pool address that the relayer can collect. */
  payouts: PoolPayout[];
  /** UTxOs at the pool address we can't collect (fee out of range, or a datum held by hash). */
  refused: UTxO[];
};

/**
 * Find the pool UTxO among the UTxOs at the pool address and check it before
 * trusting it (spec/pool.md › Trust assumptions): exactly one holds the pool
 * NFT, it holds exactly one, it sits at the pool script, its value is only
 * lovelace and the NFT, and its inline datum decodes. The rest are payouts.
 */
export function readPool(utxos: UTxO[], deployment: Pick<CauceDeployment, "poolHash" | "sharePolicy">): PoolState {
  const nft = deployment.sharePolicy + POOL_TOKEN_NAME_HEX;
  const holders = utxos.filter((u) => u.output.amount.some((a) => a.unit === nft));
  if (holders.length !== 1) throw new Error(`Expected one pool UTxO, found ${holders.length}`);
  const [utxo] = holders;
  if (deserializeAddress(utxo.output.address).scriptHash !== deployment.poolHash) {
    throw new Error("The pool UTxO is not at the pool script");
  }
  const units = utxo.output.amount.map((a) => a.unit).sort();
  const nftQuantity = utxo.output.amount.find((a) => a.unit === nft)?.quantity;
  if (units.length !== 2 || !units.includes("lovelace") || nftQuantity !== "1") {
    throw new Error("The pool UTxO must hold only lovelace and one pool NFT");
  }
  if (!utxo.output.plutusData) throw new Error("The pool UTxO has no inline datum");
  const datum = decodePoolDatum(utxo.output.plutusData);
  const lovelace = lovelaceOf(utxo);
  const payouts: PoolPayout[] = [];
  const refused: UTxO[] = [];
  for (const u of utxos) {
    if (u === utxo) continue;
    if (deserializeAddress(u.output.address).scriptHash !== deployment.poolHash) continue;
    const cauceFee = payoutCauceFee(u);
    if (cauceFee === null) refused.push(u);
    else payouts.push({ utxo: u, cauceFee });
  }
  return {
    utxo,
    datum,
    lovelace,
    value: lovelace + datum.outside - datum.cauceOwed,
    payouts,
    refused,
  };
}

// ------------------------------------------------------------ math

/** Shares a deposit of `d` mints: `floor(d * s / v)`. */
export function depositShares(d: bigint, s: bigint, v: bigint): bigint {
  if (v <= 0n) throw new Error("The pool has no value: deposits are closed");
  return (d * s) / v;
}

/** The most a redemption of `m` shares pays: `floor(m * v / s)`. */
export function redeemLimit(m: bigint, s: bigint, v: bigint): bigint {
  return (m * v) / s;
}

// ------------------------------------------------------------ launch

/**
 * Launch the pool: spend the seed, mint the pool NFT and `d0` shares, and
 * lock the pool UTxO with exactly `d0` lovelace and the NFT, datum
 * `{ shares: d0, outside: 0, cauce_owed: 0 }`. The shares go to the payer's
 * change.
 */
export function launchPoolParts(p: { deployment: CauceDeployment; seedUtxo: UTxO; d0: bigint }): PartEntry[] {
  const { deployment } = p;
  if (p.seedUtxo.input.txHash !== deployment.shareSeed.txHash || p.seedUtxo.input.outputIndex !== Number(deployment.shareSeed.outputIndex)) {
    throw new Error("The seed UTxO isn't the one the share policy was built with");
  }
  if (p.d0 < POOL_MIN_ADA) throw new Error(`Launch with at least ${POOL_MIN_ADA} lovelace`);
  return [
    spend.pubKey({ utxo: p.seedUtxo }),
    mint.plutus({
      script: deployment.shareScript,
      redeemer: { data: mConStr0([]) },
      assets: { [POOL_TOKEN_NAME_HEX]: 1n, [SHARE_TOKEN_NAME_HEX]: p.d0 },
    }),
    poolOutput(deployment, p.d0, { shares: p.d0, outside: 0n, cauceOwed: 0n }),
  ];
}

function poolOutput(deployment: Pick<CauceDeployment, "poolAddress" | "sharePolicy">, lovelace: bigint, datum: PoolDatum): PartEntry {
  return output({
    address: deployment.poolAddress,
    value: { lovelace, [deployment.sharePolicy + POOL_TOKEN_NAME_HEX]: 1n },
    datum: { type: "inline", data: poolDatumToData(datum) },
  });
}

function spendPool(deployment: CauceDeployment, pool: PoolState, redeemer: Data): PartEntry {
  return spend.plutus({ utxo: pool.utxo, script: deployment.poolScript, redeemer: { data: redeemer } });
}

// ------------------------------------------------------------ deposit / redeem

/** What a deposit of `d` lovelace mints, or why it can't. */
export function depositQuote(pool: PoolState, d: bigint): { shares: bigint } {
  if (d <= 0n) throw new Error("Deposit a positive amount");
  const m = depositShares(d, pool.datum.shares, pool.value);
  if (m <= 0n) throw new Error(`A deposit of ${d} lovelace mints no shares: deposit more`);
  return { shares: m };
}

/** Deposit `d` lovelace for shares (minted to the payer's change). */
export function depositParts(p: { deployment: CauceDeployment; pool: PoolState; lovelace: bigint }): PartEntry[] {
  const { deployment, pool } = p;
  const { shares } = depositQuote(pool, p.lovelace);
  const d = pool.datum;
  return [
    spendPool(deployment, pool, poolRedeemer.deposit()),
    mint.plutus({
      script: deployment.shareScript,
      redeemer: { data: mConStr0([]) },
      assets: { [SHARE_TOKEN_NAME_HEX]: shares },
    }),
    poolOutput(deployment, pool.lovelace + p.lovelace, { ...d, shares: d.shares + shares }),
  ];
}

/** What redeeming `m` shares pays, or why it can't. */
export function redeemQuote(pool: PoolState, m: bigint): { lovelace: bigint } {
  const d = pool.datum;
  if (m <= 0n) throw new Error("Redeem a positive number of shares");
  if (d.shares - m <= 0n) throw new Error("The last share can't be redeemed: the pool must keep one");
  const limit = redeemLimit(m, d.shares, pool.value);
  // The pool UTxO keeps Cauce's money and its own minimum (rule 5).
  const room = pool.lovelace - d.cauceOwed - POOL_MIN_ADA;
  if (limit > room) {
    throw new Error(
      `The pool holds only ${room < 0n ? 0n : room} lovelace it can pay out on Cardano; ` +
        `${m} shares are worth ${limit}. Redeem fewer shares or wait for the relayer to bring money back`,
    );
  }
  if (limit <= 0n) throw new Error(`${m} shares are worth nothing yet: redeem more`);
  return { lovelace: limit };
}

/** Burn `m` shares (from the payer's UTxOs) for their value in lovelace. */
export function redeemParts(p: { deployment: CauceDeployment; pool: PoolState; shares: bigint }): PartEntry[] {
  const { deployment, pool } = p;
  const { lovelace } = redeemQuote(pool, p.shares);
  const d = pool.datum;
  return [
    spendPool(deployment, pool, poolRedeemer.redeem()),
    mint.plutus({
      script: deployment.shareScript,
      redeemer: { data: mConStr0([]) },
      assets: { [SHARE_TOKEN_NAME_HEX]: -p.shares },
    }),
    poolOutput(deployment, pool.lovelace - lovelace, { ...d, shares: d.shares - p.shares }),
  ];
}

// ------------------------------------------------------------ rebalance

/**
 * Rebalance (relayer only). Two kinds, never mixed (spec › Rebalance):
 *
 * - inbound (`sendOut` 0): collect `collect` payouts, and set `outside` to
 *   what is still outside Cardano (it can only fall). `newOutside` is required
 *   when collecting: a released order's price sits in `outside` until the
 *   relayer reports it spent, so collecting it without lowering `outside`
 *   would count it twice in V. Optionally bring `bringBack` lovelace back
 *   from the relayer's own funds.
 * - outbound (`sendOut` > 0): send `sendOut` lovelace to the relayer to fund
 *   Base; `outside` rises by exactly that. No payouts, and Settings is read
 *   for the outside cap.
 */
export function rebalanceParts(p: {
  deployment: CauceDeployment;
  pool: PoolState;
  relayerAddress: string;
  collect?: PoolPayout[];
  newOutside?: bigint;
  bringBack?: bigint;
  sendOut?: bigint;
  settingsUtxo?: UTxO;
  outsideCap?: bigint;
}): PartEntry[] {
  const { deployment, pool } = p;
  const d = pool.datum;
  const collect = p.collect ?? [];
  const sendOut = p.sendOut ?? 0n;
  const relayerHash = deserializeAddress(p.relayerAddress).pubKeyHash;
  if (relayerHash !== deployment.relayer) {
    throw new Error("Only the relayer can rebalance: that address's key isn't this pool's relayer");
  }
  if (collect.length > MAX_PAYOUTS_PER_REBALANCE) {
    throw new Error(`Collect at most ${MAX_PAYOUTS_PER_REBALANCE} payouts per rebalance`);
  }
  if (collect.length > 0 && sendOut === 0n && p.newOutside === undefined) {
    throw new Error(
      "Say what is still outside Cardano (newOutside) when collecting payouts: " +
        "a released order's price must leave outside as it comes in, or the pool counts it twice",
    );
  }
  const bringBack = p.bringBack ?? 0n;
  if (sendOut < 0n || bringBack < 0n) throw new Error("Amounts must not be negative");
  if (sendOut > 0n && (collect.length > 0 || bringBack > 0n)) {
    throw new Error("An outbound rebalance can't collect payouts or bring money back: do the inbound one first");
  }
  const collected = collect.reduce((sum, c) => sum + lovelaceOf(c.utxo), 0n);
  const fees = collect.reduce((sum, c) => sum + c.cauceFee, 0n);
  const cauceOwed = d.cauceOwed + fees;
  let outside: bigint;
  let lovelace: bigint;
  if (sendOut > 0n) {
    outside = d.outside + sendOut;
    lovelace = pool.lovelace - sendOut;
    if (!p.settingsUtxo || p.outsideCap === undefined) throw new Error("Sending money out reads Settings: pass it");
    if (outside > p.outsideCap) throw new Error(`That puts ${outside} lovelace outside, over the cap of ${p.outsideCap}`);
  } else {
    outside = p.newOutside ?? d.outside;
    if (outside < 0n || outside > d.outside) {
      throw new Error(`An inbound rebalance can only lower outside (now ${d.outside})`);
    }
    lovelace = pool.lovelace + collected + bringBack;
  }
  if (lovelace < cauceOwed + POOL_MIN_ADA) {
    throw new Error(`The pool must keep ${cauceOwed + POOL_MIN_ADA} lovelace (Cauce's fees and its minimum)`);
  }
  const redeemer = poolRedeemer.rebalance(outside);
  return [
    guard.pubKey({ address: p.relayerAddress }),
    spendPool(deployment, pool, redeemer),
    collect.map((c) => spend.plutus({ utxo: c.utxo, script: deployment.poolScript, redeemer: { data: redeemer } })),
    sendOut > 0n && referenceInput({ utxo: p.settingsUtxo as UTxO }),
    poolOutput(deployment, lovelace, { ...d, outside, cauceOwed }),
    sendOut > 0n && output({ address: p.relayerAddress, value: { lovelace: sendOut } }),
  ];
}

// ------------------------------------------------------------ treasury

/**
 * Pay all of `cauce_owed` to the treasury (anyone may), once it reaches
 * `MIN_TREASURY_PAYOUT`. The treasury output is tagged with the pool UTxO's
 * output reference.
 */
export function payTreasuryParts(p: { deployment: CauceDeployment; pool: PoolState }): PartEntry[] {
  const { deployment, pool } = p;
  const owed = pool.datum.cauceOwed;
  if (owed < MIN_TREASURY_PAYOUT) {
    throw new Error(`Cauce is owed ${owed} lovelace: the treasury is paid from ${MIN_TREASURY_PAYOUT}`);
  }
  return [
    spendPool(deployment, pool, poolRedeemer.payTreasury()),
    poolOutput(deployment, pool.lovelace - owed, { ...pool.datum, cauceOwed: 0n }),
    output({
      address: deployment.treasury,
      value: { lovelace: owed },
      datum: { type: "inline", data: outRefToData(pool.utxo.input) },
    }),
  ];
}
