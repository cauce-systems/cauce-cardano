//// Tab mode of the settlement contract: prepaid tabs paid out on signed
//// vouchers. Spec: spec/settlement.md › Validator rules (`Claim`, `Close`).
//// Implemented by A-02 (#10). Tests: cauce/tab_test.
////
//// The dispatcher in validators/settlement.ak has already decoded the datum,
//// checked that the redeemer matches this mode, and enforced Rule S0: `own`
//// is the only input whose payment credential is `Script(own_hash)`, the
//// settlement script (`own.output_reference` is `own_ref`). For `Claim` it
//// has also read and checked Settings (`cauce/settings.read`) and passes the
//// result in. Each function returns True only when every other rule of its
//// redeemer holds.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite, Interval}
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use cauce/settings.{fee}
use cauce/types.{
  CauceSettings, Payout, Tab, TabDatum, Voucher, fee_envelope, tab_reserve,
  voucher_prefix,
}

/// `Claim { amount, signature }`: pay the payee up to a cumulative voucher.
/// The continuing tab's datum is `Tab { ..datum fields, claimed, fees }`.
pub fn claim(
  pool_address: Address,
  settings: CauceSettings,
  datum: TabDatum,
  amount: Int,
  signature: ByteArray,
  own: Input,
  own_hash: ScriptHash,
  tx: Transaction,
) -> Bool {
  let own_ref = own.output_reference
  let v_in = assets.lovelace_of(own.output.value)
  let to_pool = datum.payee == pool_address
  // Rule 4: a well-formed tab and a newer voucher.
  let delta = amount - datum.claimed
  let cauce_fee = fee(delta, settings.cauce_fee_bps)
  // Rule 6: what leaves the tab, and what it accrues for Cauce.
  let (out, accrued) = if to_pool {
    (delta, 0)
  } else {
    (delta - cauce_fee, cauce_fee)
  }
  and {
    // 1. Before expiry.
    before(tx.validity_range, datum.expiry),
    // 3. The payee can spend its payouts.
    or {
      to_pool,
      is_key_address(datum.payee),
    },
    // 4.
    datum.claimed >= 0,
    datum.fees >= 0,
    delta > 0,
    // 5. The agent signed this cumulative amount for this tab.
    crypto.verify_ed25519_signature(
      datum.agent_vkey,
      voucher_message(own_hash, datum.payee, datum.tab_id, amount),
      signature,
    ),
    // 6. One tagged payout to the payee.
    pays_tagged(
      tx.outputs,
      datum.payee,
      own_ref,
      cauce_fee_tag(to_pool, cauce_fee),
      out,
    ),
    // 7. The tab keeps the owner's reserve and every fee it owes.
    v_in - out >= tab_reserve + datum.fees + accrued,
    // 8. Exactly one continuing tab, with only `claimed` and `fees` changed
    //    and only `out` lovelace gone.
    continues(
      tx.outputs,
      own,
      own_hash,
      TabDatum { ..datum, claimed: amount, fees: datum.fees + accrued },
      out,
    ),
  }
}

/// `Close`: after expiry, the owner's remainder goes back and the accrued
/// fees go to the pool.
pub fn close(
  pool_address: Address,
  datum: TabDatum,
  own: Input,
  _own_hash: ScriptHash,
  tx: Transaction,
) -> Bool {
  let own_ref = own.output_reference
  let own_value = own.output.value
  let v_in = assets.lovelace_of(own_value)
  and {
    // 1. After expiry.
    after(tx.validity_range, datum.expiry),
    if or {
      datum.claimed < 0,
      datum.fees <= 0,
      datum.fees > v_in - tab_reserve,
    } {
      // 2. Nothing owed to Cauce, or a malformed tab: all of it to the owner.
      pays_at_least(tx.outputs, datum.owner, own_ref, 0, own_value)
    } else {
      // 3. The fees to the pool in at least an envelope, the rest to the owner.
      let envelope = if datum.fees > fee_envelope {
        datum.fees
      } else {
        fee_envelope
      }
      and {
        pays_tagged(tx.outputs, pool_address, own_ref, datum.fees, envelope),
        pays_at_least(
          tx.outputs,
          datum.owner,
          own_ref,
          0,
          assets.add(
            own_value,
            assets.ada_policy_id,
            assets.ada_asset_name,
            -envelope,
          ),
        ),
      }
    },
  }
}

