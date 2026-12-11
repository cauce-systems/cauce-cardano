//// Tests of cauce/pool (the `pool` spending validator's rules). One test per
//// invariant INV-P1 … INV-P15 of spec/pool.md, named after its Test column,
//// then focused tests per rule and failure mode. Property tests for INV-P3,
//// INV-P4 and INV-P5 are in cauce/share_math_test.
////
//// Unless a test says otherwise, the pool holds 100 ADA, has 100 000 000
//// shares (1 lovelace each), nothing outside and nothing owed to Cauce.

use aiken/fuzz
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference,
}
use cauce/fixtures
use cauce/pool
use cauce/pool_fixtures.{
  ada, inline, output_to, payout_input, payout_ref, pool_address,
  pool_address_staked, pool_datum, pool_input, pool_output, pool_ref, pool_value,
  relayer, run, run_pool, settings_ref, share_policy, shares, tagged, treasury,
  treasury_output, tx, wallet, wallet_input,
}
use cauce/share_math
use cauce/types.{
  Deposit, PayTreasury, PoolDatum, Rebalance, Redeem, pool_token_name,
}

// --------------------------------- Helpers ------------------------------------

fn base() -> PoolDatum {
  pool_datum(100 * ada, 0, 0)
}

/// The shareholders' value `V = B + O - C` of a pool UTxO with no payouts.
fn value_of(lovelace: Int, datum: PoolDatum) -> Int {
  lovelace + datum.outside - datum.cauce_owed
}

/// Deposit: the pool UTxO and an investor's funds in; the continuing pool
/// UTxO and the investor's new shares out.
fn deposit(
  in_lovelace: Int,
  in_datum: PoolDatum,
  out_lovelace: Int,
  out_datum: PoolDatum,
  minted: Int,
) -> Bool {
  run_pool(
    Deposit,
    tx(
      [pool_input(in_lovelace, in_datum), wallet_input(1_000_000 * ada)],
      [
        pool_output(out_lovelace, out_datum),
        output_to(
          wallet(),
          assets.merge(assets.from_lovelace(2 * ada), shares(minted)),
        ),
      ],
      shares(minted),
      [],
      [],
    ),
  )
}

/// Redeem: the pool UTxO and an investor's shares in; the continuing pool
/// UTxO and the payout out. `burned` is positive.
fn redeem(
  in_lovelace: Int,
  in_datum: PoolDatum,
  out_lovelace: Int,
  out_datum: PoolDatum,
  burned: Int,
) -> Bool {
  run_pool(
    Redeem,
    tx(
      [pool_input(in_lovelace, in_datum), wallet_input(5 * ada)],
      [
        pool_output(out_lovelace, out_datum),
        output_to(wallet(), assets.from_lovelace(in_lovelace - out_lovelace)),
      ],
      shares(-burned),
      [],
      [],
    ),
  )
}

/// Rebalance: the pool UTxO and `payouts` in, the continuing pool UTxO out,
/// with these signers and reference inputs.
fn rebalance(
  outside: Int,
  in_lovelace: Int,
  in_datum: PoolDatum,
  payouts: List<Input>,
  out_lovelace: Int,
  out_datum: PoolDatum,
  signers: List<ByteArray>,
  refs: List<Input>,
) -> Bool {
  run_pool(
    Rebalance { outside },
    tx(
      [pool_input(in_lovelace, in_datum), wallet_input(5 * ada), ..payouts],
      [pool_output(out_lovelace, out_datum)],
      assets.zero,
      signers,
      refs,
    ),
  )
}

/// PayTreasury: the pool UTxO in; the continuing pool UTxO and `paid` out.
fn pay_treasury(
  in_lovelace: Int,
  in_datum: PoolDatum,
  out_lovelace: Int,
  out_datum: PoolDatum,
  paid: Output,
) -> Bool {
  run_pool(
    PayTreasury,
    tx(
      [pool_input(in_lovelace, in_datum)],
      [pool_output(out_lovelace, out_datum), paid],
      assets.zero,
      [],
      [],
    ),
  )
}

/// The treasury output of a sweep of our pool UTxO.
fn to_treasury(lovelace: Int) -> Output {
  treasury_output(lovelace, pool_ref)
}

/// A released order of 10 ADA: price, 1% pool fee, 1% Cauce fee.
fn released_order(index: Int) -> Input {
  payout_input(index, pool_address(), 10_200_000, tagged(100_000))
}

