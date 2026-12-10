//// Settlement contract: conditional payments and prepaid tabs.
//// Spec: spec/settlement.md.
////
//// This validator only dispatches: it decodes the datum and redeemer, rejects
//// a redeemer of the other mode, reads Settings for `Release` and `Claim`
//// (cauce/settings), and hands each redeemer to its rules in cauce/order
//// (A-01 #9) or cauce/tab (A-02 #10).

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction, placeholder}
use cauce/fixtures
use cauce/order
use cauce/settings
use cauce/tab
use cauce/types.{
  Cancel, Claim, Close, Order, Refund, Release, SettlementDatum,
  SettlementRedeemer, Tab,
}

validator settlement(
  settings_policy: PolicyId,
  relayer: VerificationKeyHash,
  pool_address: Address,
) {
  spend(
    datum: Option<SettlementDatum>,
    redeemer: SettlementRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum
    when datum is {
      Order { buyer, order_hash, price, deadline } ->
        when redeemer is {
          Release { base_tx_hash } -> {
            // Settings first: without a valid one, Release fails here.
            let fees_and_caps = settings.read(settings_policy, tx)
            order.release(
              relayer,
              pool_address,
              fees_and_caps,
              buyer,
              order_hash,
              price,
              deadline,
              base_tx_hash,
              own_ref,
              tx,
            )
          }
          Refund ->
            order.refund(buyer, order_hash, price, deadline, own_ref, tx)
          Cancel ->
            order.cancel(
              relayer,
              buyer,
              order_hash,
              price,
              deadline,
              own_ref,
              tx,
            )
          _ -> fail @"settlement: the redeemer doesn't match the datum's mode"
        }
      Tab { owner, agent_vkey, payee, tab_id, claimed, fees, expiry } ->
        when redeemer is {
          Claim { amount, signature } -> {
            // Settings first: without a valid one, Claim fails here.
            let fees_and_caps = settings.read(settings_policy, tx)
            tab.claim(
              pool_address,
              fees_and_caps,
              owner,
              agent_vkey,
              payee,
              tab_id,
              claimed,
              fees,
              expiry,
              amount,
              signature,
              own_ref,
              tx,
            )
          }
          Close ->
            tab.close(
              pool_address,
              owner,
              agent_vkey,
              payee,
              tab_id,
              claimed,
              fees,
              expiry,
              own_ref,
              tx,
            )
          _ -> fail @"settlement: the redeemer doesn't match the datum's mode"
        }
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// The order and tab rules are skeletons that reject every path until #9 and
// #10 implement them and replace these with the INV-n tests named in
// spec/settlement.md. The dispatcher's own rules are tested here.

fn order() -> SettlementDatum {
  Order {
    buyer: address.from_verification_key(#"00"),
    order_hash: #"00",
    price: 1,
    deadline: 0,
  }
}

fn tab() -> SettlementDatum {
  Tab {
    owner: address.from_verification_key(#"00"),
    agent_vkey: #"00",
    payee: address.from_verification_key(#"01"),
    tab_id: OutputReference { transaction_id: #"00", output_index: 0 },
    claimed: 0,
    fees: 0,
    expiry: 0,
  }
}

/// A transaction that references a valid Settings UTxO.
fn with_settings() -> Transaction {
  Transaction {
    ..placeholder,
    reference_inputs: [fixtures.settings_input(fixtures.launch_settings())],
  }
}

fn run_in(
  tx: Transaction,
  datum: SettlementDatum,
  redeemer: SettlementRedeemer,
) -> Bool {
  settlement.spend(
    fixtures.settings_policy,
    #"01",
    address.from_script(#"02"),
    Some(datum),
    redeemer,
    OutputReference { transaction_id: #"00", output_index: 0 },
    tx,
  )
}

fn run(datum: SettlementDatum, redeemer: SettlementRedeemer) -> Bool {
  run_in(with_settings(), datum, redeemer)
}

// INV-12, dispatcher part: Release and Claim read Settings before their rules
// run, so without a Settings reference input they fail in `settings.read`
// ("expect [Input { .. }] = list.filter(..)" in the trace), never reaching the
// skeleton. The full test also covers a passing Release and Claim, and
// Refund, Cancel and Close working without Settings; #9 and #10 extend it.
test inv_12_settings_required_and_checked() fail {
  run_in(placeholder, order(), Release { base_tx_hash: #"00" })
}

test inv_12_claim_without_settings_fails() fail {
  run_in(placeholder, tab(), Claim { amount: 1, signature: #"00" })
}

test inv_12_release_with_bad_settings_fails() fail {
  let too_high = types.CauceSettings {
    ..fixtures.launch_settings(),
    pool_fee_bps: 301,
  }
  run_in(
    Transaction {
      ..placeholder,
      reference_inputs: [fixtures.settings_input(too_high)],
    },
    order(),
    Release { base_tx_hash: #"00" },
  )
}

// With a valid Settings input, each redeemer reaches its skeleton, which
// rejects.
test skeleton_rejects_release() fail {
  run(order(), Release { base_tx_hash: #"00" })
}

test skeleton_rejects_refund() fail {
  run(order(), Refund)
}

test skeleton_rejects_cancel() fail {
  run(order(), Cancel)
}

test skeleton_rejects_claim() fail {
  run(tab(), Claim { amount: 1, signature: #"00" })
}

test skeleton_rejects_close() fail {
  run(tab(), Close)
}

// INV-15, dispatcher part.
test skeleton_rejects_mismatched_mode() fail {
  run(order(), Close)
}

test rejects_claim_on_an_order() fail {
  run(order(), Claim { amount: 1, signature: #"00" })
}

test rejects_release_on_a_tab() fail {
  run(tab(), Release { base_tx_hash: #"00" })
}

test rejects_missing_datum() fail {
  settlement.spend(
    fixtures.settings_policy,
    #"01",
    address.from_script(#"02"),
    None,
    Refund,
    OutputReference { transaction_id: #"00", output_index: 0 },
    with_settings(),
  )
}
