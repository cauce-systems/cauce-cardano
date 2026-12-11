import { describe, expect, it } from "vitest";
import { bech32Encode, displayAddress, expectedNetworkId, listWallets, shortAddress } from "./cip30";

describe("bech32Encode (BIP-173 vectors)", () => {
  it("encodes an empty payload", () => {
    expect(bech32Encode("a", new Uint8Array())).toBe("a12uel5l");
  });
  it("encodes bytes", () => {
    // BIP-173 valid vector "abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw" carries the
    // 5-bit values 0..31, which are these 20 bytes.
    const bytes = new Uint8Array([0x00, 0x44, 0x32, 0x14, 0xc7, 0x42, 0x54, 0xb6, 0x35, 0xcf, 0x84, 0x65, 0x3a, 0x56, 0xd7, 0xc6, 0x75, 0xbe, 0x77, 0xdf]);
    expect(bech32Encode("abcdef", bytes)).toBe("abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw");
  });
});

describe("displayAddress: CIP-30 hex address → bech32", () => {
  it("uses addr_test for a testnet header and addr for mainnet", () => {
    // header 0x60 = enterprise address on network 0; 28-byte key hash of zeros
    const testnet = "60" + "00".repeat(28);
    const mainnet = "61" + "00".repeat(28);
    expect(displayAddress(testnet)).toMatch(/^addr_test1/);
    expect(displayAddress(mainnet)).toMatch(/^addr1/);
  });
  it("doesn't invent a bech32 address for a Byron address", () => {
    const byron = "82d818582183581c" + "00".repeat(28) + "a0001a00000000";
    expect(displayAddress(byron)).toBe(byron);
  });
  it("falls back to the raw value when it isn't hex", () => {
    expect(displayAddress("addr_test1already")).toBe("addr_test1already");
  });
});

describe("shortAddress", () => {
  it("keeps the start and the end", () => {
    expect(shortAddress("addr_test1qpzry9x8gf2tvdw0s3jn54khce6mua7l")).toBe("addr_test1qp…6mua7l");
  });
});

describe("expectedNetworkId", () => {
  it("is 0 for test networks and 1 for mainnet (CIP-30 getNetworkId)", () => {
    expect(expectedNetworkId("preprod")).toBe(0);
    expect(expectedNetworkId("preview")).toBe(0);
    expect(expectedNetworkId("mainnet")).toBe(1);
  });
});

describe("listWallets", () => {
  it("lists injected CIP-30 wallets and skips what isn't one", () => {
    const enable = async () => ({}) as never;
    const injected = {
      eternl: { name: "Eternl", icon: "data:x", apiVersion: "0.1.0", enable, isEnabled: async () => false },
      lace: { name: "Lace", icon: "data:y", apiVersion: "1", enable, isEnabled: async () => true },
      nonsense: { foo: 1 },
      enable: () => {},
    };
    expect(listWallets(injected).map((w) => [w.key, w.name])).toEqual([
      ["eternl", "Eternl"],
      ["lace", "Lace"],
    ]);
  });
  it("is empty without window.cardano", () => {
    expect(listWallets(undefined)).toEqual([]);
  });
});