// ------------------------------- Invariants -----------------------------------

/// INV-P1: the pool NFT can't leave the pool UTxO's address. (The policy side,
/// one NFT ever, is in cauce/share_policy_test.)
test inv_p1_single_pool_nft() fail {
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base()), wallet_input(100 * ada)],
      [
        Output {
          address: wallet(),
          value: pool_value(150 * ada),
          datum: inline(pool_datum(150 * ada, 0, 0)),
          reference_script: None,
        },
      ],
      shares(50 * ada),
      [],
      [],
    ),
  )
}

/// INV-P2: a deposit mints exactly the shares the datum adds, and a
/// redemption burns exactly the shares the datum removes.
test inv_p2_shares_track_supply() {
  and {
    deposit(100 * ada, base(), 150 * ada, pool_datum(150 * ada, 0, 0), 50 * ada),
    redeem(100 * ada, base(), 90 * ada, pool_datum(90 * ada, 0, 0), 10 * ada),
  }
}

/// INV-P3: V = 103 ADA, S = 100 000 000, d = 7 ADA:
/// floor(7e6 * 1e8 / 1.03e8) = 6 796 116 shares, exactly.
test inv_p3_deposit_mints_fair_shares() {
  let start = pool_datum(100 * ada, 0, 0)
  deposit(
    103 * ada,
    start,
    110 * ada,
    pool_datum(100 * ada + 6_796_116, 0, 0),
    6_796_116,
  )
}

/// INV-P4: V = 103 ADA, S = 100 000 000, m = 3 333 333:
/// floor(3 333 333 * 1.03e8 / 1e8) = 3 433 332 lovelace at most.
test inv_p4_redeem_pays_at_most_fair_value() {
  redeem(
    103 * ada,
    pool_datum(100 * ada, 0, 0),
    103 * ada - 3_433_332,
    pool_datum(100 * ada - 3_333_333, 0, 0),
    3_333_333,
  )
}

/// INV-P5: after the deposit of INV-P3 and the redemption of INV-P4, the value
/// per share is no lower (compared cross-multiplied).
test inv_p5_rounding_favors_pool() {
  let start = pool_datum(100 * ada, 0, 0)
  let v0 = value_of(103 * ada, start)
  let after_deposit = pool_datum(100 * ada + 6_796_116, 0, 0)
  let after_redeem = pool_datum(100 * ada - 3_333_333, 0, 0)
  and {
    deposit(103 * ada, start, 110 * ada, after_deposit, 6_796_116),
    redeem(103 * ada, start, 103 * ada - 3_433_332, after_redeem, 3_333_333),
    share_math.value_per_share_not_lower(
      v0,
      start.shares,
      value_of(110 * ada, after_deposit),
      after_deposit.shares,
    ),
    share_math.value_per_share_not_lower(
      v0,
      start.shares,
      value_of(103 * ada - 3_433_332, after_redeem),
      after_redeem.shares,
    ),
  }
}

/// INV-P6: the relayer spent 10 ADA on Base for an order (O = 50 ADA still
/// counts it). It collects the release (10.2 ADA, 0.1 ADA of it Cauce's) and
/// reports the price spent (O: 50 -> 40). V rises by the 0.1 ADA pool fee,
/// with no shares minted.
test inv_p6_fees_raise_share_value() {
  let before = pool_datum(100 * ada, 50 * ada, 0)
  let after = pool_datum(100 * ada, 40 * ada, 100_000)
  let v_before = value_of(100 * ada, before)
  let v_after = value_of(110_200_000, after)
  and {
    rebalance(
      40 * ada,
      100 * ada,
      before,
      [released_order(0)],
      110_200_000,
      after,
      [relayer],
      [],
    ),
    v_after - v_before == 100_000,
    after.shares == before.shares,
  }
}

/// INV-P7: O = 980 ADA, cap 1 000 ADA: sending 50 ADA out would record 1 030.
test inv_p7_outside_balance_capped() fail {
  let start = pool_datum(1_080 * ada, 980 * ada, 0)
  rebalance(
    1_030 * ada,
    100 * ada,
    start,
    [],
    50 * ada,
    pool_datum(1_080 * ada, 1_030 * ada, 0),
    [relayer],
    [settings_ref()],
  )
}

