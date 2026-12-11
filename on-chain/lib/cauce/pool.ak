//// The `pool` spending validator's rules. Spec: spec/pool.md › Validator
//// rules › `pool`, and › Share math. validators/pool.ak only calls `spend`.
//// Tests: cauce/pool_test.
////
//// Two kinds of input sit at the pool address (payment credential = the pool
//// script, any stake credential):
////
//// - the pool UTxO, which holds the pool NFT `(share_policy, "pool")` and
////   the pool's state as an inline `PoolDatum`;
//// - payouts, which don't: released orders, tab claims, tab fees, donations.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use cauce/settings
use cauce/share_math
use cauce/types.{
  Deposit, PayTreasury, Payout, PoolDatum, PoolRedeemer, Rebalance, Redeem,
  min_treasury_payout, pool_min_ada, pool_token_name, share_token_name,
}

/// The whole `pool` spending rule for the input at `own_ref`.
///
/// A payout (no pool NFT) passes iff an input holding the pool NFT is spent
/// in the same transaction; the pool UTxO's own rules then reject it unless
/// that input is spent with `Rebalance`. The pool UTxO itself is checked by
/// `pool_utxo`.
pub fn spend(
  settings_policy: PolicyId,
  share_policy: PolicyId,
  relayer: VerificationKeyHash,
  treasury: Address,
  redeemer: PoolRedeemer,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own) = transaction.find_input(tx.inputs, own_ref)
  if holds_pool_nft(own.output, share_policy) {
    pool_utxo(
      settings_policy,
      share_policy,
      relayer,
      treasury,
      redeemer,
      own,
      tx,
    )
  } else {
    payout(share_policy, tx)
  }
}

/// A payout input: passes iff an input holding the pool NFT is spent too.
pub fn payout(share_policy: PolicyId, tx: Transaction) -> Bool {
  list.any(tx.inputs, fn(input) { holds_pool_nft(input.output, share_policy) })
}

/// Whether `output` holds any of the pool NFT.
pub fn holds_pool_nft(output: Output, share_policy: PolicyId) -> Bool {
  assets.quantity_of(output.value, share_policy, pool_token_name) != 0
}

/// Lovelace of `output` that belongs to Cauce: the `cauce_fee` of an inline
/// `Payout` datum, else 0 (a donation). Fails unless
/// `0 <= cauce_fee <= ` the output's lovelace (rule 4).
pub fn cauce_fee_of(output: Output) -> Int {
  when output.datum is {
    InlineDatum(raw) ->
      if raw is Payout { cauce_fee, .. }: Payout {
        expect cauce_fee >= 0
        expect cauce_fee <= assets.lovelace_of(output.value)
        cauce_fee
      } else {
        0
      }
    _ -> 0
  }
}

/// The pool UTxO's rules: rules 1 to 5, then the redeemer's.
fn pool_utxo(
  settings_policy: PolicyId,
  share_policy: PolicyId,
  relayer: VerificationKeyHash,
  treasury: Address,
  redeemer: PoolRedeemer,
  own: Input,
  tx: Transaction,
) -> Bool {
  expect InlineDatum(raw_in) = own.output.datum
  expect PoolDatum { shares: s, outside: o, cauce_owed: c }: PoolDatum = raw_in

  // Rule 1: exactly one input holds the pool NFT (this one).
  expect [_] = list.filter(
    tx.inputs,
    fn(input) { holds_pool_nft(input.output, share_policy) },
  )

  // Rule 2: exactly one output holds it, at the same address (stake
  // credential included), with an inline PoolDatum.
  expect [continuing] = list.filter(
    tx.outputs,
    fn(output) { holds_pool_nft(output, share_policy) },
  )
  expect continuing.address == own.output.address
  expect InlineDatum(raw_out) = continuing.datum
  expect next: PoolDatum = raw_out

  // Rule 3: exactly lovelace plus the one pool NFT.
  expect assets.has_nft_strict(continuing.value, share_policy, pool_token_name)

  // Every input at the pool's payment credential, whatever its stake
  // credential. All but this one are payouts.
  let own_credential = own.output.address.payment_credential
  let pool_inputs = list.filter(
    tx.inputs,
    fn(input) { input.output.address.payment_credential == own_credential },
  )
  let payouts = list.filter(
    pool_inputs,
    fn(input) { input.output_reference != own.output_reference },
  )
  let no_payouts = payouts == []

  // Share math (spec/pool.md › Share math). Rule 4 runs in `cauce_fee_of`.
  let b_in = list.foldl(
    pool_inputs,
    0,
    fn(input, acc) { acc + assets.lovelace_of(input.output.value) },
  )
  let f = list.foldl(
    payouts,
    c,
    fn(input, acc) { acc + cauce_fee_of(input.output) },
  )
  let v = b_in + o - f
  let b_out = assets.lovelace_of(continuing.value)

  // Rule 5: Cauce's money and the UTxO's own minimum stay backed.
  expect next.cauce_owed >= 0
  expect b_out >= next.cauce_owed + pool_min_ada

  let minted = dict.to_pairs(assets.tokens(tx.mint, share_policy))

  when redeemer is {
    Deposit -> {
      expect no_payouts
      expect v > 0
      let d = b_out - b_in
      expect d > 0
      let m = share_math.deposit_shares(d, s, v)
      and {
        m > 0,
        minted == [Pair(share_token_name, m)],
        next == PoolDatum { shares: s + m, outside: o, cauce_owed: f },
      }
    }
    Redeem -> {
      expect no_payouts
      expect [Pair(name, burned)] = minted
      expect name == share_token_name
      let m = -burned
      expect m > 0
      expect s - m > 0
      let p = b_in - b_out
      and {
        p <= share_math.redeem_limit(m, s, v),
        next == PoolDatum { shares: s - m, outside: o, cauce_owed: f },
      }
    }
    Rebalance { outside } -> {
      let w = b_in - b_out
      and {
        list.has(tx.extra_signatories, relayer),
        minted == [],
        outside >= 0,
        // Settings only when the outside balance rises (INV-P14).
        if outside > o {
          outside <= settings.read(settings_policy, tx).outside_cap
        } else {
          True
        },
        // Outbound records all of `w` and collects nothing; inbound can't
        // raise `outside` (INV-P7).
        if w > 0 {
          outside == o + w && no_payouts
        } else {
          outside <= o
        },
        next == PoolDatum { shares: s, outside, cauce_owed: f },
      }
    }
    PayTreasury -> {
      let t = b_in - b_out
      // The treasury output names the pool UTxO it sweeps, so one output
      // can't pay two pools' sweeps at once (no double satisfaction).
      let own_tag: Data = own.output_reference
      and {
        no_payouts,
        minted == [],
        t == f,
        f >= min_treasury_payout,
        list.any(
          tx.outputs,
          fn(output) {
            and {
              output.address == treasury,
              assets.lovelace_of(output.value) >= t,
              output.datum == InlineDatum(own_tag),
            }
          },
        ),
        next == PoolDatum { shares: s, outside: o, cauce_owed: 0 },
      }
    }
  }
}
