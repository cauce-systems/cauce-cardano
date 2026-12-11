import {
  type Data,
  mConStr0,
  type OutputPart,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
  type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { bundledBlueprint, hasBundledBlueprint } from "./contract.js";
import {
  cauceDeployment,
  type CauceDeployment,
  decodePoolDatum,
  depositParts,
  depositQuote,
  depositShares,
  launchPoolParts,
  MIN_TREASURY_PAYOUT,
  payoutCauceFee,
  payTreasuryParts,
  POOL_MIN_ADA,
  POOL_TOKEN_NAME_HEX,
  type PoolDatum,
  poolDatumToData,
  poolRedeemer,
  readPool,
  rebalanceParts,
  redeemLimit,
  redeemQuote,
  SHARE_TOKEN_NAME_HEX,
} from "./pool.js";
import { outRefToData, payoutTag } from "./settlement.js";

const ADA = 1_000_000n;
const TREASURY = serializeAddressObj(pubKeyAddress("7e".repeat(28)), 0);
const RELAYER_ADDRESS = serializeAddressObj(pubKeyAddress("4e".repeat(28)), 0);
const PARAMS = {
  networkId: 0 as const,
  settingsPolicy: "33".repeat(28),
  shareSeed: { txHash: "5e".repeat(32), outputIndex: 0 },
  relayer: "4e".repeat(28),
  treasury: TREASURY,
};

// Without a blueprint the scripts can't be built; the encodings and checks
// still can, with stand-in hashes.
const DEPLOYMENT: CauceDeployment =
  cauceDeployment(PARAMS) ??
  ({
    ...PARAMS,
    shareScript: { code: "00", version: "V3" },
    sharePolicy: "5a".repeat(28),
    poolScript: { code: "00", version: "V3" },
    poolHash: "9a".repeat(28),
    poolAddress: serializeAddressObj(scriptAddress("9a".repeat(28)), 0),
    settlementScript: { code: "00", version: "V3" },
    settlementHash: "5e".repeat(28),
    settlementAddress: serializeAddressObj(scriptAddress("5e".repeat(28)), 0),
  } as CauceDeployment);
const NFT = DEPLOYMENT.sharePolicy + POOL_TOKEN_NAME_HEX;

function poolUtxo(lovelace: bigint, datum: PoolDatum, extra: { unit: string; quantity: string }[] = []): UTxO {
  return {
    input: { txHash: "90".repeat(32), outputIndex: 0 },
    output: {
      address: DEPLOYMENT.poolAddress,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }, { unit: NFT, quantity: "1" }, ...extra],
      plutusData: serializeData(poolDatumToData(datum)),
    },
  };
}

function payout(index: number, lovelace: bigint, datum?: Data): UTxO {
  return {
    input: { txHash: "9b".repeat(32), outputIndex: index },
    output: {
      address: DEPLOYMENT.poolAddress,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
      plutusData: datum === undefined ? undefined : serializeData(datum),
    },
  };
}

function outputsOf(parts: unknown[]) {
  const flat = (parts as unknown[]).flat(2) as { kind?: string }[];
  return (flat.filter((p) => p?.kind === "output") as OutputPart[]).map((p) => ({
    address: p.output.address,
    lovelace: BigInt(p.output.amount.coin),
    datum: (p.output.plutus_data as { value?: { hex?: string } } | undefined)?.value?.hex,
  }));
}

const datumHex = (d: PoolDatum) => serializeData(poolDatumToData(d));

describe("pool data", () => {
  it("round-trips the pool datum and encodes the redeemers in order", () => {
    const d = { shares: 100n * ADA, outside: 7n, cauceOwed: 3n };
    expect(decodePoolDatum(datumHex(d))).toEqual(d);
    expect(serializeData(poolRedeemer.deposit())).toBe("d87980");
    expect(serializeData(poolRedeemer.redeem())).toBe("d87a80");
    expect(serializeData(poolRedeemer.rebalance(5n))).toBe("d87b9f05ff");
    expect(serializeData(poolRedeemer.payTreasury())).toBe("d87c80");
  });

  it("reads a payout's Cauce fee the way the pool does", () => {
    const ref = { txHash: "11".repeat(32), outputIndex: 0 };
    expect(payoutCauceFee(payout(0, 10n * ADA, payoutTag(ref, 100_000n)))).toBe(100_000n);
    expect(payoutCauceFee(payout(1, 10n * ADA))).toBe(0n);
    expect(payoutCauceFee(payout(2, 10n * ADA, mConStr0([1n])))).toBe(0n);
    expect(payoutCauceFee(payout(3, 1n * ADA, payoutTag(ref, 2n * ADA)))).toBeNull();
    // A datum held only by its hash can't be spent without it: never collected.
    const hashed = payout(4, 1n * ADA);
    hashed.output.dataHash = "dd".repeat(32);
    expect(payoutCauceFee(hashed)).toBeNull();
  });
});