/// INV-P8: a valid inbound rebalance, signed by someone else.
test inv_p8_rebalance_requires_relayer() fail {
  let start = pool_datum(150 * ada, 50 * ada, 0)
  rebalance(
    20 * ada,
    100 * ada,
    start,
    [],
    130 * ada,
    pool_datum(150 * ada, 20 * ada, 0),
    [#"0f000000000000000000000000000000000000000000000000000000"],
    [],
  )
}

/// INV-P9: a 50 ADA payout at the pool address (under another stake
/// credential) collected by a deposit. The share math is otherwise right
/// (V = 150 ADA, d = 50 ADA, m = 33 333 333), so only the payout rule stops
/// it.
test inv_p9_payouts_only_through_rebalance() fail {
  let donation = payout_input(
    0,
    pool_address_staked(#"57a4e0"),
    50 * ada,
    NoDatum,
  )
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base()), donation, wallet_input(100 * ada)],
      [pool_output(200 * ada, pool_datum(100 * ada + 33_333_333, 0, 0))],
      shares(33_333_333),
      [],
      [],
    ),
  )
}

/// INV-P10: B = 100 ADA but all of it is owed to Cauce: V = 0. (Rule 5 keeps
/// V >= pool_min_ada in any pool UTxO the validators produced, so this is
/// defense in depth.)
test inv_p10_no_division_by_zero() fail {
  let broke = pool_datum(100 * ada, 0, 100 * ada)
  deposit(100 * ada, broke, 150 * ada, pool_datum(150 * ada, 0, 100 * ada), 1)
}

/// V < 0 with a negative share count (a datum no launch produces): the
/// floor would come out positive, so only `V > 0` stops the deposit.
test deposit_into_negative_value_fails() fail {
  let malformed = pool_datum(-100 * ada, 0, 150 * ada)
  // V = 100 - 150 = -50 ADA; m = floor(100e6 * -100e6 / -50e6) = 200e6.
  deposit(
    100 * ada,
    malformed,
    200 * ada,
    pool_datum(100 * ada, 0, 150 * ada),
    200 * ada,
  )
}

/// INV-P11: a tagged release, a donation without datum and a payout with
/// another datum shape are collected together. `cauce_owed` rises by exactly
/// the tag; the rest is the shareholders'.
test inv_p11_cauce_fees_held_apart() {
  let other_shape: Data = 42
  let payouts = [
    released_order(0),
    payout_input(1, pool_address(), 3 * ada, NoDatum),
    payout_input(
      2,
      pool_address_staked(#"57a4e0"),
      2 * ada,
      InlineDatum(other_shape),
    ),
  ]
  let after = pool_datum(100 * ada, 0, 100_000)
  and {
    rebalance(0, 100 * ada, base(), payouts, 115_200_000, after, [relayer], []),
    value_of(115_200_000, after) == 100 * ada + 15_100_000,
  }
}

/// INV-P12: O = 100 ADA, B = 20 ADA, 10 ADA owed. A fair redemption of 9 ADA
/// would leave 11 ADA, less than 10 owed + 2 min-ADA.
test inv_p12_cauce_owed_always_backed() fail {
  let start = pool_datum(110 * ada, 100 * ada, 10 * ada)
  redeem(
    20 * ada,
    start,
    11 * ada,
    pool_datum(101 * ada, 100 * ada, 10 * ada),
    9 * ada,
  )
}

/// INV-P13: 10 ADA owed, all of it to the treasury in an output tagged with
/// this pool UTxO, `cauce_owed` back to 0.
test inv_p13_treasury_paid_only_what_is_owed() {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(100 * ada, 0, 0),
    to_treasury(10 * ada),
  )
}

/// INV-P14: bringing money back, and writing the outside balance down, work
/// without the Settings reference input.
test inv_p14_settings_only_to_raise_outside() {
  let start = pool_datum(150 * ada, 50 * ada, 0)
  and {
    rebalance(
      20 * ada,
      100 * ada,
      start,
      [],
      130 * ada,
      pool_datum(150 * ada, 20 * ada, 0),
      [relayer],
      [],
    ),
    rebalance(
      0,
      100 * ada,
      start,
      [],
      100 * ada,
      pool_datum(150 * ada, 0, 0),
      [relayer],
      [],
    ),
  }
}

