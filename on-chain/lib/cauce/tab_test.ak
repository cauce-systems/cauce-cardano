//// Tests of cauce/tab (spec/settlement.md › `Claim`, `Close`): one test per
//// invariant this mode owns (INV-6, 7, 8, 9, 10, 13, 16, 17, and the `Close`
//// half of INV-12), named as in the spec, then one test per rule and failure
//// mode. The INV-n tests check a passing transaction and the cases that must
//// be refused side by side; each refused case changes one thing from a
//// passing one, so it fails for that reason.
////
//// Every voucher signature here was made off-chain with Node's ed25519 over
//// `voucherMessage` (off-chain/src/voucher.ts), and off-chain/src/
//// voucher.test.ts pins the same bytes. Change both sides together.

use aiken/cbor
use aiken/crypto
use aiken/interval
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, OutputReference, Transaction,
  placeholder,
}
use cauce/fixtures
use cauce/settings
use cauce/tab.{claim, close, voucher_message}
use cauce/types.{CauceSettings, Payout, Tab, TabDatum, Voucher, voucher_prefix}

// ------------------------------- Test vector ----------------------------------

/// Settlement script hash the vector was signed for.
const settlement_hash: ByteArray =
  #"5e771e00000000000000000000000000000000000000000000000000"

/// agent_vkey of the seed 00 01 … 1f.
const agent_vkey: ByteArray =
  #"03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8"

/// The vector's message: provider payee, 5 ADA cumulative.
const vector_message: ByteArray =
  #"63617563652f766f75636865722f7631d8799f581c5e771e00000000000000000000000000000000000000000000000000d8799fd8799f581caaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaffd8799fd8799fd8799f581cbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbffffffffd8799f58207a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a01ff1a004c4b40ff"

/// Agent's signature over `vector_message`.
const sig_provider_5: ByteArray =
  #"d5d722a226ccf2e1532b53dfab52d269b2d2239660640fa01955f6a145bc0c6d7e41ebafab7ad5c6f7f089102399120ea9235fcf5e1bb0e9f4e33cad86ca7506"

const sig_provider_8: ByteArray =
  #"124eb2b79a2b30ae3cb643b7af851bc69a704753cc19e7e6f475a81a3b5bc8e2121758c85364810e4b44efef757da9ae8cefe46ff2f8961fddb46475b0eda509"

const sig_pool_5: ByteArray =
  #"0c9e54f258f306c85638386e1008e98ee892fc90b9e024973f5e1b63aa092e8aab99a9778b1779521545c364f4c31fd13d081057fb59038fc672e1e30e74250d"

/// The provider 5 ADA voucher, signed by another key (seed 1f 1e … 00).
const sig_other_key_5: ByteArray =
  #"ddc82d5909301dfc3f483f52dc25866514fe339660cf7de7210915c9578bfc1de2f384fa1ee4684f916aafe4fe07179b1d8d629f14dc37647a4dc325fb2f1506"

const sig_script_payee_5: ByteArray =
  #"5d40297343ffb79abbbc60ec3c785f6d76f32e1c809ade383a5897f1e9bcfef4c462d831bc6076f7f9ef1c25b7c9d3e2b21c77e4aecf70ed3152ad9036dbcc0b"

const sig_provider_17: ByteArray =
  #"5441fa26a39d003a67d256b15c28f2dd32fe52f2e266cc5fee749c9ee0ef11d6b1c53f37303beaf9b3f142e116f9bf157810a23ecde843a9ea7b73490ff32303"

const sig_provider_18: ByteArray =
  #"f0e025cbdb578319a6cbdd5554817ea93bca76f25f360922acf4caf5cfcfe1df95bee2bc7136fb06ba4160e585614b28ab922a6391b0d034ebf0f98d1123c400"

const sig_provider_1: ByteArray =
  #"fa621e5ced6425a9e7d6c2389570254b9182054036dc2532d65b3c36298b3b9d604da61ed3b79705170ad280efe5a6f39a9f47e376b44f0e665e5d65a460dd0f"

// -------------------------------- Fixtures ------------------------------------

const expiry: Int = 1_000_000