describe("cauceDeployment", () => {
  it("returns null without a blueprint, so callers can say what's missing", () => {
    expect(cauceDeployment(PARAMS, null)).toBeNull();
  });

  it.runIf(hasBundledBlueprint())("builds share, then pool, then settlement with the pool's address", () => {
    const d = cauceDeployment(PARAMS, bundledBlueprint) as CauceDeployment;
    const other = cauceDeployment({ ...PARAMS, shareSeed: { txHash: "5f".repeat(32), outputIndex: 0 } }) as CauceDeployment;
    // A new seed is a new share policy, so a new pool and a new settlement.
    expect(other.sharePolicy).not.toBe(d.sharePolicy);
    expect(other.poolAddress).not.toBe(d.poolAddress);
    expect(other.settlementAddress).not.toBe(d.settlementAddress);
    expect(d.poolAddress).toBe(serializeAddressObj(scriptAddress(d.poolHash), 0));
  });
});

describe("readPool", () => {
  const state = { shares: 100n * ADA, outside: 20n * ADA, cauceOwed: 1n * ADA };

  it("finds the pool UTxO, values it at B + O - F, and lists the payouts", () => {
    const tagged = payout(0, 10n * ADA, payoutTag({ txHash: "12".repeat(32), outputIndex: 0 }, 100_000n));
    const bad = payout(1, 1n * ADA, payoutTag({ txHash: "12".repeat(32), outputIndex: 1 }, 5n * ADA));
    const pool = readPool([tagged, poolUtxo(81n * ADA, state), bad], DEPLOYMENT);
    expect(pool.value).toBe(81n * ADA + 20n * ADA - 1n * ADA);
    expect(pool.payouts).toEqual([{ utxo: tagged, cauceFee: 100_000n }]);
    expect(pool.refused).toEqual([bad]);
  });

  it("refuses no pool UTxO, two, one off the pool script, or one holding other tokens", () => {
    expect(() => readPool([], DEPLOYMENT)).toThrow(/found 0/);
    expect(() => readPool([poolUtxo(5n * ADA, state), poolUtxo(5n * ADA, state)], DEPLOYMENT)).toThrow(/found 2/);
    const moved = poolUtxo(5n * ADA, state);
    moved.output.address = TREASURY;
    expect(() => readPool([moved], DEPLOYMENT)).toThrow(/not at the pool script/);
    expect(() => readPool([poolUtxo(5n * ADA, state, [{ unit: "ab".repeat(28), quantity: "1" }])], DEPLOYMENT)).toThrow(
      /only lovelace and one pool NFT/,
    );
  });
});

describe("share math", () => {
  it("rounds both ways in favor of the pool", () => {
    expect(depositShares(10n, 3n, 7n)).toBe(4n); // 30 / 7 = 4.28
    expect(redeemLimit(3n, 7n, 10n)).toBe(4n); // 30 / 7 = 4.28
    expect(() => depositShares(1n, 1n, 0n)).toThrow(/no value/);
  });
});

describe("launch, deposit and redeem", () => {
  const seedUtxo: UTxO = {
    input: PARAMS.shareSeed,
    output: { address: TREASURY, amount: [{ unit: "lovelace", quantity: "100000000" }] },
  };

  it("launches with exactly d0 lovelace and the NFT, datum { d0, 0, 0 }", () => {
    const [out] = outputsOf(launchPoolParts({ deployment: DEPLOYMENT, seedUtxo, d0: 10n * ADA }));
    expect(out).toEqual({
      address: DEPLOYMENT.poolAddress,
      lovelace: 10n * ADA,
      datum: datumHex({ shares: 10n * ADA, outside: 0n, cauceOwed: 0n }),
    });
    expect(() => launchPoolParts({ deployment: DEPLOYMENT, seedUtxo, d0: POOL_MIN_ADA - 1n })).toThrow(/at least/);
    expect(() =>
      launchPoolParts({ deployment: DEPLOYMENT, seedUtxo: { ...seedUtxo, input: { ...seedUtxo.input, outputIndex: 1 } }, d0: 10n * ADA }),
    ).toThrow(/seed/);
  });

  it("deposits: shares at the current value, the pool grows by the deposit", () => {
    const pool = readPool([poolUtxo(90n * ADA, { shares: 100n * ADA, outside: 20n * ADA, cauceOwed: 10n * ADA })], DEPLOYMENT);
    // V = 90 + 20 - 10 = 100 ADA for 100 shares: 1 share per lovelace.
    expect(depositQuote(pool, 5n * ADA)).toEqual({ shares: 5n * ADA });
    expect(outputsOf(depositParts({ deployment: DEPLOYMENT, pool, lovelace: 5n * ADA }))).toEqual([
      {
        address: DEPLOYMENT.poolAddress,
        lovelace: 95n * ADA,
        datum: datumHex({ shares: 105n * ADA, outside: 20n * ADA, cauceOwed: 10n * ADA }),
      },
    ]);
    expect(() => depositQuote(pool, 0n)).toThrow(/positive/);
  });

  it("redeems at the current value, keeps the last share, Cauce's money and the minimum", () => {
    const pool = readPool([poolUtxo(30n * ADA, { shares: 100n * ADA, outside: 80n * ADA, cauceOwed: 10n * ADA })], DEPLOYMENT);
    // V = 30 + 80 - 10 = 100 ADA. Room on Cardano: 30 - 10 - 2 = 18 ADA.
    expect(redeemQuote(pool, 10n * ADA)).toEqual({ lovelace: 10n * ADA });
    expect(() => redeemQuote(pool, 19n * ADA)).toThrow(/only 18000000 lovelace/);
    expect(() => redeemQuote(pool, 100n * ADA)).toThrow(/last share/);
    expect(() => redeemQuote(pool, 0n)).toThrow(/positive/);
  });
});