/// INV-P15: someone parks a token in the continuing pool output.
test inv_p15_pool_utxo_holds_only_ada_and_nft() fail {
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base()), wallet_input(100 * ada)],
      [
        Output {
          ..pool_output(150 * ada, pool_datum(150 * ada, 0, 0)),
          value: pool_value(150 * ada) |> assets.add(#"0123", "junk", 1),
        },
      ],
      shares(50 * ada),
      [],
      [],
    ),
  )
}

// ------------------------------ Rules 1 to 5 ----------------------------------

test continuing_output_other_stake_credential_fails() fail {
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base())],
      [
        Output {
          ..pool_output(150 * ada, pool_datum(150 * ada, 0, 0)),
          address: pool_address_staked(#"57a4e0"),
        },
      ],
      shares(50 * ada),
      [],
      [],
    ),
  )
}

test continuing_output_datum_hash_fails() fail {
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base())],
      [
        Output {
          ..pool_output(150 * ada, pool_datum(150 * ada, 0, 0)),
          datum: DatumHash(#"00"),
        },
      ],
      shares(50 * ada),
      [],
      [],
    ),
  )
}

test continuing_output_wrong_datum_shape_fails() fail {
  let junk: Data = 42
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base())],
      [
        Output {
          ..pool_output(150 * ada, pool_datum(150 * ada, 0, 0)),
          datum: InlineDatum(junk),
        },
      ],
      shares(50 * ada),
      [],
      [],
    ),
  )
}

test no_continuing_output_fails() fail {
  run_pool(
    Redeem,
    tx(
      [pool_input(100 * ada, base())],
      [output_to(wallet(), assets.from_lovelace(100 * ada))],
      shares(-100 * ada),
      [],
      [],
    ),
  )
}

test pool_output_holding_shares_fails() fail {
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base())],
      [
        Output {
          ..pool_output(150 * ada, pool_datum(150 * ada, 0, 0)),
          value: pool_value(150 * ada) |> assets.merge(shares(50 * ada)),
        },
      ],
      shares(50 * ada),
      [],
      [],
    ),
  )
}

/// Rule 5, `C' >= 0`. The validators never produce a negative `cauce_owed`,
/// so the input here is malformed and carried over unchanged (C' = F).
test negative_cauce_owed_fails() fail {
  let start = pool_datum(150 * ada, 50 * ada, -1)
  rebalance(
    50 * ada,
    100 * ada,
    start,
    [],
    100 * ada,
    pool_datum(150 * ada, 50 * ada, -1),
    [relayer],
    [],
  )
}

// --------------------------------- Deposit ------------------------------------

test deposit_minting_one_more_share_fails() fail {
  deposit(
    103 * ada,
    pool_datum(100 * ada, 0, 0),
    110 * ada,
    pool_datum(100 * ada + 6_796_117, 0, 0),
    6_796_117,
  )
}

/// The datum records the fair S + m, but one more share is minted: only the
/// exact-mint check stops it.
test deposit_minting_more_than_the_datum_records_fails() fail {
  deposit(
    103 * ada,
    pool_datum(100 * ada, 0, 0),
    110 * ada,
    pool_datum(100 * ada + 6_796_116, 0, 0),
    6_796_117,
  )
}

test deposit_minting_one_less_share_fails() fail {
  deposit(
    103 * ada,
    pool_datum(100 * ada, 0, 0),
    110 * ada,
    pool_datum(100 * ada + 6_796_115, 0, 0),
    6_796_115,
  )
}

test deposit_datum_out_of_step_with_mint_fails() fail {
  deposit(
    100 * ada,
    base(),
    150 * ada,
    pool_datum(150 * ada + 1, 0, 0),
    50 * ada,
  )
}

test deposit_of_nothing_fails() fail {
  deposit(100 * ada, base(), 100 * ada, base(), 0)
}

test deposit_changing_outside_fails() fail {
  deposit(100 * ada, base(), 150 * ada, pool_datum(150 * ada, 1, 0), 50 * ada)
}

test deposit_changing_cauce_owed_fails() fail {
  let start = pool_datum(100 * ada, 0, 5 * ada)
  // V = 100 ADA, so 50 ADA mints 50 ADA of shares; C' must stay 5 ADA.
  deposit(105 * ada, start, 155 * ada, pool_datum(150 * ada, 0, 0), 50 * ada)
}

test deposit_minting_the_pool_token_too_fails() fail {
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base())],
      [pool_output(150 * ada, pool_datum(150 * ada, 0, 0))],
      shares(50 * ada) |> assets.add(share_policy, pool_token_name, 1),
      [],
      [],
    ),
  )
}

