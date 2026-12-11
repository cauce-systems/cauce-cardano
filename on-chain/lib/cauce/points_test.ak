//// Tests of cauce/points (#30): the settlement script's `mint` handler and
//// the discount math. Spec: spec/settlement.md › Points, › Validator rules ›
//// `mint` and › Invariants (INV-18, INV-19). The Release side of points
//// (INV-20, INV-21) is in cauce/order_test.
////
//// `points.mint` fails with an error (not False) when the transaction isn't
//// shaped like a release at all, so those cases are separate `fail` tests.

use cardano/address
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, Spend, Transaction, placeholder,
}
use cauce/order_fixtures.{
  base_tx_hash, buyer, buyer_key, order_datum, out, own, own_ref, relayer_input,
  settlement_hash, someone,
}
use cauce/points
use cauce/types.{
  Cancel, Order, Refund, Release, point_discount, points_token_name,
}

/// The fixture's 10 ADA order as a settlement input with its inline datum.
fn order_input() -> Input {
  let o = own()
  Input {
    ..o,
    output: Output { ..o.output, datum: InlineDatum(order_datum()) },
  }
}

fn points_of(q: Int) -> assets.Assets {
  assets.from_asset(settlement_hash, points_token_name, q)
}

fn earning_tx(q: Int, to: address.Address, redeemer: Data) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [relayer_input(), order_input()],
    outputs: [
      out(
        to,
        assets.merge(assets.from_lovelace(1_200_000), points_of(q)),
        transaction.NoDatum,
      ),
    ],
    mint: points_of(q),
    redeemers: [Pair(Spend(own_ref), redeemer)],
  }
}

fn release_redeemer() -> Data {
  let r: Data = Release { base_tx_hash }
  r
}

fn data(r: types.SettlementRedeemer) -> Data {
  let d: Data = r
  d
}

fn mint(t: Transaction) -> Bool {
  points.mint(settlement_hash, t)
}

// INV-18: points are minted only by a transaction that releases one order,
// exactly `price / lovelace_per_point` of them, to the order's `buyer`.
test inv_18_points_only_on_release_to_buyer() {
  // The fixture order is 10 ADA: 10 points.
  let r = release_redeemer()
  and {
    points.earned(10_000_000) == 10,
    points.earned(10_999_999) == 10,
    points.earned(999_999) == 0,
    mint(earning_tx(10, buyer(), r)),
    // More or fewer.
    !mint(earning_tx(11, buyer(), r)),
    !mint(earning_tx(9, buyer(), r)),
    // To another address, or to the buyer's key without its stake key.
    !mint(earning_tx(10, address.from_verification_key(someone), r)),
    !mint(earning_tx(10, address.from_verification_key(buyer_key), r)),
    // The output to the buyer holding fewer than were minted.
    !mint(
      Transaction {
        ..earning_tx(10, buyer(), r),
        outputs: [out(buyer(), points_of(9), transaction.NoDatum)],
      },
    ),
  }
}

test inv_18_points_on_refund_fail() fail {
  mint(earning_tx(10, buyer(), data(Refund)))
}

test inv_18_points_on_cancel_fail() fail {
  mint(earning_tx(10, buyer(), data(Cancel)))
}

test inv_18_points_without_settlement_input_fail() fail {
  mint(
    Transaction {
      ..earning_tx(10, buyer(), release_redeemer()),
      inputs: [relayer_input()],
    },
  )
}

test inv_18_points_without_redeemer_fail() fail {
  mint(
    Transaction { ..earning_tx(10, buyer(), release_redeemer()), redeemers: [] },
  )
}

test inv_18_points_on_a_tab_fail() fail {
  let o = order_input()
  let tab: Data = types.Tab {
    owner: buyer(),
    agent_vkey: #"00",
    payee: buyer(),
    tab_id: own_ref,
    claimed: 0,
    fees: 0,
    expiry: 0,
  }
  let input = Input {
    ..o,
    output: Output { ..o.output, datum: InlineDatum(tab) },
  }
  mint(
    Transaction {
      ..earning_tx(10, buyer(), release_redeemer()),
      inputs: [input],
    },
  )
}

test inv_18_points_with_two_settlement_inputs_fail() fail {
  let second = Input {
    ..order_input(),
    output_reference: order_fixtures.other_ref,
  }
  mint(
    Transaction {
      ..earning_tx(10, buyer(), release_redeemer()),
      inputs: [relayer_input(), order_input(), second],
    },
  )
}

test inv_18_another_asset_name_fails() fail {
  let t = earning_tx(10, buyer(), release_redeemer())
  mint(
    Transaction { ..t, mint: assets.add(t.mint, settlement_hash, "gold", 1) },
  )
}

test inv_18_order_too_small_to_earn_fails() fail {
  // A 0.5 ADA order earns nothing: minting 0 points isn't a mint, and 1 fails.
  let o = order_input()
  let small: Data = as_order(order_fixtures.datum_with(500_000))
  let input = Input {
    ..o,
    output: Output { ..o.output, datum: InlineDatum(small) },
  }
  mint(
    Transaction {
      ..earning_tx(1, buyer(), release_redeemer()),
      inputs: [input],
    },
  )
}

fn as_order(d: types.OrderDatum) -> types.SettlementDatum {
  Order {
    buyer: d.buyer,
    order_hash: d.order_hash,
    price: d.price,
    deadline: d.deadline,
  }
}

// INV-19: anyone may burn points, with no settlement input at all.
test inv_19_anyone_burns_points() {
  mint(Transaction { ..placeholder, mint: points_of(-7) })
}

test discount_is_capped_at_the_fee() {
  and {
    points.discount(0, 100_000) == 0,
    points.discount(10, 100_000) == 10 * point_discount,
    points.discount(20, 100_000) == 100_000,
    points.discount(1_000, 100_000) == 100_000,
  }
}
