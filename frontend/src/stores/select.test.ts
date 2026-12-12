import { describe, expect, it } from "vitest";
import { chooseStores } from "./select";

describe("choosing the stores adapter", () => {
  it("reads the seller and the relayer when both URLs are set", () => {
    expect(chooseStores({ storesUrl: " http://127.0.0.1:5000/ ", relayerUrl: "http://127.0.0.1:4030" })).toEqual({
      kind: "live",
      storesUrl: "http://127.0.0.1:5000",
      relayerUrl: "http://127.0.0.1:4030",
    });
  });

  it("falls back to the sample data when either is blank, missing or not an http(s) URL", () => {
    expect(chooseStores({ storesUrl: "", relayerUrl: "http://r" }).kind).toBe("sample");
    expect(chooseStores({ storesUrl: "http://s", relayerUrl: "" }).kind).toBe("sample");
    expect(chooseStores({}).kind).toBe("sample");
    expect(chooseStores({ storesUrl: "javascript:alert(1)", relayerUrl: "http://r" }).kind).toBe("sample");
    expect(chooseStores({ storesUrl: "nonsense", relayerUrl: "http://r" }).kind).toBe("sample");
  });
});