/// Outside money counts in the price: V = 50 ADA on Cardano + 50 outside, so
/// 10 ADA buys 10 ADA's worth of the 100 ADA pool.
test deposit_prices_outside_balance() {
  let start = pool_datum(100 * ada, 50 * ada, 0)
  deposit(
    50 * ada,
    start,
    60 * ada,
    pool_datum(110 * ada, 50 * ada, 0),
    10 * ada,
  )
}

// #11 evidence: first-depositor inflation. A launch at the 2 ADA minimum, then
// a 1 000 ADA donation the relayer collected: one share is worth ~501
// lovelace.

fn inflated() -> PoolDatum {
  pool_datum(2 * ada, 0, 0)
}

test inflation_small_deposit_rounding_to_zero_fails() fail {
  // floor(500 * 2e6 / 1.002e9) = 0: the deposit must mint at least one.
  deposit(
    1_002 * ada,
    inflated(),
    1_002 * ada + 500,
    pool_datum(2 * ada + 1, 0, 0),
    1,
  )
}

test inflation_costs_a_depositor_less_than_one_share() {
  // floor(500e6 * 2e6 / 1.002e9) = 998 003.
  let d = 500 * ada
  let v = 1_002 * ada
  let m = 998_003
  and {
    deposit(v, inflated(), v + d, pool_datum(2 * ada + m, 0, 0), m),
    // What the depositor gave up is less than one share's worth: (d - m*V/S) < V/S.
    d * inflated().shares - m * v < v,
  }
}

// --------------------------------- Redeem -------------------------------------

test redeem_paying_one_more_lovelace_fails() fail {
  redeem(
    103 * ada,
    pool_datum(100 * ada, 0, 0),
    103 * ada - 3_433_333,
    pool_datum(100 * ada - 3_333_333, 0, 0),
    3_333_333,
  )
}

test redeem_paying_less_than_fair_passes() {
  redeem(100 * ada, base(), 91 * ada, pool_datum(90 * ada, 0, 0), 10 * ada)
}

test redeem_datum_out_of_step_with_burn_fails() fail {
  redeem(100 * ada, base(), 90 * ada, pool_datum(90 * ada + 1, 0, 0), 10 * ada)
}

/// A "redemption" that mints 10 ADA of shares and pays 10 ADA in: the
/// datum and `p <= floor(m * V / S)` would hold with m = -10 ADA, so only
/// `m > 0` stops it.
test redeem_minting_instead_of_burning_fails() fail {
  run_pool(
    Redeem,
    tx(
      [pool_input(100 * ada, base()), wallet_input(20 * ada)],
      [pool_output(110 * ada, pool_datum(110 * ada, 0, 0))],
      shares(10 * ada),
      [],
      [],
    ),
  )
}

test redeem_changing_outside_fails() fail {
  redeem(100 * ada, base(), 90 * ada, pool_datum(90 * ada, 1, 0), 10 * ada)
}

test redeem_last_share_fails() fail {
  redeem(100 * ada, base(), 2 * ada, pool_datum(0, 0, 0), 100 * ada)
}

/// V = 20 ADA here + 180 ADA outside. 18 ADA of shares can be paid from the
/// 20 on Cardano, leaving the 2 ADA minimum.
test redeem_pays_from_cardano_balance() {
  let start = pool_datum(200 * ada, 180 * ada, 0)
  redeem(
    20 * ada,
    start,
    2 * ada,
    pool_datum(182 * ada, 180 * ada, 0),
    18 * ada,
  )
}

test redeem_beyond_cardano_balance_fails() fail {
  let start = pool_datum(200 * ada, 180 * ada, 0)
  redeem(
    20 * ada,
    start,
    1 * ada,
    pool_datum(181 * ada, 180 * ada, 0),
    19 * ada,
  )
}

test redeem_down_to_cauce_backing_passes() {
  let start = pool_datum(110 * ada, 100 * ada, 10 * ada)
  redeem(
    20 * ada,
    start,
    12 * ada,
    pool_datum(102 * ada, 100 * ada, 10 * ada),
    8 * ada,
  )
}

// -------------------------------- Rebalance -----------------------------------

test rebalance_outbound_passes() {
  rebalance(
    50 * ada,
    100 * ada,
    base(),
    [],
    50 * ada,
    pool_datum(100 * ada, 50 * ada, 0),
    [relayer],
    [settings_ref()],
  )
}