describe("rebalance and treasury", () => {
  const state = { shares: 100n * ADA, outside: 20n * ADA, cauceOwed: 0n };
  const ref = { txHash: "13".repeat(32), outputIndex: 0 };

  it("inbound: collects payouts into the pool, their fees into cauce_owed, and lowers outside", () => {
    const tagged = payout(0, 10_200_000n, payoutTag(ref, 100_000n));
    const pool = readPool([poolUtxo(80n * ADA, state), tagged], DEPLOYMENT);
    const parts = rebalanceParts({
      deployment: DEPLOYMENT,
      pool,
      relayerAddress: RELAYER_ADDRESS,
      collect: pool.payouts,
      newOutside: 10n * ADA,
    });
    expect(outputsOf(parts)).toEqual([
      { address: DEPLOYMENT.poolAddress, lovelace: 90_200_000n, datum: datumHex({ ...state, outside: 10n * ADA, cauceOwed: 100_000n }) },
    ]);
    expect(() =>
      rebalanceParts({ deployment: DEPLOYMENT, pool, relayerAddress: RELAYER_ADDRESS, newOutside: 21n * ADA }),
    ).toThrow(/only lower outside/);
    // Collecting without saying what is still outside would count released prices twice.
    expect(() => rebalanceParts({ deployment: DEPLOYMENT, pool, relayerAddress: RELAYER_ADDRESS, collect: pool.payouts })).toThrow(
      /newOutside/,
    );
    expect(() =>
      rebalanceParts({ deployment: DEPLOYMENT, pool, relayerAddress: TREASURY, collect: pool.payouts, newOutside: 0n }),
    ).toThrow(/Only the relayer/);
  });

  it("outbound: sends lovelace to the relayer, raises outside by as much, within the cap", () => {
    const pool = readPool([poolUtxo(80n * ADA, state)], DEPLOYMENT);
    const settingsUtxo = payout(9, 2n * ADA);
    const parts = rebalanceParts({
      deployment: DEPLOYMENT,
      pool,
      relayerAddress: RELAYER_ADDRESS,
      sendOut: 30n * ADA,
      settingsUtxo,
      outsideCap: 1_000n * ADA,
    });
    expect(outputsOf(parts)).toEqual([
      { address: DEPLOYMENT.poolAddress, lovelace: 50n * ADA, datum: datumHex({ ...state, outside: 50n * ADA }) },
      { address: RELAYER_ADDRESS, lovelace: 30n * ADA, datum: undefined },
    ]);
    const over = { deployment: DEPLOYMENT, pool, relayerAddress: RELAYER_ADDRESS, sendOut: 30n * ADA, settingsUtxo };
    expect(() => rebalanceParts({ ...over, outsideCap: 40n * ADA })).toThrow(/over the cap/);
    expect(() => rebalanceParts({ ...over, outsideCap: 1_000n * ADA, collect: [{ utxo: payout(0, ADA), cauceFee: 0n }] })).toThrow(
      /can't collect/,
    );
    expect(() => rebalanceParts({ ...over, sendOut: 79n * ADA, outsideCap: 1_000n * ADA })).toThrow(/must keep/);
  });

  it("pays all of cauce_owed to the treasury, tagged with the pool UTxO, from 10 ADA", () => {
    const pool = readPool([poolUtxo(50n * ADA, { ...state, cauceOwed: MIN_TREASURY_PAYOUT })], DEPLOYMENT);
    expect(outputsOf(payTreasuryParts({ deployment: DEPLOYMENT, pool }))).toEqual([
      { address: DEPLOYMENT.poolAddress, lovelace: 40n * ADA, datum: datumHex({ ...state, cauceOwed: 0n }) },
      { address: TREASURY, lovelace: MIN_TREASURY_PAYOUT, datum: serializeData(outRefToData(pool.utxo.input)) },
    ]);
    const short = readPool([poolUtxo(50n * ADA, { ...state, cauceOwed: MIN_TREASURY_PAYOUT - 1n })], DEPLOYMENT);
    expect(() => payTreasuryParts({ deployment: DEPLOYMENT, pool: short })).toThrow(/paid from/);
  });
});

it("names the share tokens as the on-chain policy does", () => {
  expect(Buffer.from(POOL_TOKEN_NAME_HEX, "hex").toString()).toBe("pool");
  expect(Buffer.from(SHARE_TOKEN_NAME_HEX, "hex").toString()).toBe("share");
});
