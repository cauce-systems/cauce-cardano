//// The `share` minting policy's rules. Spec: spec/pool.md › Validator rules
//// › `share`. validators/share.ak only calls `mint`. Tests:
//// cauce/share_policy_test.

use aiken/collection/dict
use aiken/collection/list
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, OutputReference, Transaction}
use cauce/types.{PoolDatum, pool_min_ada, pool_token_name, share_token_name}

/// Mint or burn under `policy_id` (the `share(seed)` policy). The case is read
/// from the mint field:
///
/// - Launch (`+1 "pool"`): `seed` is spent, `d0 >= pool_min_ada` shares are
///   minted, and exactly one output holds the NFT, with inline datum
///   `{ shares: d0, outside: 0, cauce_owed: 0 }` and a value of exactly
///   lovelace (at least `d0`) plus the NFT.
/// - Shares only (`"pool"` untouched, `"share"` non-zero): an input holding
///   the pool NFT is spent; the pool validator checks the amount.
/// - Anything else fails, including any other asset name and burning the NFT.
pub fn mint(seed: OutputReference, policy_id: PolicyId, tx: Transaction) -> Bool {
  let minted = dict.to_pairs(assets.tokens(tx.mint, policy_id))
  expect
    list.all(
      minted,
      fn(pair) {
        let Pair(name, _) = pair
        name == pool_token_name || name == share_token_name
      },
    )
  let pool_minted = assets.quantity_of(tx.mint, policy_id, pool_token_name)
  let share_minted = assets.quantity_of(tx.mint, policy_id, share_token_name)
  if pool_minted == 1 {
    launch(seed, policy_id, share_minted, tx)
  } else if pool_minted == 0 && share_minted != 0 {
    list.any(
      tx.inputs,
      fn(input) {
        assets.quantity_of(input.output.value, policy_id, pool_token_name) != 0
      },
    )
  } else {
    fail @"share: only a launch or a shares-only mint is allowed"
  }
}

fn launch(
  seed: OutputReference,
  policy_id: PolicyId,
  d0: Int,
  tx: Transaction,
) -> Bool {
  expect list.any(tx.inputs, fn(input) { input.output_reference == seed })
  expect d0 >= pool_min_ada
  expect [pool_output] = list.filter(
    tx.outputs,
    fn(output) {
      assets.quantity_of(output.value, policy_id, pool_token_name) != 0
    },
  )
  expect InlineDatum(raw) = pool_output.datum
  expect datum: PoolDatum = raw
  and {
    datum == PoolDatum { shares: d0, outside: 0, cauce_owed: 0 },
    assets.has_nft_strict(pool_output.value, policy_id, pool_token_name),
    assets.lovelace_of(pool_output.value) >= d0,
  }
}