test rebalance_outbound_up_to_cap_passes() {
  let start = pool_datum(1_080 * ada, 980 * ada, 0)
  rebalance(
    1_000 * ada,
    100 * ada,
    start,
    [],
    80 * ada,
    pool_datum(1_080 * ada, 1_000 * ada, 0),
    [relayer],
    [settings_ref()],
  )
}

test rebalance_outbound_without_settings_fails() fail {
  rebalance(
    50 * ada,
    100 * ada,
    base(),
    [],
    50 * ada,
    pool_datum(100 * ada, 50 * ada, 0),
    [relayer],
    [],
  )
}

test rebalance_outbound_writing_down_fails() fail {
  // 50 ADA leaves but only 40 is recorded.
  rebalance(
    40 * ada,
    100 * ada,
    base(),
    [],
    50 * ada,
    pool_datum(100 * ada, 40 * ada, 0),
    [relayer],
    [settings_ref()],
  )
}

test rebalance_outbound_collecting_payouts_fails() fail {
  // 105 ADA in (pool + a 5 ADA donation), 50 out: w = 55, recorded in full.
  rebalance(
    55 * ada,
    100 * ada,
    base(),
    [payout_input(0, pool_address(), 5 * ada, NoDatum)],
    50 * ada,
    pool_datum(100 * ada, 55 * ada, 0),
    [relayer],
    [settings_ref()],
  )
}

test rebalance_inbound_raising_outside_fails() fail {
  // 10 ADA comes in, yet `outside` goes up.
  let start = pool_datum(150 * ada, 50 * ada, 0)
  rebalance(
    60 * ada,
    100 * ada,
    start,
    [],
    110 * ada,
    pool_datum(150 * ada, 60 * ada, 0),
    [relayer],
    [settings_ref()],
  )
}

test rebalance_negative_outside_fails() fail {
  let start = pool_datum(150 * ada, 50 * ada, 0)
  rebalance(
    -1,
    100 * ada,
    start,
    [],
    100 * ada,
    pool_datum(150 * ada, -1, 0),
    [relayer],
    [],
  )
}

test rebalance_datum_outside_differs_from_redeemer_fails() fail {
  let start = pool_datum(150 * ada, 50 * ada, 0)
  rebalance(
    20 * ada,
    100 * ada,
    start,
    [],
    130 * ada,
    pool_datum(150 * ada, 30 * ada, 0),
    [relayer],
    [],
  )
}

test rebalance_changing_shares_fails() fail {
  let start = pool_datum(150 * ada, 50 * ada, 0)
  rebalance(
    20 * ada,
    100 * ada,
    start,
    [],
    130 * ada,
    pool_datum(151 * ada, 20 * ada, 0),
    [relayer],
    [],
  )
}

test rebalance_minting_shares_fails() fail {
  let start = pool_datum(150 * ada, 50 * ada, 0)
  run_pool(
    Rebalance { outside: 20 * ada },
    tx(
      [pool_input(100 * ada, start)],
      [pool_output(130 * ada, pool_datum(150 * ada, 20 * ada, 0))],
      shares(1),
      [relayer],
      [],
    ),
  )
}

test rebalance_outbound_spending_cauce_owed_fails() fail {
  // B = 20, 10 ADA owed: sending 9 out leaves 11 < 10 + 2.
  let start = pool_datum(110 * ada, 100 * ada, 10 * ada)
  rebalance(
    109 * ada,
    20 * ada,
    start,
    [],
    11 * ada,
    pool_datum(110 * ada, 109 * ada, 10 * ada),
    [relayer],
    [settings_ref()],
  )
}

/// #11 evidence: outside manipulation. The relayer can't write the outside
/// balance up without sending the lovelace out, even with Settings present.
test rebalance_reporting_a_gain_fails() fail {
  let start = pool_datum(150 * ada, 50 * ada, 0)
  rebalance(
    500 * ada,
    100 * ada,
    start,
    [],
    100 * ada,
    pool_datum(150 * ada, 500 * ada, 0),
    [relayer],
    [settings_ref()],
  )
}

// --------------------------------- Payouts ------------------------------------

