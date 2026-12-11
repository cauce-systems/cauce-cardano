import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

import { type Voucher, voucherMessage } from "./voucher.js";

// Signing vouchers with the agent's ed25519 key (spec/settlement.md ›
// Voucher). Node-only (node:crypto); exported from the "./node" entry. The
// key is a 32-byte ed25519 seed; the tab names its public key (`agent_vkey`).

// PKCS#8 / SPKI DER headers for a raw ed25519 key (RFC 8410).
const PKCS8_ED25519 = "302e020100300506032b657004220420";
const SPKI_ED25519 = "302a300506032b6570032100";

function privateKey(seedHex: string) {
  if (!/^[0-9a-f]{64}$/.test(seedHex)) throw new Error("The agent key must be a 32-byte ed25519 seed in hex");
  return createPrivateKey({ key: Buffer.from(PKCS8_ED25519 + seedHex, "hex"), format: "der", type: "pkcs8" });
}

/** The `agent_vkey` (32-byte public key, hex) of an ed25519 seed. */
export function agentVkeyOf(seedHex: string): string {
  const spki = createPublicKey(privateKey(seedHex)).export({ format: "der", type: "spki" });
  return spki.subarray(12).toString("hex");
}

/** The agent's signature (64 bytes, hex) over a voucher's message. */
export function signVoucher(voucher: Voucher, seedHex: string): string {
  return sign(null, Buffer.from(voucherMessage(voucher), "hex"), privateKey(seedHex)).toString("hex");
}

/** Whether `signature` is `agentVkey`'s over the voucher's message, as the validator checks. */
export function verifyVoucher(voucher: Voucher, agentVkey: string, signature: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(agentVkey) || !/^[0-9a-f]{128}$/.test(signature)) return false;
  const key = createPublicKey({ key: Buffer.from(SPKI_ED25519 + agentVkey, "hex"), format: "der", type: "spki" });
  return verify(null, Buffer.from(voucherMessage(voucher), "hex"), key, Buffer.from(signature, "hex"));
}
