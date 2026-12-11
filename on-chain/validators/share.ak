//// Share policy: the pool's state NFT ("pool") and its shares ("share").
//// Spec: spec/pool.md. The rules live in cauce/share_policy (tests in
//// cauce/share_policy_test).

use cardano/assets.{PolicyId}
use cardano/transaction.{Input, OutputReference, Transaction}
use cauce/pool_fixtures.{
  ada, pool_datum, pool_input, pool_output, share_policy, shares, tx,
  wallet_input,
}
use cauce/share_policy
use cauce/types.{pool_token_name}

validator share(seed: OutputReference) {
  // The redeemer is ignored: the case (launch or shares only) is read from
  // the transaction's mint field.
  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    share_policy.mint(seed, policy_id, tx)
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// The rules are tested in cauce/share_policy_test. These check the wiring.

const seed_ref: OutputReference =
  OutputReference { transaction_id: #"5eed", output_index: 0 }

fn launch_with(seed: OutputReference) -> Bool {
  let unit: Data = Void
  share.mint(
    seed,
    unit,
    share_policy,
    tx(
      [Input { ..wallet_input(200 * ada), output_reference: seed_ref }],
      [pool_output(100 * ada, pool_datum(100 * ada, 0, 0))],
      assets.from_asset(share_policy, pool_token_name, 1)
        |> assets.merge(shares(100 * ada)),
      [],
      [],
    ),
  )
}

test validator_accepts_a_launch() {
  launch_with(seed_ref)
}

test validator_uses_its_seed_parameter() fail {
  launch_with(OutputReference { transaction_id: #"0d", output_index: 0 })
}

test validator_accepts_shares_with_the_pool() {
  let unit: Data = Void
  share.mint(
    seed_ref,
    unit,
    share_policy,
    tx(
      [pool_input(100 * ada, pool_datum(100 * ada, 0, 0))],
      [],
      shares(5),
      [],
      [],
    ),
  )
}