/// The payout input's own check: the pool UTxO is in the transaction.
test payout_spent_with_pool_under_rebalance_passes() {
  let after = pool_datum(100 * ada, 0, 100_000)
  let staked = payout_input(
    0,
    pool_address_staked(#"57a4e0"),
    10_200_000,
    tagged(100_000),
  )
  let transaction = tx(
    [pool_input(100 * ada, base()), staked],
    [pool_output(110_200_000, after)],
    assets.zero,
    [relayer],
    [],
  )
  and {
    run(Rebalance { outside: 0 }, payout_ref(0), transaction),
    run_pool(Rebalance { outside: 0 }, transaction),
  }
}

test payout_without_pool_utxo_fails() fail {
  run(
    Rebalance { outside: 0 },
    payout_ref(0),
    tx(
      [released_order(0), wallet_input(5 * ada)],
      [output_to(wallet(), assets.from_lovelace(15 * ada))],
      assets.zero,
      [relayer],
      [],
    ),
  )
}

test payout_with_redeem_fails() fail {
  run_pool(
    Redeem,
    tx(
      [pool_input(100 * ada, base()), released_order(0)],
      [pool_output(100 * ada, pool_datum(90 * ada, 0, 100_000))],
      shares(-10 * ada),
      [],
      [],
    ),
  )
}

/// The sweep would otherwise balance: B_in = 122.2 ADA, F = 10.1 ADA, and
/// exactly 10.1 ADA goes to the treasury.
test payout_with_pay_treasury_fails() fail {
  run_pool(
    PayTreasury,
    tx(
      [
        pool_input(112 * ada, pool_datum(100 * ada, 0, 10 * ada)),
        released_order(0),
      ],
      [
        pool_output(112_100_000, pool_datum(100 * ada, 0, 0)),
        to_treasury(10_100_000),
      ],
      assets.zero,
      [],
      [],
    ),
  )
}

test collect_cauce_owed_under_counted_fails() fail {
  rebalance(
    0,
    100 * ada,
    base(),
    [released_order(0)],
    110_200_000,
    pool_datum(100 * ada, 0, 99_999),
    [relayer],
    [],
  )
}

test collect_cauce_owed_over_counted_fails() fail {
  rebalance(
    0,
    100 * ada,
    base(),
    [released_order(0)],
    110_200_000,
    pool_datum(100 * ada, 0, 100_001),
    [relayer],
    [],
  )
}

test collect_fee_above_payout_fails() fail {
  rebalance(
    0,
    100 * ada,
    base(),
    [payout_input(0, pool_address(), 2 * ada, tagged(2 * ada + 1))],
    102 * ada,
    pool_datum(100 * ada, 0, 2 * ada + 1),
    [relayer],
    [],
  )
}

/// A -1 tag next to a real release: F = 99 999 stays non-negative, so only
/// the tag's own bound stops it from shaving Cauce's fee.
test collect_negative_fee_fails() fail {
  rebalance(
    0,
    100 * ada,
    base(),
    [released_order(0), payout_input(1, pool_address(), 2 * ada, tagged(-1))],
    112_200_000,
    pool_datum(100 * ada, 0, 99_999),
    [relayer],
    [],
  )
}

test collect_fee_equal_to_payout_passes() {
  rebalance(
    0,
    100 * ada,
    base(),
    [payout_input(0, pool_address(), 2 * ada, tagged(2 * ada))],
    102 * ada,
    pool_datum(100 * ada, 0, 2 * ada),
    [relayer],
    [],
  )
}

// ------------------------------- PayTreasury ----------------------------------

test pay_treasury_below_threshold_fails() fail {
  pay_treasury(
    111_999_999,
    pool_datum(100 * ada, 0, 9_999_999),
    102 * ada,
    pool_datum(100 * ada, 0, 0),
    to_treasury(9_999_999),
  )
}

test pay_treasury_to_someone_else_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(100 * ada, 0, 0),
    Output { ..to_treasury(10 * ada), address: wallet() },
  )
}

test pay_treasury_less_than_owed_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    103 * ada,
    pool_datum(100 * ada, 0, 0),
    to_treasury(9 * ada),
  )
}

test pay_treasury_more_than_owed_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    101 * ada,
    pool_datum(100 * ada, 0, 0),
    to_treasury(11 * ada),
  )
}

test pay_treasury_short_output_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(100 * ada, 0, 0),
    to_treasury(9 * ada),
  )
}

test pay_treasury_keeping_cauce_owed_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    to_treasury(10 * ada),
  )
}

test pay_treasury_changing_shares_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(101 * ada, 0, 0),
    to_treasury(10 * ada),
  )
}

