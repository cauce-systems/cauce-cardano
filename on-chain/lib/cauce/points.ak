//// Cauce's loyalty points (#30): minted by the settlement script's `mint`
//// handler alongside a release, spent in an order for a discount on Cauce's
//// fee. Spec: spec/settlement.md › Points and › Validator rules › `mint`.
//// Tests: cauce/points_test.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Spend, Transaction}
use cauce/types.{
  Order, Release, SettlementDatum, SettlementRedeemer, lovelace_per_point,
  point_discount, points_token_name,
}

/// Points a release of an order at `price` earns: 1 per whole ADA.
pub fn earned(price: Int) -> Int {
  price / lovelace_per_point
}

/// What `points` take off Cauce's fee `full_fee`: never more than the fee.
pub fn discount(points: Int, full_fee: Int) -> Int {
  let off = points * point_discount
  if off < full_fee {
    off
  } else {
    full_fee
  }
}

/// The `mint` handler's rules. `policy_id` is the settlement script hash.
pub fn mint(policy_id: PolicyId, tx: Transaction) -> Bool {
  // 1. Only "points" under the policy.
  expect [Pair(name, q)] = dict.to_pairs(assets.tokens(tx.mint, policy_id))
  expect name == points_token_name
  if q < 0 {
    // 2. A burn: anyone may burn points they hold.
    True
  } else {
    // 3.1 Exactly one settlement input, with an inline Order datum.
    expect [own] = list.filter(
      tx.inputs,
      fn(input) { input.output.address.payment_credential == Script(policy_id) },
    )
    expect InlineDatum(raw) = own.output.datum
    expect datum: SettlementDatum = raw
    expect Order { buyer, price, .. } = datum
    // 3.2 Its redeemer is Release (the spend handler checks the rest).
    expect Some(raw_redeemer) = pairs.get_first(
      tx.redeemers,
      Spend(own.output_reference),
    )
    expect redeemer: SettlementRedeemer = raw_redeemer
    expect Release { .. } = redeemer
    and {
      // 3.3 Exactly what the order earns, and something.
      q == earned(price),
      q > 0,
      // 3.4 To the buyer.
      list.any(
        tx.outputs,
        fn(o) {
          and {
            o.address == buyer,
            assets.quantity_of(o.value, policy_id, points_token_name) >= q,
          }
        },
      ),
    }
  }
}
