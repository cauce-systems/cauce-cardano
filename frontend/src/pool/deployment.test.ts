import preprodRecord from "cauce-cardano-off-chain/deployments/preprod.json";
import { describe, expect, it } from "vitest";
import { type DeploymentRecord, resolvePoolDeployment } from "./deployment";

const record = preprodRecord as DeploymentRecord;
const preprod = { network: "preprod", label: "preprod" } as const;

describe("resolvePoolDeployment", () => {
  it("rebuilds the preprod pool from the committed record and the bundled blueprint", () => {
    const resolved = resolvePoolDeployment(preprod, { preprod: record });
    expect("deployment" in resolved).toBe(true);
    if (!("deployment" in resolved)) return;
    expect(resolved.deployment.poolAddress).toBe(record.scripts?.poolAddress);
    expect(resolved.deployment.sharePolicy).toBe(record.scripts?.sharePolicy);
  });

  it("falls back on a network with no pool deployed", () => {
    expect(resolvePoolDeployment({ network: "preview", label: "preview" }, { preprod: record })).toEqual({
      reason: "No pool is deployed on preview.",
    });
  });

  it("falls back on a local devnet, which has no committed record", () => {
    expect(resolvePoolDeployment({ network: "preprod", label: "devnet" }, { preprod: record })).toHaveProperty("reason");
  });

  it("falls back when the record has no pool address", () => {
    const partial = { ...record, scripts: { ...record.scripts, poolAddress: undefined } };
    expect(resolvePoolDeployment(preprod, { preprod: partial })).toHaveProperty("reason");
  });

  it("falls back when no blueprint was bundled (golden rule 2)", () => {
    expect(resolvePoolDeployment(preprod, { preprod: record }, () => null)).toEqual({
      reason: "The off-chain library was built without a blueprint (build on-chain/ first).",
    });
  });

  it("falls back when the blueprint no longer builds the deployed scripts", () => {
    const moved = { ...record, scripts: { ...record.scripts, poolHash: "00".repeat(28) } };
    expect(resolvePoolDeployment(preprod, { preprod: moved })).toHaveProperty("reason");
  });

  it("falls back when the record is for another network", () => {
    expect(resolvePoolDeployment(preprod, { preprod: { ...record, network: "preview" } })).toHaveProperty("reason");
  });
});