test pay_treasury_minting_fails() fail {
  run_pool(
    PayTreasury,
    tx(
      [pool_input(112 * ada, pool_datum(100 * ada, 0, 10 * ada))],
      [
        pool_output(102 * ada, pool_datum(100 * ada, 0, 0)),
        to_treasury(10 * ada),
      ],
      shares(1),
      [],
      [],
    ),
  )
}

test pay_treasury_untagged_output_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(100 * ada, 0, 0),
    output_to(treasury(), assets.from_lovelace(10 * ada)),
  )
}

test pay_treasury_tagged_with_another_utxo_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(100 * ada, 0, 0),
    treasury_output(10 * ada, payout_ref(0)),
  )
}

/// The treasury's payment key, but someone else's stake credential.
test pay_treasury_under_another_stake_credential_fails() fail {
  pay_treasury(
    112 * ada,
    pool_datum(100 * ada, 0, 10 * ada),
    102 * ada,
    pool_datum(100 * ada, 0, 0),
    Output {
      ..to_treasury(10 * ada),
      address: Address {
        payment_credential: treasury().payment_credential,
        stake_credential: Some(Inline(VerificationKey(#"57a4e0"))),
      },
    },
  )
}

// A second pool (a relaunch, say) with its own share policy and the same
// treasury, also owed 10 ADA.

const other_policy: PolicyId =
  #"0b0b0000000000000000000000000000000000000000000000000000"

const other_ref: OutputReference =
  OutputReference { transaction_id: #"b001", output_index: 0 }

fn other_pool_output(lovelace: Int, datum: PoolDatum) -> Output {
  Output {
    address: address.from_script(
      #"b0010000000000000000000000000000000000000000000000000000",
    ),
    value: assets.from_lovelace(lovelace)
      |> assets.add(other_policy, pool_token_name, 1),
    datum: inline(datum),
    reference_script: None,
  }
}

/// Both pools swept in one transaction with a single 10 ADA treasury output:
/// without the tag, each sweep would accept the same output and the sender
/// would keep the other 10 ADA. The output is tagged for our pool, so ours
/// passes and the other pool's sweep fails.
test pay_treasury_two_pools_sharing_one_output_fail() fail {
  let owed = pool_datum(100 * ada, 0, 10 * ada)
  let swept = pool_datum(100 * ada, 0, 0)
  let transaction = tx(
    [
      pool_input(112 * ada, owed),
      Input {
        output_reference: other_ref,
        output: other_pool_output(112 * ada, owed),
      },
    ],
    [
      pool_output(102 * ada, swept),
      other_pool_output(102 * ada, swept),
      to_treasury(10 * ada),
    ],
    assets.zero,
    [],
    [],
  )
  and {
    run_pool(PayTreasury, transaction),
    pool.spend(
      fixtures.settings_policy,
      other_policy,
      relayer,
      treasury(),
      PayTreasury,
      other_ref,
      transaction,
    ),
  }
}

// ----------------------------- Property: deposit ------------------------------

/// For random pools (S shares, B lovelace) and deposits d, the validator
/// accepts the deposit that mints exactly floor(d * S / V) shares whenever
/// that is at least one.
test prop_deposit_accepts_the_floor_share(
  sample via fuzz.tuple3(
    fuzz.int_between(1, 1_000_000_000_000_000),
    fuzz.int_between(2_000_000, 1_000_000_000_000_000),
    fuzz.int_between(1, 10_000_000_000_000),
  ),
) {
  let (s, b, d) = sample
  let m = share_math.deposit_shares(d, s, b)
  if m > 0 {
    deposit(b, pool_datum(s, 0, 0), b + d, pool_datum(s + m, 0, 0), m)
  } else {
    True
  }
}

// ------------------------------ Rule 1 (two NFTs) -----------------------------

/// Rule 1: a second input holding a pool NFT, in someone's wallet
/// (impossible after a one-shot launch, checked anyway).
test two_pool_nft_inputs_fail() fail {
  let twin = Input {
    output_reference: payout_ref(7),
    output: Output { ..pool_output(100 * ada, base()), address: wallet() },
  }
  run_pool(
    Deposit,
    tx(
      [pool_input(100 * ada, base()), twin],
      [pool_output(150 * ada, pool_datum(150 * ada, 0, 0))],
      shares(50 * ada),
      [],
      [],
    ),
  )
}
