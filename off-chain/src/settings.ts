import {
  type Data,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  scriptAddress,
  serializeAddressObj,
  type UTxO,
} from "@meshsdk/core";

// Our Settings instance: the fees and caps the settlement and pool validators
// read from a reference input. Spec: spec/settlement.md › Settings. This
// module only encodes, decodes and finds it, so it is safe in a browser;
// deploying it is Node-only (src/settings-deploy.ts).

/** Asset name of the Settings NFT, hex of "settings". */
export const SETTINGS_TOKEN_NAME_HEX = "73657474696e6773";

/** Mirror of the Aiken `CauceSettings` (on-chain/lib/cauce/types.ak). */
export type CauceSettings = {
  /** Fee to the pool on each order, in basis points. 100 = 1%. */
  poolFeeBps: bigint;
  /** Fee to Cauce on each order and each tab claim, in basis points. */
  cauceFeeBps: bigint;
  /** Cap on an order's price, in lovelace. */
  maxOrderPrice: bigint;
  /** Cap on the pool's outside-Cardano balance, in lovelace. */
  outsideCap: bigint;
};

/** The validators' hard ceiling on each fee, in basis points (3%). */
export const MAX_FEE_BPS = 300n;

/**
 * The launch values for the demo (spec/settlement.md › Settings): 1% to the
 * pool and 1% to Cauce, orders up to 50 ADA, and at most 1 000 ADA fronted
 * outside Cardano.
 */
export const LAUNCH_SETTINGS: CauceSettings = {
  poolFeeBps: 100n,
  cauceFeeBps: 100n,
  maxOrderPrice: 50_000_000n,
  outsideCap: 1_000_000_000n,
};

/** `CauceSettings` as Plutus data: `Constr 0 [Int, Int, Int, Int]`. */
export function cauceSettingsToData(s: CauceSettings): Data {
  return mConStr0([s.poolFeeBps, s.cauceFeeBps, s.maxOrderPrice, s.outsideCap]);
}

/** The checks every validator makes on the values (spec › How a validator reads Settings). */
export function settingsWithinBounds(s: CauceSettings): boolean {
  return (
    s.poolFeeBps >= 0n &&
    s.poolFeeBps <= MAX_FEE_BPS &&
    s.cauceFeeBps >= 0n &&
    s.cauceFeeBps <= MAX_FEE_BPS &&
    s.maxOrderPrice >= 0n &&
    s.outsideCap >= 0n
  );
}

type JsonData = { constructor?: number | bigint; fields?: JsonData[]; int?: number | bigint };

function asInt(d: JsonData | undefined): bigint {
  if (d?.int === undefined) throw new Error("Expected an integer in the Settings datum");
  return BigInt(d.int);
}

function asConstr0(d: JsonData | undefined, arity: number, what: string): JsonData[] {
  if (d?.constructor === undefined || Number(d.constructor) !== 0 || d.fields?.length !== arity) {
    throw new Error(`The Settings datum's ${what} is not Constr 0 with ${arity} fields`);
  }
  return d.fields;
}

/** An Aiken `Option`: `Constr 1 []` (None) or `Constr 0 [x]` (Some, x checked by `some`). */
function checkOption(d: JsonData | undefined, what: string, some: (v: JsonData) => void): void {
  const index = d?.constructor === undefined ? -1 : Number(d.constructor);
  if (index === 1 && d?.fields?.length === 0) return;
  if (index === 0 && d?.fields?.length === 1) return some(d.fields[0]);
  throw new Error(`The Settings datum's ${what} is not an Option`);
}

/**
 * Decode a Settings UTxO's inline datum (CBOR hex) the way the validators do:
 * `SettingsDatum { current, next, next_apply }`, with `current` a
 * `CauceSettings`. Throws when either doesn't decode.
 */
export function decodeSettingsDatum(datumCbor: string): CauceSettings {
  const datum = deserializeDatum<JsonData>(datumCbor);
  const [current, next, nextApply] = asConstr0(datum, 3, "SettingsDatum");
  checkOption(next, "next", () => {});
  checkOption(nextApply, "next_apply", (v) => {
    asInt(v);
  });
  const [pool, cauce, maxPrice, outside] = asConstr0(current, 4, "current");
  return {
    poolFeeBps: asInt(pool),
    cauceFeeBps: asInt(cauce),
    maxOrderPrice: asInt(maxPrice),
    outsideCap: asInt(outside),
  };
}

/** The Settings script address for a policy (no stake credential). */
export function settingsAddress(settingsPolicy: string, networkId: 0 | 1): string {
  return serializeAddressObj(scriptAddress(settingsPolicy), networkId);
}

/** How many Settings NFTs of `settingsPolicy` a UTxO holds. */
export function settingsTokenQuantity(utxo: UTxO, settingsPolicy: string): bigint {
  const unit = settingsPolicy + SETTINGS_TOKEN_NAME_HEX;
  return utxo.output.amount
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

/**
 * Pick the one Settings UTxO out of a list of UTxOs (normally those at the
 * Settings address) and decode it, with the checks the validators make on
 * their reference inputs: exactly one UTxO holds the NFT, it holds exactly
 * one, its payment credential is `Script(settingsPolicy)`, its datum is
 * inline and decodes as `SettingsDatum` with a `CauceSettings` `current`, and
 * the values are within bounds. Throws otherwise.
 */
export function readSettings(
  utxos: UTxO[],
  settingsPolicy: string,
): { utxo: UTxO; settings: CauceSettings } {
  const holders = utxos.filter((u) => settingsTokenQuantity(u, settingsPolicy) > 0n);
  if (holders.length !== 1) {
    throw new Error(`Expected one Settings UTxO, found ${holders.length}`);
  }
  const [utxo] = holders;
  if (settingsTokenQuantity(utxo, settingsPolicy) !== 1n) {
    throw new Error("The Settings UTxO must hold exactly one Settings NFT");
  }
  if (deserializeAddress(utxo.output.address).scriptHash !== settingsPolicy) {
    throw new Error("The Settings UTxO is not at the Settings script");
  }
  if (!utxo.output.plutusData) {
    throw new Error("The Settings UTxO has no inline datum");
  }
  const settings = decodeSettingsDatum(utxo.output.plutusData);
  if (!settingsWithinBounds(settings)) {
    throw new Error("The Settings values are out of bounds");
  }
  return { utxo, settings };
}