/// The bytes `agent_vkey` signs: `voucher_prefix ++ cbor.serialise(voucher)`
/// (spec/settlement.md › Voucher). Off-chain: `voucherMessage` in
/// off-chain/src/voucher.ts.
pub fn voucher_message(
  script: ScriptHash,
  payee: Address,
  tab_id: OutputReference,
  amount: Int,
) -> ByteArray {
  let voucher: Data = Voucher { script, payee, tab_id, amount }
  bytearray.concat(voucher_prefix, cbor.serialise(voucher))
}

// --------------------------------- Helpers ------------------------------------

/// The tag's `cauce_fee` on a claim payout: the fee to the pool, 0 to a
/// provider.
fn cauce_fee_tag(to_pool: Bool, cauce_fee: Int) -> Int {
  if to_pool {
    cauce_fee
  } else {
    0
  }
}

/// "Before `t`": a finite upper bound `<= t`, inclusive or not.
fn before(range: Interval, t: Int) -> Bool {
  when range.upper_bound.bound_type is {
    Finite(upper) -> upper <= t
    _ -> False
  }
}

/// "After `t`": a finite lower bound `> t`, inclusive or not.
fn after(range: Interval, t: Int) -> Bool {
  when range.lower_bound.bound_type is {
    Finite(lower) -> lower > t
    _ -> False
  }
}

/// The payment credential is a verification key hash.
fn is_key_address(address: Address) -> Bool {
  when address.payment_credential is {
    VerificationKey(_) -> True
    Script(_) -> False
  }
}

/// `tag(o, cauce_fee)`: the output's inline datum is exactly
/// `Payout { ref: own_ref, cauce_fee }`.
fn tagged(output: Output, own_ref: OutputReference, cauce_fee: Int) -> Bool {
  when output.datum is {
    InlineDatum(raw) -> {
      let expected: Data = Payout { ref: own_ref, cauce_fee }
      raw == expected
    }
    _ -> False
  }
}

/// Some output pays `to` (same payment and stake credential), carries
/// `tag(o, cauce_fee)` and at least `lovelace` lovelace.
fn pays_tagged(
  outputs: List<Output>,
  to: Address,
  own_ref: OutputReference,
  cauce_fee: Int,
  lovelace: Int,
) -> Bool {
  list.any(
    outputs,
    fn(o) {
      and {
        o.address == to,
        assets.lovelace_of(o.value) >= lovelace,
        tagged(o, own_ref, cauce_fee),
      }
    },
  )
}

/// Some output pays `to`, carries `tag(o, cauce_fee)` and holds at least
/// every asset of `value`.
fn pays_at_least(
  outputs: List<Output>,
  to: Address,
  own_ref: OutputReference,
  cauce_fee: Int,
  value: Assets,
) -> Bool {
  list.any(
    outputs,
    fn(o) {
      and {
        o.address == to,
        value_geq(o.value, value),
        tagged(o, own_ref, cauce_fee),
      }
    },
  )
}

/// `a` holds at least every quantity in `b`.
fn value_geq(a: Assets, b: Assets) -> Bool {
  list.all(
    assets.flatten(b),
    fn(asset) {
      let (policy, name, quantity) = asset
      assets.quantity_of(a, policy, name) >= quantity
    },
  )
}

/// Rule 8 of `Claim`: exactly one output at the settlement script (any stake
/// credential); it is at `own`'s exact address, its inline datum is `next`
/// as a `Tab`, and its value is `own`'s minus `out` lovelace.
fn continues(
  outputs: List<Output>,
  own: Input,
  own_hash: ScriptHash,
  next: TabDatum,
  out: Int,
) -> Bool {
  expect [tab] = list.filter(
    outputs,
    fn(o) { o.address.payment_credential == Script(own_hash) },
  )
  let expected: Data = Tab {
    owner: next.owner,
    agent_vkey: next.agent_vkey,
    payee: next.payee,
    tab_id: next.tab_id,
    claimed: next.claimed,
    fees: next.fees,
    expiry: next.expiry,
  }
  and {
    tab.address == own.output.address,
    tab.datum == InlineDatum(expected),
    tab.value == assets.add(
      own.output.value,
      assets.ada_policy_id,
      assets.ada_asset_name,
      -out,
    ),
  }
}
