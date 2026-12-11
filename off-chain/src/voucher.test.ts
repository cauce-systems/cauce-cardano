import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import {
  mConStr0,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { addressToData, VOUCHER_PREFIX_HEX, voucherMessage } from "./voucher.js";

// The shared voucher test vector (spec/settlement.md › Voucher, INV-13).
// on-chain/lib/cauce/tab_test.ak hard-codes the same key, message and
// signature and checks that Aiken's `cbor.serialise` gives these bytes and
// that the validator accepts the signature. Change both sides together.
const VECTOR = {
  /** ed25519 seed (private key), 32 bytes. Test only. */
  seed: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
  /** The agent_vkey this seed gives. */
  agentVkey: "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8",
  scriptHash: "5e771e00000000000000000000000000000000000000000000000000",
  /** Base address: payment key hash aa…aa, stake key hash bb…bb (testnet). */
  payee: serializeAddressObj(pubKeyAddress("aa".repeat(28), "bb".repeat(28)), 0),
  tabId: { txHash: "7a".repeat(32), outputIndex: 1 },
  amount: 5_000_000n,
  message:
    "63617563652f766f75636865722f7631" +
    "d8799f581c5e771e00000000000000000000000000000000000000000000000000" +
    "d8799fd8799f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaff" +
    "d8799fd8799fd8799f581cbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbffffffff" +
    "d8799f58207a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a01ff" +
    "1a004c4b40ff",
  signature:
    "d5d722a226ccf2e1532b53dfab52d269b2d2239660640fa01955f6a145bc0c6d" +
    "7e41ebafab7ad5c6f7f089102399120ea9235fcf5e1bb0e9f4e33cad86ca7506",
};

// PKCS#8 / SPKI DER headers for a raw ed25519 key (RFC 8410).
const PKCS8_ED25519 = "302e020100300506032b657004220420";
const SPKI_ED25519 = "302a300506032b6570032100";

function agentKey(seedHex: string) {
  return createPrivateKey({
    key: Buffer.from(PKCS8_ED25519 + seedHex, "hex"),
    format: "der",
    type: "pkcs8",
  });
}

const vector = {
  scriptHash: VECTOR.scriptHash,
  payee: VECTOR.payee,
  tabId: VECTOR.tabId,
  amount: VECTOR.amount,
};

describe("voucher message", () => {
  it("starts with the domain prefix", () => {
    expect(Buffer.from(VOUCHER_PREFIX_HEX, "hex").toString("utf8")).toBe("cauce/voucher/v1");
  });

  it("matches the shared test vector byte for byte", () => {
    expect(voucherMessage(vector)).toBe(VECTOR.message);
  });

  it("is signed by the vector's agent key with Node's ed25519", () => {
    const key = agentKey(VECTOR.seed);
    const pub = createPublicKey(key).export({ format: "der", type: "spki" });
    expect(pub.subarray(12).toString("hex")).toBe(VECTOR.agentVkey);
    const sig = sign(null, Buffer.from(VECTOR.message, "hex"), key);
    expect(sig.toString("hex")).toBe(VECTOR.signature);
  });

  it("verifies only over the exact message", () => {
    const pub = createPublicKey({
      key: Buffer.from(SPKI_ED25519 + VECTOR.agentVkey, "hex"),
      format: "der",
      type: "spki",
    });
    const sig = Buffer.from(VECTOR.signature, "hex");
    expect(verify(null, Buffer.from(VECTOR.message, "hex"), pub, sig)).toBe(true);
    const larger = voucherMessage({ ...vector, amount: vector.amount + 1n });
    expect(verify(null, Buffer.from(larger, "hex"), pub, sig)).toBe(false);
  });

  it("changes with every field it names", () => {
    const base = voucherMessage(vector);
    const other = serializeAddressObj(pubKeyAddress("aa".repeat(28)), 0);
    expect(voucherMessage({ ...vector, payee: other })).not.toBe(base);
    expect(voucherMessage({ ...vector, scriptHash: "00".repeat(28) })).not.toBe(base);
    expect(voucherMessage({ ...vector, tabId: { ...vector.tabId, outputIndex: 0 } })).not.toBe(
      base,
    );
  });

  it("refuses a non-positive amount", () => {
    expect(() => voucherMessage({ ...vector, amount: 0n })).toThrow(/positive/);
  });
});

// The other signatures tab_test.ak uses, all over the same script hash and
// tab_id as VECTOR. Pinned here so the on-chain tests never carry a
// signature that this encoder doesn't reproduce.
const POOL = serializeAddressObj(scriptAddress("cc".repeat(28)), 0);
const SCRIPT_PAYEE = serializeAddressObj(scriptAddress("dd".repeat(28)), 0);
const OTHER_SEED = "1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100";
// Testnet pointer address: key aa…aa, pointer (1, 2, 3).
const POINTER_ADDRESS = "addr_test1gz42424242424242424242424242424242424242424242spqgpscelmx0";

const ON_CHAIN_SIGNATURES: [string, string, bigint, string, string, string?][] = [
  ["sig_provider_8", VECTOR.payee, 8_000_000n, VECTOR.seed, "124eb2b79a2b30ae3cb643b7af851bc69a704753cc19e7e6f475a81a3b5bc8e2121758c85364810e4b44efef757da9ae8cefe46ff2f8961fddb46475b0eda509"],
  ["sig_pool_5", POOL, 5_000_000n, VECTOR.seed, "0c9e54f258f306c85638386e1008e98ee892fc90b9e024973f5e1b63aa092e8aab99a9778b1779521545c364f4c31fd13d081057fb59038fc672e1e30e74250d"],
  ["sig_other_key_5", VECTOR.payee, 5_000_000n, OTHER_SEED, "ddc82d5909301dfc3f483f52dc25866514fe339660cf7de7210915c9578bfc1de2f384fa1ee4684f916aafe4fe07179b1d8d629f14dc37647a4dc325fb2f1506"],
  ["sig_script_payee_5", SCRIPT_PAYEE, 5_000_000n, VECTOR.seed, "5d40297343ffb79abbbc60ec3c785f6d76f32e1c809ade383a5897f1e9bcfef4c462d831bc6076f7f9ef1c25b7c9d3e2b21c77e4aecf70ed3152ad9036dbcc0b"],
  ["sig_provider_17", VECTOR.payee, 17_000_000n, VECTOR.seed, "5441fa26a39d003a67d256b15c28f2dd32fe52f2e266cc5fee749c9ee0ef11d6b1c53f37303beaf9b3f142e116f9bf157810a23ecde843a9ea7b73490ff32303"],
  ["sig_provider_18", VECTOR.payee, 18_000_000n, VECTOR.seed, "f0e025cbdb578319a6cbdd5554817ea93bca76f25f360922acf4caf5cfcfe1df95bee2bc7136fb06ba4160e585614b28ab922a6391b0d034ebf0f98d1123c400"],
  ["sig_provider_5_other_script", VECTOR.payee, 5_000_000n, VECTOR.seed, "dbae39ebbce5bd99c303236814dd2c5010febed2d569672a1408ce201ebdbeeb5ebbe61ebecd5097caa7a43e5cb2715831e1faac7abd8a9bd32146113e641400", "5e771e01000000000000000000000000000000000000000000000000"],
  ["sig_provider_1", VECTOR.payee, 1_000_000n, VECTOR.seed, "fa621e5ced6425a9e7d6c2389570254b9182054036dc2532d65b3c36298b3b9d604da61ed3b79705170ad280efe5a6f39a9f47e376b44f0e665e5d65a460dd0f"],
];

describe("signatures hard-coded in tab_test.ak", () => {
  it.each(ON_CHAIN_SIGNATURES)("%s", (_name, payee, amount, seed, signature, scriptHash) => {
    const message = voucherMessage({
      ...vector,
      scriptHash: scriptHash ?? vector.scriptHash,
      payee,
      amount,
    });
    expect(sign(null, Buffer.from(message, "hex"), agentKey(seed)).toString("hex")).toBe(
      signature,
    );
  });
});

describe("addressToData", () => {
  it("encodes a stake script credential as Some(Inline(Script))", () => {
    const a = serializeAddressObj(scriptAddress("cc".repeat(28), "ee".repeat(28), true), 0);
    expect(serializeData(addressToData(a))).toBe(
      `d8799fd87a9f581c${"cc".repeat(28)}ffd8799fd8799fd87a9f581c${"ee".repeat(28)}ffffffff`,
    );
  });

  it("encodes an empty constructor as a definite empty list (d87980)", () => {
    // Aiken's serialiseData: empty field lists are definite, non-empty ones
    // indefinite (spec › Voucher).
    expect(serializeData(mConStr0([]))).toBe("d87980");
  });

  it("refuses a pointer address", () => {
    expect(() => addressToData(POINTER_ADDRESS)).toThrow(/pointer/i);
  });

  it("encodes an enterprise key address with no stake credential", () => {
    const a = serializeAddressObj(pubKeyAddress("aa".repeat(28)), 0);
    expect(serializeData(addressToData(a))).toBe(
      `d8799fd8799f581c${"aa".repeat(28)}ffd87a80ff`,
    );
  });

  it("encodes a script address (the pool) as Script", () => {
    const a = serializeAddressObj(scriptAddress("cc".repeat(28)), 0);
    expect(serializeData(addressToData(a))).toBe(
      `d8799fd87a9f581c${"cc".repeat(28)}ffd87a80ff`,
    );
  });
});
