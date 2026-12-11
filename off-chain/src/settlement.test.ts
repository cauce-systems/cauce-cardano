import { POINTS_OUTPUT_LOVELACE, POINTS_TOKEN_NAME_HEX, pointsUnit } from "./points.js";
import {
  type Data,
  deserializeDatum,
  mConStr0,
  type OutputPart,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
  type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { feeOf, orderDatumToData, type OrderDatum, orderLockLovelace } from "./mandate-wallet.js";
import { cauceDeployment } from "./pool.js";
import { LAUNCH_SETTINGS } from "./settings.js";
import {
  addressFromData,
  cancelParts,
  claimParts,
  claimSplit,
  closeParts,
  decodeSettlementDatum,
  FEE_ENVELOPE,
  lockParts,
  openTabParts,
  type OrderUtxo,
  payoutTag,
  readSettlementUtxos,
  refundParts,
  releaseParts,
  type SettlementDeployment,
  settlementRedeemer,
  TAB_RESERVE,
  type TabDatum,
  tabDatumToData,
  type TabUtxo,
  windowAfter,
  windowBefore,
} from "./settlement.js";
import { agentVkeyOf, signVoucher } from "./voucher-sign.js";
import { addressToData } from "./voucher.js";

// MeshJS checks a spent UTxO's address against the script, so the parts are
// built with a real instance from the bundled blueprint; without one, the
// tests that spend from settlement skip.
const DEPLOYMENT: SettlementDeployment =
  cauceDeployment({
    networkId: 0,
    settingsPolicy: "33".repeat(28),
    shareSeed: { txHash: "5e".repeat(32), outputIndex: 0 },
    relayer: "4e1a7e0000000000000000000000000000000000000000000000000a",
    treasury: serializeAddressObj(pubKeyAddress("7e".repeat(28)), 0),
  }) ?? {
    networkId: 0,
    settingsPolicy: "33".repeat(28),
    relayer: "4e1a7e0000000000000000000000000000000000000000000000000a",
    poolAddress: serializeAddressObj(scriptAddress("cc".repeat(28)), 0),
    settlementScript: { code: "00", version: "V3" },
    settlementHash: "5e771e0000000000000000000000000000000000000000000000000d",
    settlementAddress: serializeAddressObj(scriptAddress("5e771e0000000000000000000000000000000000000000000000000d"), 0),
  };
const spends = hasBundledBlueprint();
const SETTLEMENT_HASH = DEPLOYMENT.settlementHash;
const BUYER = serializeAddressObj(pubKeyAddress("b0".repeat(28), "5c".repeat(28)), 0);
const PROVIDER = serializeAddressObj(pubKeyAddress("aa".repeat(28)), 0);
const POOL = DEPLOYMENT.poolAddress;
const SETTLEMENT = DEPLOYMENT.settlementAddress;
const SETTINGS_UTXO = utxo("5e", 0, serializeAddressObj(scriptAddress("33".repeat(28)), 0), 2_000_000n);
const AGENT_SEED = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
const NOW = 1_800_000_000_000;

function utxo(tx: string, index: number, address: string, lovelace: bigint, datum?: Data): UTxO {
  return {
    input: { txHash: tx.repeat(32 / (tx.length / 2)), outputIndex: index },
    output: {
      address,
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

const ORDER: OrderDatum = { buyer: BUYER, orderHash: "0d".repeat(32), price: 10_000_000n, deadline: BigInt(NOW + 60_000) };
const ORDER_UTXO: OrderUtxo = {
  utxo: utxo("0a", 0, SETTLEMENT, 10_200_000n, orderDatumToData(ORDER)),
  order: ORDER,
  lovelace: 10_200_000n,
};

function tabUtxo(tab: Partial<TabDatum> = {}, lovelace = 23_000_000n): TabUtxo {
  const datum: TabDatum = {
    owner: BUYER,
    agentVkey: agentVkeyOf(AGENT_SEED),
    payee: PROVIDER,
    tabId: { txHash: "7a".repeat(32), outputIndex: 1 },
    claimed: 0n,
    fees: 0n,
    expiry: BigInt(NOW + 3_600_000),
    ...tab,
  };
  return { utxo: utxo("0b", 0, SETTLEMENT, lovelace, tabDatumToData(datum)), tab: datum, lovelace };
}

describe("settlement data", () => {
  it("encodes the redeemers in the Aiken constructor order", () => {
    expect(serializeData(settlementRedeemer.release("ab".repeat(32)))).toBe(`d8799f5820${"ab".repeat(32)}ff`);
    expect(serializeData(settlementRedeemer.refund())).toBe("d87a80");
    expect(serializeData(settlementRedeemer.cancel())).toBe("d87b80");
    expect(serializeData(settlementRedeemer.claim(5n, "cd".repeat(64)))).toBe(`d87c9f055840${"cd".repeat(64)}ff`);
    expect(serializeData(settlementRedeemer.close())).toBe("d87d80");
  });

  it("tags a payout with the input it settles and Cauce's fee", () => {
    const tag = payoutTag({ txHash: "11".repeat(32), outputIndex: 2 }, 100_000n);
    expect(tag).toEqual(mConStr0([mConStr0(["11".repeat(32), 2n]), 100_000n]));
  });

  it("reads back an Order and a Tab as written", () => {
    const tab = tabUtxo().tab;
    expect(decodeSettlementDatum(serializeData(orderDatumToData(ORDER)), 0)).toEqual({ kind: "order", order: ORDER });
    expect(decodeSettlementDatum(serializeData(tabDatumToData(tab)), 0)).toEqual({ kind: "tab", tab });
  });

  it("turns Address data back into the same bech32, script and stake credentials included", () => {
    for (const address of [BUYER, PROVIDER, POOL]) {
      expect(addressFromData(deserializeDatum(serializeData(addressToData(address))), 0)).toBe(address);
    }
  });

  it("reads a malformed order or tab as the validator does, so it can still be settled", () => {
    const odd = { ...ORDER, orderHash: "0d" };
    expect(decodeSettlementDatum(serializeData(mConStr0([addressToData(BUYER), "0d", 5n, 9n])), 0)).toEqual({
      kind: "order",
      order: { ...odd, price: 5n, deadline: 9n },
    });
  });

  it("sorts settlement UTxOs into orders, tabs, and what it can't read", () => {
    const stray = utxo("0c", 0, SETTLEMENT, 2_000_000n, mConStr0([1n]));
    const elsewhere = utxo("0d", 0, POOL, 2_000_000n, orderDatumToData(ORDER));
    const read = readSettlementUtxos([ORDER_UTXO.utxo, tabUtxo().utxo, stray, elsewhere], SETTLEMENT_HASH, 0);
    expect(read.orders).toHaveLength(1);
    expect(read.tabs).toHaveLength(1);
    expect(read.unreadable.map((u) => u.utxo)).toEqual([stray, elsewhere]);
  });
});

describe("validity windows", () => {
  it("ends a Release or Claim by the deadline, and refuses one past it", () => {
    expect(windowBefore(NOW, BigInt(NOW + 30_000)).until).toBe(NOW + 30_000);
    expect(() => windowBefore(NOW, BigInt(NOW))).toThrow(/Too late/);
  });

  it("starts a Refund or Close strictly after the deadline, and says how long to wait", () => {
    expect(windowAfter(NOW, BigInt(NOW - 60_000)).from).toBe(NOW - 60_000 + 1);
    expect(() => windowAfter(NOW, BigInt(NOW + 20_000))).toThrow(/Too early.*31 s/);
  });

  // Yaci's devnet (k = 100, f = 1, 1 s slots) knows slot times only 3k/f =
  // 300 s past its tip. Its built-in node (yano) rejects a later upper bound
  // with PastHorizon (#65). The horizon counts from the tip, which lags the
  // clock, so every window ends at least 60 s inside it.
  it("ends every window at most 240 s after now, however far the deadline is", () => {
    const far = BigInt(NOW + 24 * 60 * 60 * 1000);
    expect(windowBefore(NOW, far).until - NOW).toBeLessThanOrEqual(300_000 - 60_000);
    expect(windowAfter(NOW, BigInt(NOW - 60_000)).until - NOW).toBeLessThanOrEqual(300_000 - 60_000);
  });
});

describe("orders", () => {
  it("locks price plus both fees, and refuses less or a price over the cap", () => {
    const least = 10_000_000n + 2n * feeOf(10_000_000n, 100n);
    const parts = lockParts({ settlementAddress: SETTLEMENT, order: ORDER, lovelace: least, settings: LAUNCH_SETTINGS, now: NOW });
    expect(outputsOf(parts)).toEqual([
      { address: SETTLEMENT, lovelace: least, datum: serializeData(orderDatumToData(ORDER)) },
    ]);
    expect(() =>
      lockParts({ settlementAddress: SETTLEMENT, order: ORDER, lovelace: least - 1n, settings: LAUNCH_SETTINGS, now: NOW }),
    ).toThrow(/at least/);
    expect(() =>
      lockParts({
        settlementAddress: SETTLEMENT,
        order: { ...ORDER, price: 51_000_000n },
        lovelace: 60_000_000n,
        settings: LAUNCH_SETTINGS,
        now: NOW,
      }),
    ).toThrow(/over the cap/);
  });

  it("refuses a buyer that is a script, a price that isn't positive, and a deadline already past", () => {
    const lock = (order: OrderDatum) =>
      lockParts({ settlementAddress: SETTLEMENT, order, lovelace: 20_000_000n, settings: LAUNCH_SETTINGS, now: NOW });
    expect(() => lock({ ...ORDER, buyer: POOL })).toThrow(/key address/);
    expect(() => lock({ ...ORDER, price: 0n })).toThrow(/positive/);
    expect(() => lock({ ...ORDER, deadline: BigInt(NOW) })).toThrow(/already passed/);
  });

  it.runIf(spends)("releases the whole order to the pool, tagged with Cauce's fee, signed by the relayer", () => {
    const parts = releaseParts({
      deployment: DEPLOYMENT,
      order: ORDER_UTXO,
      settingsUtxo: SETTINGS_UTXO,
      settings: LAUNCH_SETTINGS,
      baseTxHash: "ba".repeat(32),
      now: NOW,
    });
    expect(outputsOf(parts)).toEqual([
      { address: POOL, lovelace: 10_200_000n, datum: serializeData(payoutTag(ORDER_UTXO.utxo.input, 100_000n)) },
    ]);
    const flat = parts.flat(2) as { kind?: string }[];
    expect(flat.map((p) => p.kind)).toEqual(["guard", "validity", "spend", "referenceInput", "output"]);
  });

  it.runIf(spends)("refuses to release an order short of its fees or after its deadline", () => {
    const base = {
      deployment: DEPLOYMENT,
      settingsUtxo: SETTINGS_UTXO,
      settings: LAUNCH_SETTINGS,
      baseTxHash: "ba".repeat(32),
    };
    expect(() => releaseParts({ ...base, order: { ...ORDER_UTXO, lovelace: 10_199_999n }, now: NOW })).toThrow(/less than price plus fees/);
    expect(() => releaseParts({ ...base, order: ORDER_UTXO, now: NOW + 60_000 })).toThrow(/Too late/);
  });

  it.runIf(spends)("refunds after the deadline and cancels at any time, the whole order to the buyer", () => {
    const tag = serializeData(payoutTag(ORDER_UTXO.utxo.input, 0n));
    const back = [{ address: BUYER, lovelace: 10_200_000n, datum: tag }];
    expect(outputsOf(refundParts({ deployment: DEPLOYMENT, order: ORDER_UTXO, now: NOW + 120_000 }))).toEqual(back);
    expect(() => refundParts({ deployment: DEPLOYMENT, order: ORDER_UTXO, now: NOW })).toThrow(/Too early/);
    expect(outputsOf(cancelParts({ deployment: DEPLOYMENT, order: ORDER_UTXO }))).toEqual(back);
  });
});

describe("tabs", () => {
  const idUtxo = utxo("1d", 3, BUYER, 50_000_000n);
  const open = {
    deployment: DEPLOYMENT,
    idUtxo,
    owner: BUYER,
    agentVkey: agentVkeyOf(AGENT_SEED),
    payee: PROVIDER,
    balance: 20_000_000n,
    expiry: BigInt(NOW + 3_600_000),
    now: NOW,
  };

  it("opens a tab named after the input it spends, holding the reserve plus the balance", () => {
    const [out] = outputsOf(openTabParts(open));
    expect(out.address).toBe(SETTLEMENT);
    expect(out.lovelace).toBe(TAB_RESERVE + 20_000_000n);
    const read = decodeSettlementDatum(out.datum as string, 0);
    expect(read).toEqual({
      kind: "tab",
      tab: { owner: BUYER, agentVkey: open.agentVkey, payee: PROVIDER, tabId: idUtxo.input, claimed: 0n, fees: 0n, expiry: open.expiry },
    });
  });

  it("refuses a script owner, a script payee other than the pool, and a malformed agent key", () => {
    expect(() => openTabParts({ ...open, owner: POOL })).toThrow(/owner must be a key address/);
    expect(() => openTabParts({ ...open, payee: SETTLEMENT })).toThrow(/payee must be a key address or the pool/);
    expect(() => openTabParts({ ...open, payee: POOL })).not.toThrow();
    expect(() => openTabParts({ ...open, agentVkey: "ab" })).toThrow(/32 bytes/);
    expect(() => openTabParts({ ...open, expiry: BigInt(NOW) })).toThrow(/already passed/);
  });

  it("splits a claim: a provider gets 99% and the tab accrues 1%, the pool gets 100% tagged", () => {
    const tab = tabUtxo().tab;
    expect(claimSplit(tab, 5_000_000n, 100n, POOL)).toEqual({
      delta: 5_000_000n,
      cauceFee: 50_000n,
      out: 4_950_000n,
      accrued: 50_000n,
      toPool: false,
    });
    expect(claimSplit({ ...tab, payee: POOL }, 5_000_000n, 100n, POOL)).toMatchObject({ out: 5_000_000n, accrued: 0n, toPool: true });
  });

  it.runIf(spends)("claims a signed voucher: the payout tagged, the tab continuing with claimed and fees", () => {
    const tab = tabUtxo({ claimed: 2_000_000n, fees: 20_000n });
    const amount = 7_000_000n;
    const signature = signVoucher(
      { scriptHash: SETTLEMENT_HASH, payee: PROVIDER, tabId: tab.tab.tabId, amount },
      AGENT_SEED,
    );
    const parts = claimParts({
      deployment: DEPLOYMENT,
      tab,
      settingsUtxo: SETTINGS_UTXO,
      settings: LAUNCH_SETTINGS,
      amount,
      signature,
      now: NOW,
    });
    const next = { ...tab.tab, claimed: amount, fees: 20_000n + 50_000n };
    expect(outputsOf(parts)).toEqual([
      { address: PROVIDER, lovelace: 4_950_000n, datum: serializeData(payoutTag(tab.utxo.input, 0n)) },
      { address: SETTLEMENT, lovelace: 23_000_000n - 4_950_000n, datum: serializeData(tabDatumToData(next)) },
    ]);
  });

  it.runIf(spends)("refuses an old voucher, a payout under the envelope, and a claim that eats the reserve", () => {
    const base = { deployment: DEPLOYMENT, settingsUtxo: SETTINGS_UTXO, settings: LAUNCH_SETTINGS, signature: "00".repeat(64), now: NOW };
    const tab = tabUtxo({ claimed: 5_000_000n });
    expect(() => claimParts({ ...base, tab, amount: 5_000_000n })).toThrow(/isn't above/);
    expect(() => claimParts({ ...base, tab, amount: 5_000_000n + FEE_ENVELOPE })).toThrow(/wait for more vouchers/);
    expect(() => claimParts({ ...base, tab: tabUtxo({}, 6_000_000n), amount: 5_000_000n })).toThrow(/can't cover/);
    expect(() => claimParts({ ...base, tab, amount: 9_000_000n, now: NOW + 3_600_000 })).toThrow(/Too late/);
    // A malformed tab can only be closed.
    expect(() => claimParts({ ...base, tab: tabUtxo({ agentVkey: "ab" }), amount: 9_000_000n })).toThrow(/only be closed/);
    expect(() => claimParts({ ...base, tab: tabUtxo({ payee: SETTLEMENT }), amount: 9_000_000n })).toThrow(/only be closed/);
  });

  it.runIf(spends)("closes after expiry: owed fees to the pool in at least an envelope, the rest to the owner", () => {
    const after = NOW + 3_700_000;
    const tab = tabUtxo({ claimed: 5_000_000n, fees: 50_000n }, 18_050_000n);
    expect(outputsOf(closeParts({ deployment: DEPLOYMENT, tab, now: after }))).toEqual([
      { address: POOL, lovelace: FEE_ENVELOPE, datum: serializeData(payoutTag(tab.utxo.input, 50_000n)) },
      { address: BUYER, lovelace: 18_050_000n - FEE_ENVELOPE, datum: serializeData(payoutTag(tab.utxo.input, 0n)) },
    ]);
    const clean = tabUtxo({}, 23_000_000n);
    expect(outputsOf(closeParts({ deployment: DEPLOYMENT, tab: clean, now: after }))).toEqual([
      { address: BUYER, lovelace: 23_000_000n, datum: serializeData(payoutTag(clean.utxo.input, 0n)) },
    ]);
    expect(() => closeParts({ deployment: DEPLOYMENT, tab: clean, now: NOW })).toThrow(/Too early/);
  });
});

describe("points (#30)", () => {
  const UNIT = pointsUnit(SETTLEMENT_HASH);
  const withPoints = (points: bigint, lovelace: bigint): OrderUtxo => {
    const u = utxo("0b", 0, SETTLEMENT, lovelace, orderDatumToData(ORDER));
    u.output.amount.push({ unit: UNIT, quantity: points.toString() });
    return { utxo: u, order: ORDER, lovelace };
  };
  const release = (order: OrderUtxo, earn?: boolean) =>
    releaseParts({
      deployment: DEPLOYMENT,
      order,
      settingsUtxo: SETTINGS_UTXO,
      settings: LAUNCH_SETTINGS,
      baseTxHash: "ba".repeat(32),
      now: NOW,
      earn,
    });
  const mints = (parts: unknown[]) =>
    ((parts as unknown[]).flat(2) as { kind?: string; assets?: Record<string, string> }[])
      .filter((p) => p?.kind === "mint")
      .map((p) => p.assets);

  it("locks with points: the discount comes off Cauce's fee only, and the points ride in the order", () => {
    // 10 points take 0.05 ADA off the 0.1 ADA fee.
    const least = orderLockLovelace(10_000_000n, 100n, 100n, 10n);
    expect(least).toBe(10_200_000n - 50_000n);
    const lock = (lovelace: bigint, points: bigint) =>
      lockParts({ settlementAddress: SETTLEMENT, settlementHash: SETTLEMENT_HASH, order: ORDER, lovelace, points, settings: LAUNCH_SETTINGS, now: NOW });
    expect(outputsOf(lock(least, 10n))).toEqual([
      { address: SETTLEMENT, lovelace: least, datum: serializeData(orderDatumToData(ORDER)) },
    ]);
    expect(JSON.stringify(lock(least, 10n), (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toContain(POINTS_TOKEN_NAME_HEX);
    expect(() => lock(least - 1n, 10n)).toThrow(/points' discount/);
    // Never below price plus the pool's fee.
    expect(orderLockLovelace(10_000_000n, 100n, 100n, 1_000n)).toBe(10_100_000n);
    expect(() => lock(least, -1n)).toThrow(/negative/);
    // 20 points cancel the 0.1 ADA fee; a 21st would be burned for nothing.
    expect(() => lock(10_100_000n, 21n)).toThrow(/more than this order can use/);
    expect(outputsOf(lock(10_100_000n, 20n))).toHaveLength(1);
  });

  it.runIf(spends)("releases an order holding points: discounted tag, points burned, not sent to the pool", () => {
    const order = withPoints(10n, 10_150_000n);
    const parts = release(order, true);
    expect(outputsOf(parts)).toEqual([
      { address: POOL, lovelace: 10_150_000n, datum: serializeData(payoutTag(order.utxo.input, 50_000n)) },
    ]);
    expect(mints(parts)).toEqual([{ [POINTS_TOKEN_NAME_HEX]: "-10" }]);
    expect(() => release(withPoints(10n, 10_149_999n))).toThrow(/less than price plus fees/);
  });

  it.runIf(spends)("earns points to the buyer only when asked, and never on an order holding points", () => {
    const earning = release(ORDER_UTXO, true);
    expect(mints(earning)).toEqual([{ [POINTS_TOKEN_NAME_HEX]: "10" }]);
    expect(outputsOf(earning).map((o) => [o.address, o.lovelace])).toEqual([
      [POOL, 10_200_000n],
      [BUYER, POINTS_OUTPUT_LOVELACE],
    ]);
    expect(mints(release(ORDER_UTXO))).toEqual([]);
    expect(mints(release(ORDER_UTXO, false))).toEqual([]);
  });
});
