import {
  SETTINGS_TOKEN_NAME,
  smartWalletScript,
  smartWalletScriptAddress,
  spendingPeriodStateToData,
  walletDatumToData,
} from "@contracts-library/meshjs";
import {
  type Data,
  deserializeAddress,
  output,
  type OutputPart,
  pubKeyAddress,
  serializeAddressObj,
  serializeData,
  type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { checkLock } from "./mandate-wallet-deploy.js";
import {
  allowedPayments,
  continuationOf,
  DEMO_CAPS,
  feeOf,
  initialMandateDatum,
  isKeyAddress,
  lockOrderParts,
  LOCK_TTL_MS,
  lockWindow,
  type MandateCaps,
  mandateDatum,
  mandateScripts,
  nextPeriodState,
  orderDatumToData,
  orderLockLovelace,
  PERIOD_30_DAYS_MS,
  periodBudget,
  periodEnd,
  readPeriodState,
  scriptHashOf,
  settlementAddress,
  settlementScript,
} from "./mandate-wallet.js";
import { LAUNCH_SETTINGS } from "./settings.js";
import { openTabFromMandateParts, type SettlementDeployment, TAB_RESERVE, tabDatumToData } from "./settlement.js";

const AGENT = "a6e47a0000000000000000000000000000000000000000000000000a";
const OWNER = "0f0e000000000000000000000000000000000000000000000000000b";
const WALLET_SCRIPT = smartWalletScript({
  seedUtxo: { txHash: "22".repeat(32), outputIndex: 0 },
  settingsPolicy: "33".repeat(28),
  settingsTokenName: SETTINGS_TOKEN_NAME,
  walletTokenName: "6d616e64617465",
  admin: { kind: "key", hash: OWNER },
});
const WALLET = scriptHashOf(WALLET_SCRIPT);
const SETTLEMENT = "5e771e0000000000000000000000000000000000000000000000000d";
const OWNER_ADDRESS = serializeAddressObj(pubKeyAddress(OWNER), 0);
const WALLET_ADDRESS = smartWalletScriptAddress(WALLET_SCRIPT, 0);
const SETTLEMENT_ADDRESS = settlementAddress(SETTLEMENT, 0);
const ORDER_HASH = "ab".repeat(32);

const caps: MandateCaps = { perPurchaseMax: 10_000_000n, periodMax: 15_000_000n, periodMs: 60_000 };
const scripts = mandateScripts({
  walletHash: WALLET,
  caps,
  settlementHash: SETTLEMENT,
  extraAllowed: [{ kind: "key", hash: AGENT }],
});

function walletUtxo(period: number, accSpend: number, lovelace = "100000000"): UTxO {
  return {
    input: { txHash: "00".repeat(32), outputIndex: 0 },
    output: {
      address: WALLET_ADDRESS,
      amount: [
        { unit: "lovelace", quantity: lovelace },
        { unit: WALLET + "6d616e64617465", quantity: "1" },
      ],
      plutusData: serializeData(walletDatumToData(mandateDatum(scripts, { period, accSpend }))),
    },
  };
}

const settingsUtxo: UTxO = {
  input: { txHash: "11".repeat(32), outputIndex: 0 },
  output: { address: SETTLEMENT_ADDRESS, amount: [{ unit: "lovelace", quantity: "2000000" }] },
};

describe("mandate wallet configuration", () => {
  it("the demo caps let one maximal order through and about five per 30 days", () => {
    const maxLock = orderLockLovelace(LAUNCH_SETTINGS.maxOrderPrice, 100n, 100n);
    expect(maxLock).toBe(51_000_000n);
    expect(DEMO_CAPS.perPurchaseMax).toBe(maxLock);
    expect(DEMO_CAPS.periodMax).toBe(250_000_000n);
    expect(DEMO_CAPS.periodMs).toBe(PERIOD_30_DAYS_MS);
    expect(PERIOD_30_DAYS_MS).toBe(2_592_000_000);
  });

  it("allow-lists the settlement script first, then the agent, without duplicates", () => {
    const list = allowedPayments(SETTLEMENT, [
      { kind: "key", hash: AGENT },
      { kind: "key", hash: AGENT },
    ]);
    expect(list).toEqual([
      { kind: "script", hash: SETTLEMENT },
      { kind: "key", hash: AGENT },
    ]);
  });

  it("each cap and allow-list is its own script, pinned to the wallet", () => {
    const hashes = [scripts.perPurchase, scripts.period, scripts.allowList].map(scriptHashOf);
    expect(new Set(hashes).size).toBe(3);
    const other = mandateScripts({
      walletHash: "ff".repeat(28),
      caps,
      settlementHash: SETTLEMENT,
      extraAllowed: [{ kind: "key", hash: AGENT }],
    });
    expect(scriptHashOf(other.perPurchase)).not.toBe(hashes[0]);
    // A different allow-list is a different script.
    const noAgent = mandateScripts({ walletHash: WALLET, caps, settlementHash: SETTLEMENT, extraAllowed: [] });
    expect(scriptHashOf(noAgent.allowList)).not.toBe(hashes[2]);
    expect(scriptHashOf(noAgent.perPurchase)).toBe(hashes[0]);
  });

  it("refuses caps that make no sense", () => {
    const bad = (c: Partial<MandateCaps>) => () =>
      mandateScripts({ walletHash: WALLET, caps: { ...caps, ...c }, settlementHash: SETTLEMENT, extraAllowed: [] });
    expect(bad({ perPurchaseMax: 0n })).toThrow(/positive/);
    expect(bad({ periodMax: 5_000_000n })).toThrow(/at least/);
    expect(bad({ periodMs: 0 })).toThrow(/positive/);
  });

  it("starts with no period charged, and stateless scripts carry 0", () => {
    const datum = initialMandateDatum(scripts);
    expect(datum.depositors).toEqual([]);
    expect(datum.spenders.map((s) => s.scriptHash)).toEqual(
      [scripts.perPurchase, scripts.period, scripts.allowList].map(scriptHashOf),
    );
    expect(datum.spenders[0].data).toBe(0);
    expect(datum.spenders[1].data).toEqual(spendingPeriodStateToData({ period: 0, accSpend: 0 }));
    expect(datum.spenders[2].data).toBe(0);
  });

  it("reads the period state back from the wallet UTxO's datum", () => {
    expect(readPeriodState(walletUtxo(120_000, 7_000_000), scriptHashOf(scripts.period))).toEqual({
      period: 120_000,
      accSpend: 7_000_000,
    });
    expect(() => readPeriodState(walletUtxo(0, 0), "00".repeat(28))).toThrow(/no period state/);
  });
});

describe("periods", () => {
  it("periods are fixed buckets of POSIX time", () => {
    expect(periodEnd(0, 60_000)).toBe(60_000);
    expect(periodEnd(59_999, 60_000)).toBe(60_000);
    expect(periodEnd(60_000, 60_000)).toBe(120_000);
  });

  it("accumulates within a period and starts over in the next", () => {
    const first = nextPeriodState({ period: 0, accSpend: 0 }, 61_000, 60_000, 4n);
    expect(first).toEqual({ period: 120_000, accSpend: 4 });
    expect(nextPeriodState(first, 100_000, 60_000, 5n)).toEqual({ period: 120_000, accSpend: 9 });
    expect(nextPeriodState(first, 120_000, 60_000, 5n)).toEqual({ period: 180_000, accSpend: 5 });
    expect(() => nextPeriodState(first, 59_000, 60_000, 1n)).toThrow(/past period/);
  });

  it("the budget left counts only spends in the current period", () => {
    expect(periodBudget({ period: 120_000, accSpend: 9_000_000 }, 100_000, caps)).toEqual({
      spent: 9_000_000n,
      left: 6_000_000n,
    });
    expect(periodBudget({ period: 120_000, accSpend: 9_000_000 }, 130_000, caps).left).toBe(15_000_000n);
  });

  it("a lock window sits inside one period, or waits for the next", () => {
    // Starts 10 s back, because nodes check the start against a lagging tip.
    expect(lockWindow(75_000, 60_000)).toEqual({ from: 65_000, until: 120_000 });
    // Too close to the period's start to go 10 s back: wait until it can.
    expect(lockWindow(61_000, 60_000)).toEqual({ waitMs: 9_000 });
    // Less than 30 s left: wait for the next period, plus the 10 s.
    expect(lockWindow(100_000, 60_000)).toEqual({ waitMs: 30_000 });
    const month = lockWindow(1_000_000, PERIOD_30_DAYS_MS);
    expect(month).toEqual({ from: 990_000, until: 1_000_000 + 240_000 });
    // At least 60 s inside the devnet's 300 s horizon (#65).
    expect(LOCK_TTL_MS).toBeLessThanOrEqual(300_000 - 60_000);
    for (let now = 60_000; now < 120_000; now += 997) {
      const w = lockWindow(now, 60_000);
      if ("from" in w) {
        expect(periodEnd(w.from, 60_000)).toBe(120_000);
        expect(w.until).toBeLessThanOrEqual(120_000);
        expect(w.until - w.from).toBeGreaterThanOrEqual(30_000);
      }
    }
  });
});

describe("Order datum", () => {
  it("encodes Order as Constr 0 [buyer, order_hash, price, deadline]", () => {
    const data = orderDatumToData({
      buyer: OWNER_ADDRESS,
      orderHash: ORDER_HASH,
      price: 10_000_000n,
      deadline: 1_700_000_000_000n,
    });
    // d879 9f = Constr 0, indefinite fields. The buyer is Constr 0 [Constr 0
    // [key hash], Constr 1 []] (no stake credential).
    expect(serializeData(data)).toBe(
      "d8799f" +
        `d8799fd8799f581c${OWNER}ffd87a80ff` +
        `5820${ORDER_HASH}` +
        "1a00989680" +
        "1b0000018bcfe56800" +
        "ff",
    );
  });

  it("refuses a script buyer: refunds to the wallet could never be spent", () => {
    expect(isKeyAddress(OWNER_ADDRESS)).toBe(true);
    expect(isKeyAddress(WALLET_ADDRESS)).toBe(false);
    expect(() =>
      orderDatumToData({ buyer: WALLET_ADDRESS, orderHash: ORDER_HASH, price: 1n, deadline: 0n }),
    ).toThrow(/key address/);
  });

  it("refuses a malformed order hash or a non-positive price", () => {
    const order = { buyer: OWNER_ADDRESS, orderHash: ORDER_HASH, price: 1n, deadline: 0n };
    expect(() => orderDatumToData({ ...order, orderHash: "ab" })).toThrow(/32 bytes/);
    expect(() => orderDatumToData({ ...order, price: 0n })).toThrow(/positive/);
  });

  it("fees round up, as the validators compute them", () => {
    expect(feeOf(10_000_000n, 100n)).toBe(100_000n);
    expect(feeOf(1n, 100n)).toBe(1n);
    expect(orderLockLovelace(10_000_000n, 100n, 100n)).toBe(10_200_000n);
  });
});

describe("lock parts", () => {
  const base = {
    walletScript: WALLET_SCRIPT,
    walletSettingsUtxo: settingsUtxo,
    scripts,
    caps,
    agentKeyHash: AGENT,
    settlementAddress: SETTLEMENT_ADDRESS,
    order: { buyer: OWNER_ADDRESS, orderHash: ORDER_HASH, price: 5_000_000n, deadline: 0n },
    from: 125_000,
    until: 170_000,
  };

  it("pays the settlement script with an inline Order and carries the new period state", () => {
    const parts = lockOrderParts({ ...base, walletUtxo: walletUtxo(120_000, 9_000_000), lovelace: 5_100_000n });
    const flat = parts.flat(2) as { kind?: string }[];
    const outputs = (flat.filter((p) => p.kind === "output") as OutputPart[]).map((p) => p.output);
    const inline = (data: Data) =>
      output({ address: SETTLEMENT_ADDRESS, value: { lovelace: 2_000_000n }, datum: { type: "inline", data } })
        .output.plutus_data;
    expect(outputs).toHaveLength(2);
    expect(outputs[0].address).toBe(SETTLEMENT_ADDRESS);
    expect(outputs[0].amount.coin).toBe("5100000");
    expect(outputs[0].plutus_data).toEqual(inline(orderDatumToData(base.order)));
    expect(outputs[1].address).toBe(WALLET_ADDRESS);
    expect(outputs[1].amount.coin).toBe("94900000");
    // A later period: the accumulator starts over at this spend.
    const next = walletDatumToData(mandateDatum(scripts, { period: 180_000, accSpend: 5_100_000 }));
    expect(outputs[1].plutus_data).toEqual(inline(next));
    // Three withdraw-0s, one per spender script.
    expect(flat.filter((p) => p.kind === "withdrawal")).toHaveLength(3);
  });

  it("refuses an amount over the per-purchase cap, or over what is left of the period", () => {
    expect(() => lockOrderParts({ ...base, walletUtxo: walletUtxo(0, 0), lovelace: 10_000_001n })).toThrow(
      /per-purchase/,
    );
    expect(() =>
      lockOrderParts({ ...base, from: 121_000, walletUtxo: walletUtxo(180_000, 9_000_000), lovelace: 7_000_000n }),
    ).toThrow(/period cap/);
  });

  it("refuses a window across a period boundary and the wallet as buyer (not a key address)", () => {
    expect(() =>
      lockOrderParts({ ...base, until: 180_001, walletUtxo: walletUtxo(0, 0), lovelace: 1_000_000n }),
    ).toThrow(/one period/);
    expect(() =>
      lockOrderParts({
        ...base,
        order: { ...base.order, buyer: WALLET_ADDRESS },
        walletUtxo: walletUtxo(0, 0),
        lovelace: 1_000_000n,
      }),
    ).toThrow(/key address/);
  });

  it("refuses a lock that would leave the wallet below its minimum", () => {
    // 12 ADA in the wallet, 2 must stay: 10 can go, 10.000001 can't.
    expect(() => lockOrderParts({ ...base, walletUtxo: walletUtxo(0, 0, "12000000"), lovelace: 10_000_000n })).not.toThrow();
    expect(() =>
      lockOrderParts({ ...base, walletUtxo: walletUtxo(0, 0, "11999999"), lovelace: 10_000_000n }),
    ).toThrow(/must keep 2000000/);
  });

  it("sends tokens someone deposited into the wallet to the agent's change, not into the wallet again", () => {
    const junk = walletUtxo(0, 0);
    junk.output.amount.push(
      { unit: "ab".repeat(28) + "6a756e6b", quantity: "1000" },
      { unit: "cd".repeat(28), quantity: "5" },
    );
    const parts = lockOrderParts({ ...base, walletUtxo: junk, lovelace: 5_000_000n }).flat(2) as {
      kind?: string;
    }[];
    const outputs = (parts.filter((p) => p.kind === "output") as OutputPart[]).map((p) => p.output);
    const wallet = outputs.find((o) => o.address === WALLET_ADDRESS)!;
    expect(wallet.amount.coin).toBe("95000000");
    expect(wallet.amount.multiasset).toEqual({ [WALLET]: { "6d616e64617465": "1" } });
    // No part pays the junk anywhere: the builder returns it as the payer's change.
    expect(JSON.stringify(outputs)).not.toContain("6a756e6b");
    expect(continuationOf({ ...base, walletUtxo: junk, payout: { address: SETTLEMENT_ADDRESS, lovelace: 5_000_000n } }))
      .toMatchObject({ lovelace: 95_000_000n, nftUnit: WALLET + "6d616e64617465" });
  });
});

describe("checking a lock that landed", () => {
  const order = { buyer: OWNER_ADDRESS, orderHash: ORDER_HASH, price: 5_000_000n, deadline: 0n };
  const orderData = orderDatumToData(order);
  const params = {
    walletScript: WALLET_SCRIPT,
    walletUtxo: walletUtxo(0, 0),
    walletSettingsUtxo: settingsUtxo,
    scripts,
    caps,
    agentKeyHash: AGENT,
    from: 125_000,
    until: 170_000,
    payout: { address: SETTLEMENT_ADDRESS, lovelace: 5_100_000n, datum: orderData },
  };
  const expected = continuationOf(params);
  const TX = "77".repeat(32);
  const landed = (lovelace: bigint, period = 180_000, accSpend = 5_100_000): UTxO => ({
    input: { txHash: TX, outputIndex: 1 },
    output: {
      address: WALLET_ADDRESS,
      amount: [
        { unit: "lovelace", quantity: lovelace.toString() },
        { unit: expected.nftUnit, quantity: "1" },
      ],
      plutusData: serializeData(walletDatumToData(mandateDatum(scripts, { period, accSpend }))),
    },
  });
  const settlementOut = (txHash: string, lovelace: bigint, data: Data): UTxO => ({
    input: { txHash, outputIndex: 0 },
    output: {
      address: SETTLEMENT_ADDRESS,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
      plutusData: serializeData(data),
    },
  });
  const provider = (utxos: UTxO[]) =>
    ({ fetchAddressUTxOs: async () => utxos }) as unknown as Parameters<typeof checkLock>[0];
  const check = (wallet: UTxO, utxos: UTxO[]) =>
    checkLock(provider(utxos), {
      landed: wallet,
      expected,
      settlementAddress: SETTLEMENT_ADDRESS,
      lovelace: 5_100_000n,
      orderData,
    });

  it("passes when the wallet and the settlement output are what we built", async () => {
    await expect(check(landed(94_900_000n), [settlementOut(TX, 5_100_000n, orderData)])).resolves.toBeUndefined();
  });

  it("fails on another value, another period state, or no matching settlement output", async () => {
    const ok = [settlementOut(TX, 5_100_000n, orderData)];
    await expect(check(landed(94_000_000n), ok)).rejects.toThrow(/value/);
    await expect(check(landed(94_900_000n, 180_000, 1), ok)).rejects.toThrow(/datum/);
    await expect(check(landed(94_900_000n), [settlementOut("88".repeat(32), 5_100_000n, orderData)])).rejects.toThrow(
      /found 0/,
    );
    const otherOrder = orderDatumToData({ ...order, price: 6_000_000n });
    await expect(check(landed(94_900_000n), [settlementOut(TX, 5_100_000n, otherOrder)])).rejects.toThrow(/found 0/);
  });
});

describe("settlement binding", () => {
  it.runIf(hasBundledBlueprint())("applies the settlement parameters from the blueprint", () => {
    const params = {
      settingsPolicy: "aa".repeat(28),
      relayer: "bb".repeat(28),
      poolAddress: settlementAddress("cc".repeat(28), 0),
    };
    const a = settlementScript(params);
    const b = settlementScript({ ...params, relayer: "dd".repeat(28) });
    expect(a).not.toBeNull();
    expect(scriptHashOf(a!)).not.toBe(scriptHashOf(b!));
    expect(deserializeAddress(settlementAddress(scriptHashOf(a!), 0)).scriptHash).toBe(scriptHashOf(a!));
  });

  it.runIf(!hasBundledBlueprint())("degrades to null without a blueprint", () => {
    expect(settlementScript({ settingsPolicy: "", relayer: "", poolAddress: "" })).toBeNull();
  });
});

describe("open a tab from the wallet", () => {
  const PAYEE = serializeAddressObj(pubKeyAddress("9a".repeat(28)), 0);
  const deployment = { settlementAddress: SETTLEMENT_ADDRESS, poolAddress: serializeAddressObj(pubKeyAddress("7b".repeat(28)), 0) } as SettlementDeployment;
  const base = {
    walletScript: WALLET_SCRIPT,
    walletSettingsUtxo: settingsUtxo,
    scripts,
    caps,
    agentKeyHash: AGENT,
    deployment,
    owner: OWNER_ADDRESS,
    agentVkey: "ab".repeat(32),
    payee: PAYEE,
    balance: 5_000_000n,
    from: 125_000,
    until: 170_000,
    expiry: 400_000n,
  };

  it("pays the tab into settlement with a Tab datum whose tab_id is the wallet UTxO it spends", () => {
    const wallet = walletUtxo(120_000, 9_000_000);
    const parts = openTabFromMandateParts({ ...base, walletUtxo: wallet }).flat(2) as { kind?: string }[];
    const outputs = (parts.filter((p) => p.kind === "output") as OutputPart[]).map((p) => p.output);
    expect(outputs).toHaveLength(2);
    expect(outputs[0].address).toBe(SETTLEMENT_ADDRESS);
    expect(outputs[0].amount.coin).toBe((TAB_RESERVE + 5_000_000n).toString());
    const datum = tabDatumToData({ owner: OWNER_ADDRESS, agentVkey: base.agentVkey, payee: PAYEE, tabId: wallet.input, claimed: 0n, fees: 0n, expiry: 400_000n });
    const inline = output({ address: SETTLEMENT_ADDRESS, value: { lovelace: 2_000_000n }, datum: { type: "inline", data: datum } }).output.plutus_data;
    expect(outputs[0].plutus_data).toEqual(inline);
    expect(outputs[1].address).toBe(WALLET_ADDRESS); // the wallet continues, minus the tab's money
    expect(outputs[1].amount.coin).toBe((100_000_000n - TAB_RESERVE - 5_000_000n).toString());
  });

  it("is bound by the wallet's caps: a tab can't hold more than one purchase, or the rest of the period", () => {
    // per-purchase cap 10 ADA: 3 reserve + 7 balance fits, 3 + 7.000001 doesn't
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: walletUtxo(0, 0), balance: 7_000_000n })).not.toThrow();
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: walletUtxo(0, 0), balance: 7_000_001n })).toThrow(/per-purchase cap/);
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: walletUtxo(180_000, 9_000_000), balance: 7_000_000n, from: 125_000 })).toThrow(/period cap/);
  });

  it("refuses an owner that isn't a key address, a payee that is another script, a bad key and an expiry inside the window", () => {
    const wallet = walletUtxo(0, 0);
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: wallet, owner: WALLET_ADDRESS })).toThrow(/owner must be a key address/);
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: wallet, payee: SETTLEMENT_ADDRESS })).toThrow(/payee must be a key address/);
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: wallet, agentVkey: "ab" })).toThrow(/32 bytes/);
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: wallet, expiry: 170_000n })).toThrow(/expiry must be after/);
    expect(() => openTabFromMandateParts({ ...base, walletUtxo: wallet, balance: 0n })).toThrow(/positive balance/);
  });
});
