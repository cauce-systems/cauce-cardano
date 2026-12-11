import { describe, expect, it } from "vitest";
import { chooseProviders, SETTLEMENT_TITLE } from "./select";

describe("choosing the providers adapter", () => {
  it("reads the gateway and the chain when both a gateway URL and the settlement validator are there", () => {
    expect(chooseProviders({ gatewayUrl: " http://127.0.0.1:4040 ", blueprintTitles: [SETTLEMENT_TITLE] })).toEqual({
      kind: "gateway",
      gatewayUrl: "http://127.0.0.1:4040",
    });
  });

  it("falls back to the sample data with no gateway URL", () => {
    expect(chooseProviders({ gatewayUrl: "", blueprintTitles: [SETTLEMENT_TITLE] }).kind).toBe("sample");
    expect(chooseProviders({ blueprintTitles: [SETTLEMENT_TITLE] }).kind).toBe("sample");
  });

  it("falls back to the sample data with no blueprint, or one without the settlement validator", () => {
    expect(chooseProviders({ gatewayUrl: "http://gw", blueprintTitles: null }).kind).toBe("sample");
    expect(chooseProviders({ gatewayUrl: "http://gw", blueprintTitles: ["pool.pool.spend"] }).kind).toBe("sample");
  });
});
