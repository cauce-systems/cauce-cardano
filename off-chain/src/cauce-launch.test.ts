import { randomBytes } from "node:crypto";

import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  checkRecord,
  checkTreasury,
  type DeploymentRecord,
  deployCauce,
  emptyRecord,
  parseKeyHash,
  pendingSteps,
  readmeTable,
  STEPS,
} from "./cauce-launch.js";
import { hasBundledBlueprint } from "./contract.js";
import { cauceDeployment } from "./pool.js";

const hex = (n: number) => randomBytes(n).toString("hex");
const treasury = serializeAddressObj(pubKeyAddress(hex(28)), 0);

function launched(): DeploymentRecord {
  const params = { networkId: 0 as const, settingsPolicy: hex(28), shareSeed: { txHash: hex(32), outputIndex: 0 }, relayer: hex(28), treasury };
  const d = cauceDeployment(params)!;
  return {
    network: "preprod",
    ...params,
    settingsAddress: "addr_test1settings",
    scripts: {
      settlementHash: d.settlementHash,
      settlementAddress: d.settlementAddress,
      poolHash: d.poolHash,
      poolAddress: d.poolAddress,
      sharePolicy: d.sharePolicy,
    },
    txs: { settings: hex(32), launch: hex(32) },
  };
}

describe("deployment record", () => {
  it("accepts a relayer key hash of 56 hex characters only", () => {
    const k = hex(28);
    expect(parseKeyHash(` ${k.toUpperCase()} `, "relayer")).toBe(k);
    expect(() => parseKeyHash(undefined, "relayer")).toThrow(/56 hex/);
    expect(() => parseKeyHash(hex(27), "relayer")).toThrow(/56 hex/);
    expect(() => parseKeyHash("addr_test1qpemals", "relayer")).toThrow(/56 hex/);
  });

  it("resumes at the first step that hasn't landed", () => {
    expect(pendingSteps(emptyRecord("preprod"))).toEqual(STEPS);
    expect(pendingSteps({ network: "preprod", txs: { settings: "a", launch: "b" } })).toEqual(["lock", "refund", "deposit"]);
  });

  it.runIf(hasBundledBlueprint())("matches the blueprint, and catches an address that doesn't", () => {
    const record = launched();
    expect(checkRecord(record)).toEqual([]);
    const edited = { ...record, scripts: { ...record.scripts!, poolAddress: "addr_test1wrong" } };
    expect(checkRecord(edited)).toEqual([expect.stringMatching(/^poolAddress: the record says addr_test1wrong/)]);
    expect(checkRecord(emptyRecord("preprod"))).toEqual(["The record has no launched instance yet"]);
  });

  it.runIf(hasBundledBlueprint())("is the relayer's RELAYER_CONFIG: it rebuilds the same instance", () => {
    const record = launched();
    const asConfig = JSON.parse(JSON.stringify(record));
    expect(cauceDeployment(asConfig)!.settlementAddress).toBe(record.scripts!.settlementAddress);
  });

  it.runIf(hasBundledBlueprint())("renders the README table with explorer links, one row per landed tx", () => {
    const record = launched();
    const table = readmeTable(record, (kind, id) => `https://preprod.cardanoscan.io/${kind}/${id}`);
    expect(table).toContain(`https://preprod.cardanoscan.io/address/${record.scripts!.settlementAddress}`);
    expect(table).toContain(`https://preprod.cardanoscan.io/tokenPolicy/${record.scripts!.sharePolicy}`);
    expect(table).toContain(`https://preprod.cardanoscan.io/tokenPolicy/${record.settingsPolicy}`);
    expect(table).toContain(`https://preprod.cardanoscan.io/transaction/${record.txs.launch}`);
    expect(table).not.toContain("| lock |");
    expect(() => readmeTable(emptyRecord("preprod"), () => "")).toThrow(/Nothing deployed/);
  });

  it("takes only a key address on the deployment's network as the treasury", () => {
    expect(checkTreasury(treasury, 0)).toBe(treasury);
    const mainnet = serializeAddressObj(pubKeyAddress(hex(28)), 1);
    expect(() => checkTreasury(mainnet, 0)).toThrow(/mainnet, not this network/);
    expect(() => checkTreasury(treasury, 1)).toThrow(/test network/);
    expect(() => checkTreasury("addr_test1nope", 0)).toThrow(/not a Cardano address/);
  });

  it("refuses to resume with another relayer: it is fixed into the scripts", async () => {
    const record = { ...emptyRecord("preprod"), relayer: hex(28), txs: { settings: hex(32) } };
    await expect(
      deployCauce({
        chain: {} as never,
        deployer: {} as never,
        networkId: 0,
        relayer: hex(28),
        treasury,
        record,
        progress: () => {},
      }),
    ).rejects.toThrow(/fixed into the scripts/);
  });
});
