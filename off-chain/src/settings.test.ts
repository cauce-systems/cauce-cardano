import { mConStr0, mConStr1, serializeData, type UTxO } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { DEFAULT_APPLY_DELAY_MS, parseApplyDelayMs } from "./settings-deploy.js";
import {
  cauceSettingsToData,
  decodeSettingsDatum,
  LAUNCH_SETTINGS,
  readSettings,
  SETTINGS_TOKEN_NAME_HEX,
  settingsAddress,
} from "./settings.js";

// CBOR of the Aiken values, written out by hand: Constr 0 is tag 121
// (d879), non-empty field lists are indefinite arrays (9f … ff), and
// None is Constr 1 [] (tag 122, d87a80).
const LAUNCH_CBOR = "d8799f186418641a02faf0801a3b9aca00ff";
const LAUNCH_DATUM_CBOR = `d8799f${LAUNCH_CBOR}d87a80d87a80ff`;

const POLICY = "5e771465000000000000000000000000000000000000000000000000";

function utxo(quantity: string, plutusData?: string, index = 0): UTxO {
  return {
    input: { txHash: "00".repeat(32), outputIndex: index },
    output: {
      address: settingsAddress(POLICY, 0),
      amount: [
        { unit: "lovelace", quantity: "1500000" },
        { unit: POLICY + SETTINGS_TOKEN_NAME_HEX, quantity },
      ],
      plutusData,
    },
  };
}

describe("Settings encoding", () => {
  it("encodes CauceSettings exactly as the Aiken type", () => {
    expect(serializeData(cauceSettingsToData(LAUNCH_SETTINGS))).toBe(LAUNCH_CBOR);
  });

  it("wraps it in the library's SettingsDatum with nothing pending", () => {
    const datum = settingsDatumToData({
      current: cauceSettingsToData(LAUNCH_SETTINGS),
      next: null,
      nextApply: null,
    });
    expect(serializeData(datum)).toBe(LAUNCH_DATUM_CBOR);
  });

  it("decodes the launch datum back to the launch values", () => {
    expect(decodeSettingsDatum(LAUNCH_DATUM_CBOR)).toEqual(LAUNCH_SETTINGS);
  });

  it("refuses a current that isn't four integers", () => {
    const three = serializeData(
      mConStr0([mConStr0([100, 100, 50_000_000]), mConStr1([]), mConStr1([])]),
    );
    expect(() => decodeSettingsDatum(three)).toThrow(/current/);
  });

  it("refuses a datum that isn't a SettingsDatum", () => {
    expect(() => decodeSettingsDatum(serializeData(42))).toThrow(/SettingsDatum/);
  });
});

describe("Finding the Settings UTxO", () => {
  it("reads the one UTxO holding the NFT", () => {
    const other: UTxO = {
      input: { txHash: "11".repeat(32), outputIndex: 1 },
      output: { address: settingsAddress(POLICY, 0), amount: [{ unit: "lovelace", quantity: "2000000" }] },
    };
    expect(readSettings([other, utxo("1", LAUNCH_DATUM_CBOR)], POLICY).settings).toEqual(
      LAUNCH_SETTINGS,
    );
  });

  it("fails without a Settings UTxO, or with two", () => {
    expect(() => readSettings([], POLICY)).toThrow(/found 0/);
    expect(() =>
      readSettings([utxo("1", LAUNCH_DATUM_CBOR, 0), utxo("1", LAUNCH_DATUM_CBOR, 1)], POLICY),
    ).toThrow(/found 2/);
  });

  it("fails with two NFTs or no inline datum", () => {
    expect(() => readSettings([utxo("2", LAUNCH_DATUM_CBOR)], POLICY)).toThrow(/exactly one/);
    expect(() => readSettings([utxo("1")], POLICY)).toThrow(/inline datum/);
  });

  it("fails on a fee above 3%", () => {
    const high = serializeData(
      mConStr0([
        cauceSettingsToData({ ...LAUNCH_SETTINGS, cauceFeeBps: 301n }),
        mConStr1([]),
        mConStr1([]),
      ]),
    );
    expect(() => readSettings([utxo("1", high)], POLICY)).toThrow(/out of bounds/);
  });
});

describe("Settings datum shape", () => {
  const withPending = (next: unknown, nextApply: unknown) =>
    serializeData(
      mConStr0([cauceSettingsToData(LAUNCH_SETTINGS), next as never, nextApply as never]),
    );

  it("accepts a pending proposal", () => {
    const pending = withPending(
      mConStr0([cauceSettingsToData({ ...LAUNCH_SETTINGS, poolFeeBps: 200n })]),
      mConStr0([1_800_000_000_000]),
    );
    expect(decodeSettingsDatum(pending)).toEqual(LAUNCH_SETTINGS);
  });

  it("refuses next or next_apply that aren't Options", () => {
    expect(() => decodeSettingsDatum(withPending(7, mConStr1([])))).toThrow(/next is not/);
    expect(() => decodeSettingsDatum(withPending(mConStr1([]), mConStr0([])))).toThrow(
      /next_apply/,
    );
    expect(() =>
      decodeSettingsDatum(withPending(mConStr1([]), mConStr0([mConStr0([])]))),
    ).toThrow(/integer/);
  });

  it("refuses a Settings UTxO that isn't at the Settings script", () => {
    const elsewhere = utxo("1", LAUNCH_DATUM_CBOR);
    elsewhere.output.address = settingsAddress("0b".repeat(28), 0);
    expect(() => readSettings([elsewhere], POLICY)).toThrow(/not at the Settings script/);
  });
});

describe("SETTINGS_APPLY_DELAY_MS", () => {
  it("defaults when unset or blank", () => {
    expect(parseApplyDelayMs(undefined)).toBe(DEFAULT_APPLY_DELAY_MS);
    expect(parseApplyDelayMs("")).toBe(DEFAULT_APPLY_DELAY_MS);
    expect(parseApplyDelayMs("  ")).toBe(DEFAULT_APPLY_DELAY_MS);
  });

  it("takes a positive whole number of milliseconds", () => {
    expect(parseApplyDelayMs("4000")).toBe(4000);
  });

  it("refuses zero, negatives, fractions and typos", () => {
    for (const bad of ["0", "-1", "1.5", "1h", "abc", "1e3"]) {
      expect(() => parseApplyDelayMs(bad)).toThrow(/positive whole number/);
    }
  });
});
