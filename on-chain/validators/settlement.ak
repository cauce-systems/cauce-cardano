//// Settlement contract: conditional payments and prepaid tabs.
//// Spec: spec/settlement.md. Skeleton: every path rejects until it is
//// implemented (Order: A-01 #9, Tab: A-02 #10).

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction, placeholder}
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
    _own_ref: OutputReference,
    _tx: Transaction,
  ) {
    expect Some(datum) = datum
    when (datum, redeemer) is {
      (Order { .. }, Release { .. }) ->
        fail @"settlement: Release not implemented (#9)"
      (Order { .. }, Refund) -> fail @"settlement: Refund not implemented (#9)"
      (Order { .. }, Cancel) -> fail @"settlement: Cancel not implemented (#9)"
      (Tab { .. }, Claim { .. }) ->
        fail @"settlement: Claim not implemented (#10)"
      (Tab { .. }, Close) -> fail @"settlement: Close not implemented (#10)"
      _ -> fail @"settlement: the redeemer doesn't match the datum's mode"
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// The skeleton rejects every path. #9 and #10 replace these with the INV-n
// tests named in spec/settlement.md.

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

fn run(datum: SettlementDatum, redeemer: SettlementRedeemer) -> Bool {
  settlement.spend(
    #"00",
    #"01",
    address.from_script(#"02"),
    Some(datum),
    redeemer,
    OutputReference { transaction_id: #"00", output_index: 0 },
    placeholder,
  )
}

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

test skeleton_rejects_mismatched_mode() fail {
  run(order(), Close)
}
