import { describe, expect, it } from "vitest";
import { resolveChainConfig } from "./config";

describe("resolveChainConfig", () => {
  it("defaults to preprod over Koios when nothing is set", () => {
    expect(resolveChainConfig({})).toEqual({
      network: "preprod",
      label: "preprod",
      provider: { kind: "koios", url: "https://preprod.koios.rest/api/v1" },
    });
  });

  it("uses Blockfrost when a project ID is set", () => {
    const c = resolveChainConfig({
      CARDANO_NETWORK: "preprod",
      VITE_BLOCKFROST_PROJECT_ID: "preprodABC",
    });
    expect(c.provider).toEqual({
      kind: "blockfrost",
      url: "https://cardano-preprod.blockfrost.io/api/v0",
      projectId: "preprodABC",
    });
  });

  it("prefers a local devnet over any key", () => {
    const c = resolveChainConfig({
      INDEXER_URL: "http://localhost:8080/api/v1/",
      VITE_BLOCKFROST_PROJECT_ID: "preprodABC",
    });
    expect(c.provider).toEqual({
      kind: "devnet",
      url: "http://localhost:8080/api/v1/",
    });
  });

  it("rejects an unknown network", () => {
    expect(() => resolveChainConfig({ CARDANO_NETWORK: "testnet" })).toThrow(
      /CARDANO_NETWORK/,
    );
  });
});

describe("chain label", () => {
  it("says devnet when a local devnet answers", () => {
    expect(
      resolveChainConfig({ CARDANO_NETWORK: "preprod", INDEXER_URL: "http://localhost:8080/api/v1/" }).label,
    ).toBe("devnet");
  });

  it("is the network otherwise", () => {
    expect(resolveChainConfig({ CARDANO_NETWORK: "preview" }).label).toBe("preview");
  });
});
