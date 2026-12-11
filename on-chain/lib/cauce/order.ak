//// Order mode of the settlement contract: conditional payments the relayer
//// pays outside Cardano. Spec: spec/settlement.md › Validator rules
//// (`Release`, `Refund`, `Cancel`). Implemented by A-01 (#9).
//// Tests: cauce/order_test.
////
//// The dispatcher in validators/settlement.ak has already decoded the datum,
//// checked that the redeemer matches this mode, and enforced Rule S0: `own`
//// is the only input whose payment credential is `Script(own_hash)`, the
//// settlement script (`own.output_reference` is `own_ref`). For `Release`
//// it has also read and checked Settings (`cauce/settings.read`) and passes
//// the result in. Each function returns True only when every other rule of
//// its redeemer holds, and False (never an error) otherwise.

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address}
use cardano/assets.{Assets}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use cauce/points
use cauce/settings.{fee}
use cauce/types.{CauceSettings, OrderDatum, Payout, points_token_name}

/// `Release { base_tx_hash }`: the relayer reports the payment and the whole
/// order goes to the pool, tagged with Cauce's fee.
pub fn release(
  relayer: VerificationKeyHash,
  pool_address: Address,
  settings: CauceSettings,
  datum: OrderDatum,
  base_tx_hash: ByteArray,
  own: Input,
  own_hash: ScriptHash,
  tx: Transaction,
) -> Bool {
  let price = datum.price
  let pool_fee = fee(price, settings.pool_fee_bps)
  // Points in the order lower Cauce's fee (spec › Points).
  let held = assets.quantity_of(own.output.value, own_hash, points_token_name)
  let full_fee = fee(price, settings.cauce_fee_bps)
  let cauce_fee = full_fee - points.discount(held, full_fee)
  let points_out = assets.from_asset(own_hash, points_token_name, held)
    |> assets.negate
  and {
    // 1. Before `deadline`.
    before(tx.validity_range, datum.deadline),
    // 2. The relayer signed the transaction.
    list.has(tx.extra_signatories, relayer),
    // 3. A 32-byte Base tx hash (for audit only).
    bytearray.length(base_tx_hash) == 32,
    // 4. Settings: read and checked by the dispatcher.
    // 5. A positive price within the cap.
    price > 0,
    price <= settings.max_order_price,
    // 6. The order holds the price and both fees, in lovelace.
    assets.lovelace_of(own.output.value) >= price + pool_fee + cauce_fee,
    // 7. The whole order but its points to the pool, tagged with exactly
    //    Cauce's (discounted) fee.
    pays(
      tx.outputs,
      pool_address,
      own,
      assets.merge(own.output.value, points_out),
      cauce_fee,
    ),
    // 8. The order's points are burned.
    held <= 0 || assets.quantity_of(tx.mint, own_hash, points_token_name) <= -held,
  }
}

/// `Refund`: after the deadline, the whole order back to the buyer. Anyone
/// may submit it.
pub fn refund(
  datum: OrderDatum,
  own: Input,
  _own_hash: ScriptHash,
  tx: Transaction,
) -> Bool {
  and {
    // 1. After `deadline`.
    after(tx.validity_range, datum.deadline),
    // 2. The whole order to the buyer, `tag(o, 0)`.
    pays_whole(tx.outputs, datum.buyer, own, 0),
  }
}

/// `Cancel`: the relayer returns the whole order to the buyer, at any time.
pub fn cancel(
  relayer: VerificationKeyHash,
  datum: OrderDatum,
  own: Input,
  _own_hash: ScriptHash,
  tx: Transaction,
) -> Bool {
  and {
    // 1. The relayer signed the transaction.
    list.has(tx.extra_signatories, relayer),
    // 2. The whole order to the buyer, `tag(o, 0)`.
    pays_whole(tx.outputs, datum.buyer, own, 0),
  }
}

// ------------------------------- Helpers --------------------------------------

/// "Before `t`": the validity range has a finite upper bound `<= t`, whether
/// or not the bound is inclusive. An unbounded range is never before.
fn before(range: Interval, t: Int) -> Bool {
  when range.upper_bound is {
    IntervalBound { bound_type: Finite(upper), .. } -> upper <= t
    _ -> False
  }
}

/// "After `t`": the validity range has a finite lower bound `> t`, whether
/// or not the bound is inclusive. An unbounded range is never after.
fn after(range: Interval, t: Int) -> Bool {
  when range.lower_bound is {
    IntervalBound { bound_type: Finite(lower), .. } -> lower > t
    _ -> False
  }
}

/// There is an output that pays `to` (same payment and stake credential),
/// carries exactly the inline datum `Payout { ref: own_ref, cauce_fee }`,
/// and holds at least the whole value of `own`, every asset included.
fn pays_whole(
  outputs: List<Output>,
  to: Address,
  own: Input,
  cauce_fee: Int,
) -> Bool {
  pays(outputs, to, own, own.output.value, cauce_fee)
}

/// There is an output that pays `to` (same payment and stake credential),
/// carries exactly the inline datum `Payout { ref: own_ref, cauce_fee }`,
/// and holds at least `owed`, every asset included.
fn pays(
  outputs: List<Output>,
  to: Address,
  own: Input,
  owed: Assets,
  cauce_fee: Int,
) -> Bool {
  let tag: Data = Payout { ref: own.output_reference, cauce_fee }
  list.any(
    outputs,
    fn(o) {
      and {
        o.address == to,
        o.datum == InlineDatum(tag),
        covers(o.value, owed),
      }
    },
  )
}

/// `paid` holds at least `owed` of every asset, lovelace included.
fn covers(paid: Assets, owed: Assets) -> Bool {
  assets.merge(paid, assets.negate(owed))
    |> assets.flatten
    |> list.all(fn((_, _, quantity)) { quantity >= 0 })
}
