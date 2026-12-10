//// Liquidity pool: deposit, redeem, collect and rebalance.
//// Spec: spec/pool.md. Skeleton: every path rejects until A-03 (#11)
//// implements it.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction, placeholder}
use cauce/types.{
  Collect, Deposit, PayTreasury, PoolRedeemer, Rebalance, Redeem,
}

// The datum is `Data`, not `PoolDatum`: payouts waiting at the pool address
// carry any datum (settlement tags them with an output reference). The pool
// UTxO's datum is decoded as `PoolDatum` inside the validator.
validator pool(
  settings_policy: PolicyId,
  share_policy: PolicyId,
  relayer: VerificationKeyHash,
  treasury: Address,
) {
  spend(
    _datum: Option<Data>,
    redeemer: PoolRedeemer,
    _own_ref: OutputReference,
    _tx: Transaction,
  ) {
    when redeemer is {
      Deposit -> fail @"pool: Deposit not implemented (#11)"
      Redeem -> fail @"pool: Redeem not implemented (#11)"
      Collect -> fail @"pool: Collect not implemented (#11)"
      Rebalance { .. } -> fail @"pool: Rebalance not implemented (#11)"
      PayTreasury -> fail @"pool: PayTreasury not implemented (#11)"
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// The skeleton rejects every path. #11 replaces these with the INV-Pn tests
// named in spec/pool.md.

fn run(redeemer: PoolRedeemer) -> Bool {
  pool.spend(
    #"00",
    #"01",
    #"02",
    address.from_verification_key(#"03"),
    None,
    redeemer,
    OutputReference { transaction_id: #"00", output_index: 0 },
    placeholder,
  )
}

test skeleton_rejects_deposit() fail {
  run(Deposit)
}

test skeleton_rejects_redeem() fail {
  run(Redeem)
}

test skeleton_rejects_collect() fail {
  run(Collect)
}

test skeleton_rejects_rebalance() fail {
  run(Rebalance { outside: 0 })
}

test skeleton_rejects_pay_treasury() fail {
  run(PayTreasury)
}
