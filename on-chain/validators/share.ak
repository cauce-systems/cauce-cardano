//// Share policy: the pool's state NFT ("pool") and its shares ("share").
//// Spec: spec/pool.md. Skeleton: every mint rejects until A-03 (#11)
//// implements it.

use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction, placeholder}

validator share(seed: OutputReference) {
  // The redeemer is ignored: the case (launch or shares only) is read from
  // the transaction's mint field.
  mint(_redeemer: Data, _policy_id: PolicyId, _tx: Transaction) {
    fail @"share: minting not implemented (#11)"
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

test skeleton_rejects_mint() fail {
  let unit: Data = Void
  share.mint(
    OutputReference { transaction_id: #"00", output_index: 0 },
    unit,
    #"00",
    placeholder,
  )
}