const own_ref: OutputReference =
  OutputReference {
    transaction_id: #"0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e",
    output_index: 0,
  }

fn tab_id() -> OutputReference {
  OutputReference {
    transaction_id: #"7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a",
    output_index: 1,
  }
}

/// A provider: key aa…aa, staked with key bb…bb.
fn provider() -> Address {
  Address {
    payment_credential: VerificationKey(
      #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ),
    stake_credential: Some(
      Inline(
        VerificationKey(
          #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        ),
      ),
    ),
  }
}

fn pool() -> Address {
  address.from_script(
    #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  )
}

/// A script payee that isn't the pool.
fn script_payee() -> Address {
  address.from_script(
    #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  )
}

fn owner() -> Address {
  address.from_verification_key(
    #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a",
  )
}

fn tab_address() -> Address {
  address.from_script(settlement_hash)
}

/// A fresh tab to `payee`: nothing claimed, no fees.
fn fresh(payee: Address) -> TabDatum {
  TabDatum {
    owner: owner(),
    agent_vkey,
    payee,
    tab_id: tab_id(),
    claimed: 0,
    fees: 0,
    expiry,
  }
}

fn with(d: TabDatum, claimed: Int, fees: Int) -> TabDatum {
  TabDatum { ..d, claimed, fees }
}

/// The on-chain datum: `TabDatum`'s fields as a `SettlementDatum.Tab`.
fn tab_data(d: TabDatum) -> Data {
  let data: Data = Tab {
    owner: d.owner,
    agent_vkey: d.agent_vkey,
    payee: d.payee,
    tab_id: d.tab_id,
    claimed: d.claimed,
    fees: d.fees,
    expiry: d.expiry,
  }
  data
}

fn ada(lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace)
}

fn own_input(d: TabDatum, value: Assets) -> Input {
  Input {
    output_reference: own_ref,
    output: Output {
      address: tab_address(),
      value,
      datum: InlineDatum(tab_data(d)),
      reference_script: None,
    },
  }
}

fn tag(ref: OutputReference, cauce_fee: Int) -> Data {
  let data: Data = Payout { ref, cauce_fee }
  data
}

/// An output to `to` with `tag(o, cauce_fee)`.
fn payout(to: Address, cauce_fee: Int, value: Assets) -> Output {
  Output {
    address: to,
    value,
    datum: InlineDatum(tag(own_ref, cauce_fee)),
    reference_script: None,
  }
}

fn continuing(d: TabDatum, value: Assets) -> Output {
  Output {
    address: tab_address(),
    value,
    datum: InlineDatum(tab_data(d)),
    reference_script: None,
  }
}

fn before_expiry() -> interval.Interval {
  interval.between(expiry - 600_000, expiry)
}

fn after_expiry() -> interval.Interval {
  interval.after(expiry + 1)
}

/// A claim transaction with the launch Settings (1% to Cauce).
fn claim_tx(outputs: List<Output>) -> Transaction {
  claim_tx_with(fixtures.launch_settings(), before_expiry(), outputs)
}

fn claim_tx_with(
  s: CauceSettings,
  range: interval.Interval,
  outputs: List<Output>,
) -> Transaction {
  Transaction {
    ..placeholder,
    reference_inputs: [fixtures.settings_input(s)],
    outputs,
    validity_range: range,
  }
}

/// What the dispatcher does for `Claim`: read Settings, then `tab.claim`.
fn run_claim(
  tx: Transaction,
  d: TabDatum,
  value: Assets,
  amount: Int,
  signature: ByteArray,
) -> Bool {
  let own = own_input(d, value)
  let tx = Transaction { ..tx, inputs: [own] }
  claim(
    pool(),
    settings.read(fixtures.settings_policy, tx),
    d,
    amount,
    signature,
    own,
    settlement_hash,
    tx,
  )
}

/// A close transaction: no Settings, no signatories (a third party submits).
fn close_tx(range: interval.Interval, outputs: List<Output>) -> Transaction {
  Transaction { ..placeholder, outputs, validity_range: range }
}

fn run_close(tx: Transaction, d: TabDatum, value: Assets) -> Bool {
  let own = own_input(d, value)
  close(pool(), d, own, settlement_hash, Transaction { ..tx, inputs: [own] })
}

// A provider tab with 20 ADA. A 5 ADA voucher: delta 5 ADA, fee 0.05 ADA,
// the provider gets 4.95 ADA and the tab keeps 15.05 ADA with fees 0.05 ADA.
fn provider_claim_5(outputs: List<Output>) -> Bool {
  run_claim(
    claim_tx(outputs),
    fresh(provider()),
    ada(20_000_000),
    5_000_000,
    sig_provider_5,
  )
}

fn provider_claim_5_outputs() -> List<Output> {
  [
    payout(provider(), 0, ada(4_950_000)),
    continuing(with(fresh(provider()), 5_000_000, 50_000), ada(15_050_000)),
  ]
}

// A pool tab with 20 ADA. A 5 ADA voucher: the pool gets 5 ADA tagged with
// the 0.05 ADA fee, the tab keeps 15 ADA and its fees stay 0.
fn pool_claim_5(outputs: List<Output>) -> Bool {
  run_claim(
    claim_tx(outputs),
    fresh(pool()),
    ada(20_000_000),
    5_000_000,
    sig_pool_5,
  )
}

fn pool_claim_5_outputs() -> List<Output> {
  [
    payout(pool(), 50_000, ada(5_000_000)),
    continuing(with(fresh(pool()), 5_000_000, 0), ada(15_000_000)),
  ]
}

// The provider tab after the 5 ADA claim, claiming an 8 ADA voucher: only
// the 3 ADA difference, 2.97 ADA to the provider, fees 0.08 ADA.
fn after_first() -> TabDatum {
  with(fresh(provider()), 5_000_000, 50_000)
}

fn second_claim(amount: Int, signature: ByteArray) -> Bool {
  run_claim(
    claim_tx(
      [
        payout(provider(), 0, ada(2_970_000)),
        continuing(with(fresh(provider()), 8_000_000, 80_000), ada(12_080_000)),
      ],
    ),
    after_first(),
    ada(15_050_000),
    amount,
    signature,
  )
}

// ------------------------------- Invariants -----------------------------------

// INV-6: only a voucher signed by agent_vkey, for more than `claimed`, pays.
test inv_6_claim_requires_newer_voucher() {
  and {
    // The first voucher pays, then the newer one pays only the difference.
    provider_claim_5(provider_claim_5_outputs()),
    second_claim(8_000_000, sig_provider_8),
    // Replaying the old voucher on the continued tab.
    !run_claim(
      claim_tx(
        [
          payout(provider(), 0, ada(0)),
          continuing(after_first(), ada(15_050_000)),
        ],
      ),
      after_first(),
      ada(15_050_000),
      5_000_000,
      sig_provider_5,
    ),
    // The same voucher signed by another key.
    !run_claim(
      claim_tx(provider_claim_5_outputs()),
      fresh(provider()),
      ada(20_000_000),
      5_000_000,
      sig_other_key_5,
    ),
    // A valid signature reused for a larger amount.
    !second_claim(8_000_000, sig_provider_5),
  }
}

// INV-7: the tab keeps tab_reserve + fees; a voucher above that fails.
test inv_7_claim_never_exceeds_balance() {
  // 20 ADA tab: 17 ADA is the most a voucher can claim. The provider gets
  // 16.83 ADA and the tab keeps 3.17 ADA = reserve + 0.17 ADA fees.
  let at_limit = run_claim(
    claim_tx(
      [
        payout(provider(), 0, ada(16_830_000)),
        continuing(with(fresh(provider()), 17_000_000, 170_000), ada(3_170_000)),
      ],
    ),
    fresh(provider()),
    ada(20_000_000),
    17_000_000,
    sig_provider_17,
  )
  // 18 ADA: the tab would keep 2.18 ADA < 3.18 ADA.
  let above = run_claim(
    claim_tx(
      [
        payout(provider(), 0, ada(17_820_000)),
        continuing(with(fresh(provider()), 18_000_000, 180_000), ada(2_180_000)),
      ],
    ),
    fresh(provider()),
    ada(20_000_000),
    18_000_000,
    sig_provider_18,
  )
  at_limit && !above
}

// INV-8: the provider gets at least delta - fee and `fees` grows by exactly
// the fee; the pool gets at least delta tagged with exactly the fee.
test inv_8_claim_splits_exactly() {
  let fees_to = fn(f) {
    [
      payout(provider(), 0, ada(4_950_000)),
      continuing(with(fresh(provider()), 5_000_000, f), ada(15_050_000)),
    ]
  }
  let pool_tagged = fn(f) {
    [
      payout(pool(), f, ada(5_000_000)),
      continuing(with(fresh(pool()), 5_000_000, 0), ada(15_000_000)),
    ]
  }
  and {
    provider_claim_5(provider_claim_5_outputs()),
    // The provider is short one lovelace.
    !provider_claim_5(
      [
        payout(provider(), 0, ada(4_949_999)),
        continuing(with(fresh(provider()), 5_000_000, 50_000), ada(15_050_000)),
      ],
    ),
    // `fees` grows by one lovelace less, or more, than the fee.
    !provider_claim_5(fees_to(49_999)),
    !provider_claim_5(fees_to(50_001)),
    pool_claim_5(pool_claim_5_outputs()),
    // The pool's tag says a lower or higher fee.
    !pool_claim_5(pool_tagged(0)),
    !pool_claim_5(pool_tagged(49_999)),
    !pool_claim_5(pool_tagged(50_001)),
    // The pool is short one lovelace.
    !pool_claim_5(
      [
        payout(pool(), 50_000, ada(4_999_999)),
        continuing(with(fresh(pool()), 5_000_000, 0), ada(15_000_000)),
      ],
    ),
    // A pool claim that accrues the fee in the tab instead.
    !pool_claim_5(
      [
        payout(pool(), 50_000, ada(5_000_000)),
        continuing(with(fresh(pool()), 5_000_000, 50_000), ada(15_000_000)),
      ],
    ),
  }
}

// INV-9: the continuing tab keeps its address and every field but `claimed`
// and `fees`, and loses exactly the payout in lovelace and nothing else.
test inv_9_tab_continues_unchanged_but_claimed() {
  let next = with(fresh(provider()), 5_000_000, 50_000)
  let paid = payout(provider(), 0, ada(4_950_000))
  let at = fn(o: Output) { provider_claim_5([paid, o]) }
  let token = fn(v: Assets) { assets.add(v, #"7070", "t", 1) }
  and {
    at(continuing(next, ada(15_050_000))),
    // Another stake credential on the continuing tab.
    !at(
      Output {
        ..continuing(next, ada(15_050_000)),
        address: Address {
          ..tab_address(),
          stake_credential: Some(Inline(VerificationKey(#"5a5a"))),
        },
      },
    ),
    // Another owner, agent key, payee, tab id or expiry.
    !at(continuing(TabDatum { ..next, owner: provider() }, ada(15_050_000))),
    !at(continuing(TabDatum { ..next, agent_vkey: #"00" }, ada(15_050_000))),
    !at(continuing(TabDatum { ..next, payee: owner() }, ada(15_050_000))),
    !at(
      continuing(
        TabDatum {
          ..next,
          tab_id: OutputReference { ..tab_id(), output_index: 2 },
        },
        ada(15_050_000),
      ),
    ),
    !at(continuing(TabDatum { ..next, expiry: expiry + 1 }, ada(15_050_000))),
    // One lovelace more leaves.
    !at(continuing(next, ada(15_049_999))),
    // A token leaves with the payout.
    !run_claim(
      claim_tx([paid, continuing(next, ada(15_050_000))]),
      fresh(provider()),
      token(ada(20_000_000)),
      5_000_000,
      sig_provider_5,
    ),
    // ...and stays: passes.
    run_claim(
      claim_tx([paid, continuing(next, token(ada(15_050_000)))]),
      fresh(provider()),
      token(ada(20_000_000)),
      5_000_000,
      sig_provider_5,
    ),
    // The datum by hash instead of inline.
    !at(Output { ..continuing(next, ada(15_050_000)), datum: DatumHash(#"00") }),
  }
}

// INV-10: Claim only before expiry, Close only after; Close pays the owner
// all but max(fees, fee_envelope) and the pool at least that, tagged `fees`.
test inv_10_claim_before_close_after_expiry() {
  let claim_in = fn(range) {
    run_claim(
      claim_tx_with(
        fixtures.launch_settings(),
        range,
        provider_claim_5_outputs(),
      ),
      fresh(provider()),
      ada(20_000_000),
      5_000_000,
      sig_provider_5,
    )
  }
  // The provider tab after claims of 8 ADA: 12.08 ADA, fees 0.08 ADA. Close:
  // 1.5 ADA envelope to the pool tagged 0.08 ADA, 10.58 ADA to the owner.
  let closed = with(fresh(provider()), 8_000_000, 80_000)
  let close_outputs = [
    payout(pool(), 80_000, ada(1_500_000)),
    payout(owner(), 0, ada(10_580_000)),
  ]
  let close_in = fn(range) {
    run_close(close_tx(range, close_outputs), closed, ada(12_080_000))
  }
  and {
    // Claim: upper bound at expiry passes; after expiry or unbounded fails.
    claim_in(before_expiry()),
    claim_in(interval.before(expiry)),
    !claim_in(interval.before(expiry + 1)),
    !claim_in(after_expiry()),
    !claim_in(interval.after(0)),
    !claim_in(interval.everything),
    // Close: lower bound past expiry passes; at it, before it or unbounded fails.
    close_in(after_expiry()),
    !close_in(interval.after(expiry)),
    !close_in(interval.entirely_after(expiry)),
    !close_in(before_expiry()),
    !close_in(interval.everything),
    // Close: the pool short of the envelope, the tag not exactly `fees`, or
    // the owner one lovelace short.
    !run_close(
      close_tx(
        after_expiry(),
        [
          payout(pool(), 80_000, ada(1_499_999)),
          payout(owner(), 0, ada(10_580_000)),
        ],
      ),
      closed,
      ada(12_080_000),
    ),
    !run_close(
      close_tx(
        after_expiry(),
        [payout(pool(), 0, ada(1_500_000)), payout(owner(), 0, ada(10_580_000))],
      ),
      closed,
      ada(12_080_000),
    ),
    !run_close(
      close_tx(
        after_expiry(),
        [
          payout(pool(), 80_000, ada(1_500_000)),
          payout(owner(), 0, ada(10_579_999)),
        ],
      ),
      closed,
      ada(12_080_000),
    ),
  }
}

// INV-12, the Close half: Close reads no Settings and works without it.
test inv_12_close_works_without_settings() {
  let tx = close_tx(
    after_expiry(),
    [
      payout(pool(), 80_000, ada(1_500_000)),
      payout(owner(), 0, ada(10_580_000)),
    ],
  )
  tx.reference_inputs == [] && run_close(
    tx,
    with(fresh(provider()), 8_000_000, 80_000),
    ada(12_080_000),
  )
}

// INV-13: the voucher binds the script hash, tab_id, payee and prefix. The
// signature is the shared off-chain test vector.
test inv_13_voucher_bound_to_tab_and_validator() {
  let message = voucher_message(
    settlement_hash,
    provider(),
    tab_id(),
    5_000_000,
  )
  let verifies = fn(m) {
    crypto.verify_ed25519_signature(agent_vkey, m, sig_provider_5)
  }
  let other_tab = OutputReference { ..tab_id(), output_index: 0 }
  let other_payee = Address { ..provider(), stake_credential: None }
  let voucher: Data = Voucher {
    script: settlement_hash,
    payee: provider(),
    tab_id: tab_id(),
    amount: 5_000_000,
  }
  and {
    // Aiken produces the off-chain bytes, and the off-chain signature verifies.
    message == vector_message,
    verifies(message),
    // And the validator accepts it.
    provider_claim_5(provider_claim_5_outputs()),
    // Another tab_id, payee or script hash, or no prefix: the signature fails.
    !verifies(
      voucher_message(settlement_hash, provider(), other_tab, 5_000_000),
    ),
    !verifies(
      voucher_message(settlement_hash, other_payee, tab_id(), 5_000_000),
    ),
    !verifies(voucher_message(#"5e771e01", provider(), tab_id(), 5_000_000)),
    !verifies(cbor.serialise(voucher)),
    bytearray.concat(voucher_prefix, cbor.serialise(voucher)) == vector_message,
    // The validator refuses it on another tab, for the same reason.
    !run_claim(
      claim_tx(
        [
          payout(provider(), 0, ada(4_950_000)),
          continuing(
            TabDatum {
              ..with(fresh(provider()), 5_000_000, 50_000),
              tab_id: other_tab,
            },
            ada(15_050_000),
          ),
        ],
      ),
      TabDatum { ..fresh(provider()), tab_id: other_tab },
      ada(20_000_000),
      5_000_000,
      sig_provider_5,
    ),
  }
}

// INV-16: a payee that is neither a key address nor the pool can't be paid.
test inv_16_claim_payee_must_be_key_or_pool() {
  and {
    provider_claim_5(provider_claim_5_outputs()),
    pool_claim_5(pool_claim_5_outputs()),
    // A validly signed voucher to another script.
    !run_claim(
      claim_tx(
        [
          payout(script_payee(), 0, ada(4_950_000)),
          continuing(
            with(fresh(script_payee()), 5_000_000, 50_000),
            ada(15_050_000),
          ),
        ],
      ),
      fresh(script_payee()),
      ada(20_000_000),
      5_000_000,
      sig_script_payee_5,
    ),
  }
}

// INV-17: a tab with negative `claimed` or `fees`, or `fees` above what it
// holds beyond tab_reserve, can't be claimed; Close returns all of it.
test inv_17_negative_tab_fields_go_to_owner() {
  // A claim that would pass on a fresh tab, from a malformed one.
  let claim_from = fn(d: TabDatum) {
    run_claim(
      claim_tx(
        [
          payout(provider(), 0, ada(4_950_000)),
          continuing(with(d, 5_000_000, d.fees + 50_000), ada(15_050_000)),
        ],
      ),
      d,
      ada(20_000_000),
      5_000_000,
      sig_provider_5,
    )
  }
  let all_to_owner = fn(d: TabDatum) {
    run_close(
      close_tx(after_expiry(), [payout(owner(), 0, ada(20_000_000))]),
      d,
      ada(20_000_000),
    )
  }
  // The well-formed split instead: 1.5 ADA envelope to the pool.
  let split = fn(d: TabDatum) {
    run_close(
      close_tx(
        after_expiry(),
        [
          payout(pool(), d.fees, ada(1_500_000)),
          payout(owner(), 0, ada(18_500_000)),
        ],
      ),
      d,
      ada(20_000_000),
    )
  }
  let negative_claimed = with(fresh(provider()), -1, 0)
  let negative_fees = with(fresh(provider()), 0, -1)
  let fees_too_high = with(fresh(provider()), 0, 17_000_001)
  and {
    claim_from(fresh(provider())),
    !claim_from(negative_claimed),
    !claim_from(negative_fees),
    !claim_from(fees_too_high),
    all_to_owner(negative_claimed),
    all_to_owner(negative_fees),
    all_to_owner(fees_too_high),
    !split(with(fresh(provider()), -1, 80_000)),
    !split(fees_too_high),
    // At the edge, fees = v_in - tab_reserve, the tab is well-formed: split.
    split(with(fresh(provider()), 0, 1_000)),
    !all_to_owner(with(fresh(provider()), 0, 17_000_000)),
  }
}

// ------------------------------ Claim: rules ----------------------------------

test claim_pays_only_the_difference_on_a_newer_voucher() {
  second_claim(8_000_000, sig_provider_8)
}

test claim_replay_of_the_old_voucher_fails() {
  !run_claim(
    claim_tx([continuing(after_first(), ada(15_050_000))]),
    after_first(),
    ada(15_050_000),
    5_000_000,
    sig_provider_5,
  )
}

test claim_lower_voucher_fails() {
  // claimed is 8 ADA; a 5 ADA voucher is older.
  !run_claim(
    claim_tx(
      [continuing(with(fresh(provider()), 5_000_000, 80_000), ada(12_080_000))],
    ),
    with(fresh(provider()), 8_000_000, 80_000),
    ada(12_080_000),
    5_000_000,
    sig_provider_5,
  )
}

test claim_signed_by_another_key_fails() {
  !run_claim(
    claim_tx(provider_claim_5_outputs()),
    fresh(provider()),
    ada(20_000_000),
    5_000_000,
    sig_other_key_5,
  )
}

test claim_signature_reused_for_larger_amount_fails() {
  !second_claim(8_000_000, sig_provider_5)
}

test claim_with_a_malformed_signature_fails() fail {
  // ed25519 needs 64 bytes; the builtin errors on anything else.
  run_claim(
    claim_tx(provider_claim_5_outputs()),
    fresh(provider()),
    ada(20_000_000),
    5_000_000,
    #"00",
  )
}

test claim_after_expiry_fails() {
  !run_claim(
    claim_tx_with(
      fixtures.launch_settings(),
      after_expiry(),
      provider_claim_5_outputs(),
    ),
    fresh(provider()),
    ada(20_000_000),
    5_000_000,
    sig_provider_5,
  )
}

test claim_with_unbounded_range_fails() {
  !run_claim(
    claim_tx_with(
      fixtures.launch_settings(),
      interval.everything,
      provider_claim_5_outputs(),
    ),
    fresh(provider()),
    ada(20_000_000),
    5_000_000,
    sig_provider_5,
  )
}

test claim_above_balance_fails() {
  !run_claim(
    claim_tx(
      [
        payout(provider(), 0, ada(17_820_000)),
        continuing(with(fresh(provider()), 18_000_000, 180_000), ada(2_180_000)),
      ],
    ),
    fresh(provider()),
    ada(20_000_000),
    18_000_000,
    sig_provider_18,
  )
}

// A 1 ADA claim: the validator accepts 0.99 ADA to the provider and 0.01 ADA
// accrued. Whether a 0.99 ADA tagged output clears the ledger's minimum UTxO
// is the ledger's call, not the validator's (#10 evidence): the gateway
// batches claims (spec › Claim batching).
test claim_micro_amount_is_the_ledgers_concern() {
  run_claim(
    claim_tx(
      [
        payout(provider(), 0, ada(990_000)),
        continuing(with(fresh(provider()), 1_000_000, 10_000), ada(19_010_000)),
      ],
    ),
    fresh(provider()),
    ada(20_000_000),
    1_000_000,
    sig_provider_1,
  )
}

test claim_fee_follows_settings() {
  // 3% to Cauce: fee 0.15 ADA on 5 ADA, 4.85 ADA to the provider.
  let three_percent = CauceSettings {
    ..fixtures.launch_settings(),
    cauce_fee_bps: 300,
  }
  run_claim(
    claim_tx_with(
      three_percent,
      before_expiry(),
      [
        payout(provider(), 0, ada(4_850_000)),
        continuing(with(fresh(provider()), 5_000_000, 150_000), ada(15_150_000)),
      ],
    ),
    fresh(provider()),
    ada(20_000_000),
    5_000_000,
    sig_provider_5,
  )
}

test claim_payout_tagged_with_another_ref_fails() {
  let other = OutputReference { ..own_ref, output_index: 1 }
  !provider_claim_5(
    [
      Output {
        ..payout(provider(), 0, ada(4_950_000)),
        datum: InlineDatum(tag(other, 0)),
      },
      continuing(with(fresh(provider()), 5_000_000, 50_000), ada(15_050_000)),
    ],
  )
}

test claim_provider_payout_with_a_nonzero_tag_fails() {
  !provider_claim_5(
    [
      payout(provider(), 50_000, ada(4_950_000)),
      continuing(with(fresh(provider()), 5_000_000, 50_000), ada(15_050_000)),
    ],
  )
}

test claim_payout_to_another_stake_credential_fails() {
  !provider_claim_5(
    [
      payout(
        Address { ..provider(), stake_credential: None },
        0,
        ada(4_950_000),
      ),
      continuing(with(fresh(provider()), 5_000_000, 50_000), ada(15_050_000)),
    ],
  )
}

test claim_without_continuing_tab_fails() fail {
  provider_claim_5([payout(provider(), 0, ada(4_950_000))])
}

test claim_with_two_continuing_tabs_fails() fail {
  let next = with(fresh(provider()), 5_000_000, 50_000)
  provider_claim_5(
    [
      payout(provider(), 0, ada(4_950_000)),
      continuing(next, ada(15_050_000)),
      continuing(next, ada(1_000_000)),
    ],
  )
}

test claim_without_settings_fails() fail {
  let own = own_input(fresh(provider()), ada(20_000_000))
  let tx = Transaction {
    ..placeholder,
    inputs: [own],
    outputs: provider_claim_5_outputs(),
    validity_range: before_expiry(),
  }
  claim(
    pool(),
    settings.read(fixtures.settings_policy, tx),
    fresh(provider()),
    5_000_000,
    sig_provider_5,
    own,
    settlement_hash,
    tx,
  )
}

// ------------------------------ Close: rules ----------------------------------

test close_by_a_third_party_returns_the_remainder() {
  // A pool tab after a 5 ADA claim: no fees, so all 15 ADA to the owner.
  // Nobody signs the transaction.
  let tx = close_tx(after_expiry(), [payout(owner(), 0, ada(15_000_000))])
  tx.extra_signatories == [] && run_close(
    tx,
    with(fresh(pool()), 5_000_000, 0),
    ada(15_000_000),
  )
}

test close_with_fees_above_the_envelope_pays_exactly_fees() {
  // fees 3 ADA > 1.5 ADA: the pool gets 3 ADA tagged 3 ADA, the owner 7 ADA.
  let d = with(fresh(provider()), 300_000_000, 3_000_000)
  and {
    run_close(
      close_tx(
        after_expiry(),
        [
          payout(pool(), 3_000_000, ada(3_000_000)),
          payout(owner(), 0, ada(7_000_000)),
        ],
      ),
      d,
      ada(10_000_000),
    ),
    !run_close(
      close_tx(
        after_expiry(),
        [
          payout(pool(), 3_000_000, ada(2_999_999)),
          payout(owner(), 0, ada(7_000_001)),
        ],
      ),
      d,
      ada(10_000_000),
    ),
  }
}

test close_without_fees_needs_no_pool_output() {
  run_close(
    close_tx(after_expiry(), [payout(owner(), 0, ada(20_000_000))]),
    fresh(provider()),
    ada(20_000_000),
  )
}

test close_owner_output_short_fails() {
  !run_close(
    close_tx(after_expiry(), [payout(owner(), 0, ada(19_999_999))]),
    fresh(provider()),
    ada(20_000_000),
  )
}

test close_owner_output_untagged_fails() {
  !run_close(
    close_tx(
      after_expiry(),
      [
        Output {
          ..payout(owner(), 0, ada(20_000_000)),
          datum: transaction.NoDatum,
        },
      ],
    ),
    fresh(provider()),
    ada(20_000_000),
  )
}

test close_before_expiry_fails() {
  !run_close(
    close_tx(before_expiry(), [payout(owner(), 0, ada(20_000_000))]),
    fresh(provider()),
    ada(20_000_000),
  )
}

test close_returns_other_assets_to_the_owner() {
  let with_token = assets.add(ada(20_000_000), #"7070", "t", 1)
  and {
    run_close(
      close_tx(after_expiry(), [payout(owner(), 0, with_token)]),
      fresh(provider()),
      with_token,
    ),
    !run_close(
      close_tx(after_expiry(), [payout(owner(), 0, ada(20_000_000))]),
      fresh(provider()),
      with_token,
    ),
  }
}

test close_pays_the_owner_not_the_submitter() {
  !run_close(
    close_tx(after_expiry(), [payout(provider(), 0, ada(20_000_000))]),
    fresh(provider()),
    ada(20_000_000),
  )
}
