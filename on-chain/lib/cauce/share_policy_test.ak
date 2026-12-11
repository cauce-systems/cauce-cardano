//// Tests of cauce/share_policy (the `share` minting policy's rules,
//// spec/pool.md › `share`): the one-shot launch, shares-only mints and
//// burns, and everything else failing. Part of INV-P1 and INV-P2.

use cardano/assets.{Assets}
use cardano/transaction.{DatumHash, Input, NoDatum, Output, OutputReference}
use cauce/pool_fixtures.{
  ada, inline, output_to, pool_address, pool_datum, pool_input, pool_value,
  share_policy, shares, tx, wallet, wallet_input,
}
use cauce/share_policy.{mint}
use cauce/types.{PoolDatum, pool_token_name}

const seed: OutputReference =
  OutputReference { transaction_id: #"5eed", output_index: 3 }

fn seed_input() -> Input {
  Input { ..wallet_input(200 * ada), output_reference: seed }
}

fn nft(quantity: Int) -> Assets {
  assets.from_asset(share_policy, pool_token_name, quantity)
}

fn launch_mint(d0: Int) -> Assets {
  assets.merge(nft(1), shares(d0))
}

/// The pool output of a launch: `lovelace`, the NFT and `datum`.
fn launched(lovelace: Int, datum: PoolDatum) -> Output {
  Output {
    address: pool_address(),
    value: pool_value(lovelace),
    datum: inline(datum),
    reference_script: None,
  }
}

fn launch(inputs: List<Input>, outputs: List<Output>, minted: Assets) -> Bool {
  mint(seed, share_policy, tx(inputs, outputs, minted, [], []))
}

fn d0_shares_to_launcher(d0: Int) -> Output {
  output_to(wallet(), assets.merge(assets.from_lovelace(2 * ada), shares(d0)))
}

// --------------------------------- Launch -------------------------------------

test launch_passes() {
  launch(
    [seed_input()],
    [
      launched(100 * ada, pool_datum(100 * ada, 0, 0)),
      d0_shares_to_launcher(100 * ada),
    ],
    launch_mint(100 * ada),
  )
}

test launch_at_minimum_passes() {
  launch(
    [seed_input()],
    [launched(2 * ada, pool_datum(2 * ada, 0, 0))],
    launch_mint(2 * ada),
  )
}

test launch_with_more_lovelace_than_d0_passes() {
  launch(
    [seed_input()],
    [launched(5 * ada, pool_datum(2 * ada, 0, 0))],
    launch_mint(2 * ada),
  )
}

/// INV-P1: the seed can be spent once, so a second launch can't happen.
test launch_without_seed_fails() fail {
  launch(
    [wallet_input(200 * ada)],
    [launched(100 * ada, pool_datum(100 * ada, 0, 0))],
    launch_mint(100 * ada),
  )
}

test launch_of_two_nfts_fails() fail {
  launch(
    [seed_input()],
    [
      Output {
        ..launched(100 * ada, pool_datum(100 * ada, 0, 0)),
        value: pool_value(100 * ada) |> assets.merge(nft(1)),
      },
    ],
    assets.merge(nft(2), shares(100 * ada)),
  )
}

test launch_below_minimum_fails() fail {
  launch(
    [seed_input()],
    [launched(2 * ada, pool_datum(2 * ada - 1, 0, 0))],
    launch_mint(2 * ada - 1),
  )
}

test launch_without_shares_fails() fail {
  launch([seed_input()], [launched(2 * ada, pool_datum(0, 0, 0))], nft(1))
}

test launch_lovelace_below_d0_fails() fail {
  launch(
    [seed_input()],
    [launched(100 * ada - 1, pool_datum(100 * ada, 0, 0))],
    launch_mint(100 * ada),
  )
}

test launch_datum_shares_out_of_step_fails() fail {
  launch(
    [seed_input()],
    [launched(100 * ada, pool_datum(100 * ada + 1, 0, 0))],
    launch_mint(100 * ada),
  )
}

test launch_with_outside_balance_fails() fail {
  launch(
    [seed_input()],
    [launched(100 * ada, pool_datum(100 * ada, 1, 0))],
    launch_mint(100 * ada),
  )
}

test launch_with_cauce_owed_fails() fail {
  launch(
    [seed_input()],
    [launched(100 * ada, pool_datum(100 * ada, 0, 1))],
    launch_mint(100 * ada),
  )
}

test launch_with_datum_hash_fails() fail {
  launch(
    [seed_input()],
    [
      Output {
        ..launched(100 * ada, pool_datum(100 * ada, 0, 0)),
        datum: DatumHash(#"00"),
      },
    ],
    launch_mint(100 * ada),
  )
}

test launch_without_datum_fails() fail {
  launch(
    [seed_input()],
    [
      Output {
        ..launched(100 * ada, pool_datum(100 * ada, 0, 0)),
        datum: NoDatum,
      },
    ],
    launch_mint(100 * ada),
  )
}

test launch_with_shares_in_pool_output_fails() fail {
  launch(
    [seed_input()],
    [
      Output {
        ..launched(100 * ada, pool_datum(100 * ada, 0, 0)),
        value: pool_value(100 * ada) |> assets.merge(shares(100 * ada)),
      },
    ],
    launch_mint(100 * ada),
  )
}

test launch_with_foreign_token_in_pool_output_fails() fail {
  launch(
    [seed_input()],
    [
      Output {
        ..launched(100 * ada, pool_datum(100 * ada, 0, 0)),
        value: pool_value(100 * ada) |> assets.add(#"0123", "junk", 1),
      },
    ],
    launch_mint(100 * ada),
  )
}

test launch_with_extra_asset_name_fails() fail {
  launch(
    [seed_input()],
    [launched(100 * ada, pool_datum(100 * ada, 0, 0))],
    launch_mint(100 * ada) |> assets.add(share_policy, "other", 1),
  )
}

test launch_without_pool_output_fails() fail {
  // The NFT is minted but goes nowhere the policy can see: impossible on the
  // ledger, still rejected.
  launch(
    [seed_input()],
    [d0_shares_to_launcher(100 * ada)],
    launch_mint(100 * ada),
  )
}

// ------------------------------- Shares only ----------------------------------

fn the_pool() -> Input {
  pool_input(100 * ada, pool_datum(100 * ada, 0, 0))
}

/// INV-P2: shares move only with the pool UTxO; the pool validator checks how
/// many.
test shares_minted_with_pool_input_pass() {
  mint(
    seed,
    share_policy,
    tx([the_pool(), wallet_input(50 * ada)], [], shares(50 * ada), [], []),
  )
}

test shares_burned_with_pool_input_pass() {
  mint(seed, share_policy, tx([the_pool()], [], shares(-10 * ada), [], []))
}

test shares_minted_without_pool_input_fail() fail {
  mint(
    seed,
    share_policy,
    tx([wallet_input(50 * ada)], [], shares(50 * ada), [], []),
  )
}

test burning_the_pool_nft_fails() fail {
  mint(seed, share_policy, tx([the_pool()], [], nft(-1), [], []))
}

test burning_the_pool_nft_with_shares_fails() fail {
  mint(
    seed,
    share_policy,
    tx([the_pool()], [], assets.merge(nft(-1), shares(-100 * ada)), [], []),
  )
}

test other_asset_name_with_pool_input_fails() fail {
  mint(
    seed,
    share_policy,
    tx([the_pool()], [], assets.from_asset(share_policy, "other", 1), [], []),
  )
}

test minting_a_second_nft_with_pool_input_fails() fail {
  // Even with the seed and the pool UTxO, a second "pool" plus shares.
  mint(
    seed,
    share_policy,
    tx(
      [seed_input(), the_pool()],
      [launched(100 * ada, pool_datum(100 * ada, 0, 0))],
      assets.merge(nft(2), shares(100 * ada)),
      [],
      [],
    ),
  )
}
