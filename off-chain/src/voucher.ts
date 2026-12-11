import { type Data, deserializeAddress, mConStr0, mConStr1, serializeData } from "@meshsdk/core";

// The message an agent signs to pay a prepaid tab. Spec: spec/settlement.md
// › Voucher. The validator checks
// `verify_ed25519_signature(agent_vkey, message, signature)` with
// `message = "cauce/voucher/v1" ++ cbor.serialise(Voucher { .. })`, so these
// bytes must match Aiken's exactly. The shared test vector in
// voucher.test.ts and on-chain/lib/cauce/tab_test.ak pins them.
//
// Encoding only: no keys, no Node APIs, safe in a browser.

/** Domain prefix of every voucher message, as UTF-8 hex ("cauce/voucher/v1"). */
export const VOUCHER_PREFIX_HEX = "63617563652f766f75636865722f7631";

/** An output reference: the tab's `tab_id`. */
export type TabId = { txHash: string; outputIndex: number | bigint };

/** What a voucher names. Hashes and ids are hex. */
export type Voucher = {
  /** The settlement script hash (28 bytes): the tab UTxO's payment credential. */
  scriptHash: string;
  /** The tab's payee, as a bech32 base or enterprise address. */
  payee: string;
  /** The tab's `tab_id`. */
  tabId: TabId;
  /** Cumulative amount, in lovelace. */
  amount: bigint;
};

/**
 * A bech32 address as the Aiken `Address` data:
 * `Constr 0 [payment_credential, Option<StakeCredential>]`, with
 * `VerificationKey(h) = Constr 0 [h]`, `Script(h) = Constr 1 [h]`,
 * `Some(Inline(c)) = Constr 0 [Constr 0 [c]]` and `None = Constr 1 []`.
 * Pointer addresses aren't supported.
 */
export function addressToData(bech32: string): Data {
  const a = deserializeAddress(bech32);
  const payment = a.pubKeyHash
    ? mConStr0([a.pubKeyHash])
    : a.scriptHash
      ? mConStr1([a.scriptHash])
      : undefined;
  if (!payment) throw new Error(`Address has no payment credential: ${bech32}`);
  const stake = a.stakeCredentialHash
    ? mConStr0([mConStr0([mConStr0([a.stakeCredentialHash])])])
    : a.stakeScriptCredentialHash
      ? mConStr0([mConStr0([mConStr1([a.stakeScriptCredentialHash])])])
      : mConStr1([]);
  return mConStr0([payment, stake]);
}

/** `Voucher { script, payee, tab_id, amount }` as Plutus data. */
export function voucherToData(v: Voucher): Data {
  return mConStr0([
    v.scriptHash,
    addressToData(v.payee),
    mConStr0([v.tabId.txHash, BigInt(v.tabId.outputIndex)]),
    v.amount,
  ]);
}

/**
 * The exact bytes the agent signs with ed25519, as hex:
 * `"cauce/voucher/v1" ++ cbor.serialise(voucher)`.
 */
export function voucherMessage(v: Voucher): string {
  if (v.amount <= 0n) throw new Error("A voucher's cumulative amount must be positive");
  return VOUCHER_PREFIX_HEX + serializeData(voucherToData(v));
}
