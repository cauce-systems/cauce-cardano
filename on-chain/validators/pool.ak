//// Liquidity pool: deposit, redeem, rebalance and pay the treasury.
//// Spec: spec/pool.md. The rules live in cauce/pool (tests in
//// cauce/pool_test); this validator only hands them the transaction.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use cauce/fixtures
use cauce/pool as rules
use cauce/pool_fixtures.{
  ada, output_to, payout_input, payout_ref, pool_address, pool_datum, pool_input,
  pool_output, pool_ref, relayer, share_policy, shares, tagged, treasury, tx,
  wallet, wallet_input,
}
use cauce/types.{Deposit, PoolRedeemer, Rebalance, Redeem}

// The datum is `Data`, not `PoolDatum`: payouts waiting at the pool address
// carry any datum (settlement tags them with a `Payout`). The pool UTxO's
// inline datum is decoded as `PoolDatum` in cauce/pool.
validator pool(
  settings_policy: PolicyId,
  share_policy: PolicyId,
  relayer: VerificationKeyHash,
  treasury: Address,
) {
  spend(
    _datum: Option<Data>,
    redeemer: PoolRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    rules.spend(
      settings_policy,
      share_policy,
      relayer,
      treasury,
      redeemer,
      own_ref,
      tx,
    )
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// The rules are tested in cauce/pool_test. These check the wiring: the
// validator's parameters reach the rules in the right order.

fn run(redeemer: PoolRedeemer, transaction: Transaction) -> Bool {
  pool.spend(
    fixtures.settings_policy,
    share_policy,
    relayer,
    treasury(),
    None,
    redeemer,
    pool_ref,
    transaction,
  )
}

test validator_accepts_a_deposit() {
  run(
    Deposit,
    tx(
      [
        pool_input(100 * ada, pool_datum(100 * ada, 0, 0)),
        wallet_input(60 * ada),
      ],
      [
        pool_output(150 * ada, pool_datum(150 * ada, 0, 0)),
        output_to(wallet(), shares(50 * ada)),
      ],
      shares(50 * ada),
      [],
      [],
    ),
  )
}

test validator_accepts_the_relayer() {
  run(
    Rebalance { outside: 0 },
    tx(
      [pool_input(100 * ada, pool_datum(100 * ada, 0, 0))],
      [pool_output(100 * ada, pool_datum(100 * ada, 0, 0))],
      assets.zero,
      [relayer],
      [],
    ),
  )
}

/// The relayer collects a tagged release: both the pool UTxO and the payout
/// pass through the validator.
test validator_collects_a_payout() {
  let payout = payout_input(0, pool_address(), 10_200_000, tagged(100_000))
  let transaction = tx(
    [pool_input(100 * ada, pool_datum(100 * ada, 0, 0)), payout],
    [pool_output(110_200_000, pool_datum(100 * ada, 0, 100_000))],
    assets.zero,
    [relayer],
    [],
  )
  let unit: Data = Void
  and {
    run(Rebalance { outside: 0 }, transaction),
    pool.spend(
      fixtures.settings_policy,
      share_policy,
      relayer,
      treasury(),
      Some(unit),
      Rebalance { outside: 0 },
      payout_ref(0),
      transaction,
    ),
  }
}

test validator_accepts_a_redemption() {
  run(
    Redeem,
    tx(
      [pool_input(100 * ada, pool_datum(100 * ada, 0, 0))],
      [
        pool_output(90 * ada, pool_datum(90 * ada, 0, 0)),
        output_to(wallet(), assets.from_lovelace(10 * ada)),
      ],
      shares(-10 * ada),
      [],
      [],
    ),
  )
}

test validator_rejects_anyone_else() fail {
  run(
    Rebalance { outside: 0 },
    tx(
      [pool_input(100 * ada, pool_datum(100 * ada, 0, 0))],
      [pool_output(100 * ada, pool_datum(100 * ada, 0, 0))],
      assets.zero,
      [#"0f000000000000000000000000000000000000000000000000000000"],
      [],
    ),
  )
}
