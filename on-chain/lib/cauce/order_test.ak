//// Tests of cauce/order: the Order mode of the settlement contract (A-01,
//// #9). Spec: spec/settlement.md › Validator rules (`Release`, `Refund`,
//// `Cancel`) and › Invariants. One test per owned invariant, named as the
//// spec's Test column, then focused tests per rule and failure mode.
////
//// The mode functions return False (never an error) when a rule fails, so
//// each invariant test checks the passing case and every failing case in
//// one boolean.
////
//// Covered elsewhere: Rule S0 (two settlement inputs sharing one output,
//// the dispatcher half of INV-11), the Settings read for `Release`
//// (INV-12) and the datum/redeemer mode match (INV-15) are tested in
//// validators/settlement.ak and cauce/settings_test.

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use cauce/fixtures
use cauce/order
use cauce/settings.{fee}
use cauce/types.{CauceSettings, OrderDatum, Payout}

// ------------------------------- Fixtures -------------------------------------

const settlement_hash: ScriptHash =
  #"5e771e00000000000000000000000000000000000000000000000000"

const relayer: VerificationKeyHash =
  #"7e1a7e00000000000000000000000000000000000000000000000000"

const someone: VerificationKeyHash =
  #"50e0e000000000000000000000000000000000000000000000000000"

const buyer_key: VerificationKeyHash =
  #"b0e70000000000000000000000000000000000000000000000000000"

const buyer_stake: VerificationKeyHash =
  #"b057a400000000000000000000000000000000000000000000000000"

const pool_hash: ScriptHash =
  #"90010000000000000000000000000000000000000000000000000000"

const own_ref: OutputReference =
  OutputReference {
    transaction_id: #"0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e",
    output_index: 0,
  }

const other_ref: OutputReference =
  OutputReference {
    transaction_id: #"0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e",
    output_index: 1,
  }

/// 2025-11-14T22:13:20Z, in POSIX ms.
const deadline: Int = 1_763_158_400_000

/// 10 ADA: the price the relayer pays on Base.
const price: Int = 10_000_000

const base_tx_hash: ByteArray =
  #"ba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5e"

/// The buyer's base address: key payment credential and a stake key.
fn buyer() -> Address {
  Address {
    payment_credential: VerificationKey(buyer_key),
    stake_credential: Some(Inline(VerificationKey(buyer_stake))),
  }
}

fn pool_address() -> Address {
  address.from_script(pool_hash)
}

fn settlement_address() -> Address {
  address.from_script(settlement_hash)
}

fn datum_with(p: Int) -> OrderDatum {
  OrderDatum {
    buyer: buyer(),
    order_hash: #"0de70de70de70de70de70de70de70de70de70de70de70de70de70de70de70de7",
    price: p,
    deadline,
  }
}

fn datum() -> OrderDatum {
  datum_with(price)
}

/// What a lock must hold at launch fees: price + 1% + 1%.
fn locked(p: Int) -> Int {
  let s = fixtures.launch_settings()
  p + fee(p, s.pool_fee_bps) + fee(p, s.cauce_fee_bps)
}

/// The Order UTxO being spent, holding `value`.
fn own_with(value: Assets) -> Input {
  Input {
    output_reference: own_ref,
    output: Output {
      address: settlement_address(),
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// The Order UTxO holding exactly what a 10 ADA order needs (10.2 ADA).
fn own() -> Input {
  own_with(assets.from_lovelace(locked(price)))
}

/// The relayer's fee input.
fn relayer_input() -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"fefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefe",
      output_index: 3,
    },
    output: Output {
      address: address.from_verification_key(relayer),
      value: assets.from_lovelace(20_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn tag(ref: OutputReference, cauce_fee: Int) -> transaction.Datum {
  let d: Data = Payout { ref, cauce_fee }
  InlineDatum(d)
}

fn out(to: Address, value: Assets, d: transaction.Datum) -> Output {
  Output { address: to, value, datum: d, reference_script: None }
}

/// The Release payout: the whole order to the pool, tagged with Cauce's fee.
fn pool_payout(value: Assets, cauce_fee: Int) -> Output {
  out(pool_address(), value, tag(own_ref, cauce_fee))
}

/// The Refund / Cancel payout: the whole order to the buyer, `tag(o, 0)`.
fn buyer_payout(value: Assets) -> Output {
  out(buyer(), value, tag(own_ref, 0))
}

/// The relayer's change.
fn change() -> Output {
  out(
    address.from_verification_key(relayer),
    assets.from_lovelace(19_800_000),
    NoDatum,
  )
}

fn range(lower: IntervalBound, upper: IntervalBound) -> Interval {
  Interval { lower_bound: lower, upper_bound: upper }
}

fn bound(t: Int, inclusive: Bool) -> IntervalBound {
  IntervalBound { bound_type: Finite(t), is_inclusive: inclusive }
}

/// What a MeshJS builder sets for a release: [slot start, deadline).
fn release_range() -> Interval {
  range(bound(deadline - 600_000, True), bound(deadline, False))
}

/// What a builder sets for a refund: (deadline, deadline + 10 min].
fn refund_range() -> Interval {
  range(bound(deadline + 1, True), bound(deadline + 600_000, False))
}

fn tx(
  outputs: List<Output>,
  signers: List<VerificationKeyHash>,
  validity: Interval,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [relayer_input(), own()],
    reference_inputs: [fixtures.settings_input(fixtures.launch_settings())],
    outputs,
    extra_signatories: signers,
    validity_range: validity,
  }
}

/// Cauce's fee on the 10 ADA order at launch fees: 0.1 ADA.
fn cauce_fee() -> Int {
  fee(price, fixtures.launch_settings().cauce_fee_bps)
}

fn release_tx() -> Transaction {
  tx(
    [pool_payout(own().output.value, cauce_fee()), change()],
    [relayer],
    release_range(),
  )
}

fn refund_tx() -> Transaction {
  tx([buyer_payout(own().output.value)], [], refund_range())
}

fn cancel_tx() -> Transaction {
  tx([buyer_payout(own().output.value), change()], [relayer], release_range())
}

fn release_full(
  s: CauceSettings,
  d: OrderDatum,
  hash: ByteArray,
  input: Input,
  t: Transaction,
) -> Bool {
  order.release(relayer, pool_address(), s, d, hash, input, settlement_hash, t)
}

fn release(t: Transaction) -> Bool {
  release_full(fixtures.launch_settings(), datum(), base_tx_hash, own(), t)
}

fn refund(t: Transaction) -> Bool {
  order.refund(datum(), own(), settlement_hash, t)
}

fn cancel(t: Transaction) -> Bool {
  order.cancel(relayer, datum(), own(), settlement_hash, t)
}

fn with_outputs(t: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..t, outputs }
}

fn with_signers(
  t: Transaction,
  signers: List<VerificationKeyHash>,
) -> Transaction {
  Transaction { ..t, extra_signatories: signers }
}

fn with_range(t: Transaction, validity: Interval) -> Transaction {
  Transaction { ..t, validity_range: validity }
}

// ------------------------------ Invariants ------------------------------------

// INV-1: an order's value leaves only to `pool_address` on a release, or to
// `buyer` on a refund or a cancel.
test inv_1_order_funds_only_to_pool_or_buyer() {
  let whole = own().output.value
  let to_relayer = address.from_verification_key(relayer)
  // The buyer's payment key with another stake credential (or none).
  let buyer_other_stake = Address {
    ..buyer(),
    stake_credential: Some(Inline(VerificationKey(someone))),
  }
  let buyer_no_stake = Address { ..buyer(), stake_credential: None }
  let pool_with_stake = Address {
    ..pool_address(),
    stake_credential: Some(Inline(Script(pool_hash))),
  }
  and {
    release(release_tx()),
    refund(refund_tx()),
    cancel(cancel_tx()),
    // Release redirected to the relayer, the buyer, or a staked pool address.
    !release(
      with_outputs(
        release_tx(),
        [out(to_relayer, whole, tag(own_ref, cauce_fee()))],
      ),
    ),
    !release(
      with_outputs(
        release_tx(),
        [out(buyer(), whole, tag(own_ref, cauce_fee()))],
      ),
    ),
    !release(
      with_outputs(
        release_tx(),
        [out(pool_with_stake, whole, tag(own_ref, cauce_fee()))],
      ),
    ),
    // Refund and Cancel redirected to the relayer or to another stake key.
    !refund(
      with_outputs(refund_tx(), [out(to_relayer, whole, tag(own_ref, 0))]),
    ),
    !refund(
      with_outputs(
        refund_tx(),
        [out(buyer_other_stake, whole, tag(own_ref, 0))],
      ),
    ),
    !refund(
      with_outputs(refund_tx(), [out(buyer_no_stake, whole, tag(own_ref, 0))]),
    ),
    !cancel(
      with_outputs(cancel_tx(), [out(to_relayer, whole, tag(own_ref, 0))]),
    ),
    !cancel(
      with_outputs(
        cancel_tx(),
        [out(buyer_other_stake, whole, tag(own_ref, 0))],
      ),
    ),
    // Back to the settlement script itself is not a payout either.
    !refund(
      with_outputs(
        refund_tx(),
        [out(settlement_address(), whole, tag(own_ref, 0))],
      ),
    ),
  }
}

// INV-2: Release needs the relayer's signature and a 32-byte Base tx hash.
test inv_2_release_requires_relayer() {
  let s = fixtures.launch_settings()
  let hash_of = fn(h) { release_full(s, datum(), h, own(), release_tx()) }
  and {
    release(release_tx()),
    // Signed by the relayer among others.
    release(with_signers(release_tx(), [someone, relayer])),
    !release(with_signers(release_tx(), [])),
    !release(with_signers(release_tx(), [someone])),
    !release(with_signers(release_tx(), [buyer_key])),
    !hash_of(#""),
    // 31 and 33 bytes.
    !hash_of(#"ba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba"),
    !hash_of(
      #"ba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba",
    ),
  }
}

// INV-3: Release only before the deadline, Refund only after it. An
// unbounded range fails both.
test inv_3_release_before_refund_after_deadline() {
  let everything = interval.everything
  and {
    // Upper bound exactly at the deadline, inclusive or not: before.
    release(with_range(release_tx(), release_range())),
    release(
      with_range(
        release_tx(),
        range(bound(deadline - 1, True), bound(deadline, True)),
      ),
    ),
    // One ms past the deadline: not before.
    !release(
      with_range(
        release_tx(),
        range(bound(deadline - 1, True), bound(deadline + 1, False)),
      ),
    ),
    // No upper bound (`interval.after`), or no bounds at all.
    !release(with_range(release_tx(), interval.after(deadline - 600_000))),
    !release(with_range(release_tx(), everything)),
    // Lower bound one ms past the deadline: after.
    refund(with_range(refund_tx(), refund_range())),
    refund(with_range(refund_tx(), interval.after(deadline + 1))),
    // Lower bound at the deadline, inclusive or not: not after.
    !refund(with_range(refund_tx(), interval.after(deadline))),
    !refund(with_range(refund_tx(), interval.entirely_after(deadline))),
    !refund(with_range(refund_tx(), release_range())),
    // No lower bound (`interval.before`), or no bounds at all.
    !refund(with_range(refund_tx(), interval.before(deadline + 600_000))),
    !refund(with_range(refund_tx(), everything)),
    // At no instant do both succeed.
    !(release(with_range(release_tx(), refund_range())) || refund(
      with_range(refund_tx(), release_range()),
    )),
  }
}

// INV-4: on release the pool gets the whole order value, tagged with exactly
// `cauce_fee = fee(price, cauce_fee_bps)`.
test inv_4_release_pays_pool_and_tags_cauce_fee() {
  let whole = own().output.value
  let short = assets.from_lovelace(locked(price) - 1)
  and {
    release(release_tx()),
    // Overpaying the pool is fine.
    release(
      with_outputs(
        release_tx(),
        [pool_payout(assets.from_lovelace(locked(price) + 5), cauce_fee())],
      ),
    ),
    // The tag's fee one lovelace lower or higher, zero, or the pool's fee.
    !release(with_outputs(release_tx(), [pool_payout(whole, cauce_fee() - 1)])),
    !release(with_outputs(release_tx(), [pool_payout(whole, cauce_fee() + 1)])),
    !release(with_outputs(release_tx(), [pool_payout(whole, 0)])),
    // Less than the whole value, even by one lovelace.
    !release(with_outputs(release_tx(), [pool_payout(short, cauce_fee())])),
    // The whole value split over two tagged pool outputs.
    !release(
      with_outputs(
        release_tx(),
        [
          pool_payout(assets.from_lovelace(price), cauce_fee()),
          pool_payout(assets.from_lovelace(locked(price) - price), cauce_fee()),
        ],
      ),
    ),
    // No datum, a datum hash, or a datum that isn't a Payout.
    !release(with_outputs(release_tx(), [out(pool_address(), whole, NoDatum)])),
    !release(
      with_outputs(release_tx(), [out(pool_address(), whole, DatumHash(#"00"))]),
    ),
    !release(
      with_outputs(
        release_tx(),
        [out(pool_address(), whole, InlineDatum(cauce_fee()))],
      ),
    ),
  }
}

// INV-5: an order above `max_order_price`, or locking less than price plus
// both fees, can't be released.
test inv_5_release_respects_cap_and_fees() {
  let s = fixtures.launch_settings()
  let cap = s.max_order_price
  // A release of an order with price `p` locking `v` lovelace.
  let release_order = fn(p: Int, v: Int) {
    let input = own_with(assets.from_lovelace(v))
    let t = Transaction {
      ..release_tx(),
      inputs: [relayer_input(), input],
      outputs: [pool_payout(input.output.value, fee(p, s.cauce_fee_bps))],
    }
    release_full(s, datum_with(p), base_tx_hash, input, t)
  }
  and {
    // Exactly price + both fees, at and below the cap.
    release_order(price, locked(price)),
    release_order(cap, locked(cap)),
    // Fees round up: 10.000001 ADA pays 100_001 lovelace each.
    locked(10_000_001) == 10_200_003,
    release_order(10_000_001, 10_200_003),
    !release_order(10_000_001, 10_200_002),
    // One lovelace short of price + both fees.
    !release_order(price, locked(price) - 1),
    // Above the cap, even when fully funded.
    !release_order(cap + 1, locked(cap + 1)),
    // A zero or negative price.
    !release_order(0, 2_000_000),
    !release_order(-1, 2_000_000),
    // A lower cap in Settings applies to an order already locked.
    !release_full(
      CauceSettings { ..s, max_order_price: price - 1 },
      datum(),
      base_tx_hash,
      own(),
      release_tx(),
    ),
  }
}

// INV-11, payout-tag half: every payout carries the `own_ref` tag, so an
// output tagged for another settlement input can't satisfy this one. The
// other half (Rule S0: at most one settlement input per transaction, so two
// order inputs can't share one output) is `inv_11_no_double_satisfaction`
// and `inv_11_two_settlement_inputs_fail` in validators/settlement.ak.
test inv_11_payout_tag_binds_own_ref() {
  let whole = own().output.value
  and {
    !release(
      with_outputs(
        release_tx(),
        [out(pool_address(), whole, tag(other_ref, cauce_fee()))],
      ),
    ),
    !refund(with_outputs(refund_tx(), [out(buyer(), whole, tag(other_ref, 0))])),
    !cancel(with_outputs(cancel_tx(), [out(buyer(), whole, tag(other_ref, 0))])),
    // With both tags present, only the one naming `own_ref` counts.
    refund(
      with_outputs(
        refund_tx(),
        [out(buyer(), whole, tag(other_ref, 0)), buyer_payout(whole)],
      ),
    ),
  }
}

// INV-14: Cancel needs the relayer's signature and pays the whole order to
// the buyer. Without the signature it fails, at any time.
test inv_14_cancel_requires_relayer_and_pays_buyer() {
  let whole = own().output.value
  let short = assets.from_lovelace(locked(price) - 1)
  and {
    // Before the deadline, after it, and with no range at all.
    cancel(cancel_tx()),
    cancel(with_range(cancel_tx(), refund_range())),
    cancel(with_range(cancel_tx(), interval.everything)),
    // Without the relayer's signature, at any of those times.
    !cancel(with_signers(cancel_tx(), [])),
    !cancel(with_signers(with_range(cancel_tx(), refund_range()), [buyer_key])),
    !cancel(
      with_signers(with_range(cancel_tx(), interval.everything), [someone]),
    ),
    // Less than the whole value, or a non-zero fee in the tag.
    !cancel(with_outputs(cancel_tx(), [buyer_payout(short)])),
    !cancel(with_outputs(cancel_tx(), [out(buyer(), whole, tag(own_ref, 1))])),
  }
}

// INV-12, Order part: Refund and Cancel don't read Settings, so a missing,
// duplicated or malformed Settings UTxO can't trap the buyer's money. (The
// dispatcher only calls `settings.read` for Release and Claim; the Release
// half of INV-12 is `inv_12_settings_required_and_checked` in
// validators/settlement.ak.)
test inv_12_refund_and_cancel_work_without_settings() {
  let no_settings = fn(t: Transaction) {
    Transaction { ..t, reference_inputs: [] }
  }
  let bad = CauceSettings { ..fixtures.launch_settings(), cauce_fee_bps: 9_999 }
  let bad_settings = fn(t: Transaction) {
    Transaction { ..t, reference_inputs: [fixtures.settings_input(bad)] }
  }
  and {
    refund(no_settings(refund_tx())),
    cancel(no_settings(cancel_tx())),
    refund(bad_settings(refund_tx())),
    cancel(bad_settings(cancel_tx())),
  }
}

// ---------------------------- Focused tests -----------------------------------

test release_happy_path() {
  release(release_tx())
}

test refund_happy_path() {
  refund(refund_tx())
}

test cancel_happy_path() {
  cancel(cancel_tx())
}

// #9 evidence: a release built after the deadline with an already-expired
// range. The range lies entirely before the deadline, so the script accepts
// it: the script can't see the clock. The ledger rejects it at submit
// (OutsideValidityIntervalUTxO), which is why builders must check the clock.
test release_with_expired_range_passes_script_only() {
  let expired = range(
    bound(deadline - 3_600_000, True),
    bound(deadline - 1_800_000, False),
  )
  release(with_range(release_tx(), expired))
}

test release_with_unbounded_range_fails() {
  !release(with_range(release_tx(), interval.everything))
}

test release_after_deadline_fails() {
  !release(with_range(release_tx(), refund_range()))
}

test release_underpaying_pool_fails() {
  !release(
    with_outputs(
      release_tx(),
      [pool_payout(assets.from_lovelace(price + cauce_fee()), cauce_fee())],
    ),
  )
}

test release_tag_fee_lower_fails() {
  !release(
    with_outputs(
      release_tx(),
      [pool_payout(own().output.value, cauce_fee() - 1)],
    ),
  )
}

test release_tag_fee_higher_fails() {
  !release(
    with_outputs(
      release_tx(),
      [pool_payout(own().output.value, cauce_fee() + 1)],
    ),
  )
}

test release_redirected_to_relayer_fails() {
  !release(
    with_outputs(
      release_tx(),
      [
        out(
          address.from_verification_key(relayer),
          own().output.value,
          tag(own_ref, cauce_fee()),
        ),
      ],
    ),
  )
}

test release_without_relayer_signature_fails() {
  !release(with_signers(release_tx(), [someone]))
}

test release_with_short_base_hash_fails() {
  !release_full(
    fixtures.launch_settings(),
    datum(),
    #"ba5e",
    own(),
    release_tx(),
  )
}

// Fees are lovelace only: tokens in the order don't count toward
// price + fees, but they must still go to the pool with the rest.
test release_counts_lovelace_only() {
  let token = fn(v) { assets.add(v, #"70", "coin", 5_000_000) }
  let rich = own_with(token(assets.from_lovelace(locked(price) - 1)))
  let funded = own_with(token(assets.from_lovelace(locked(price))))
  let s = fixtures.launch_settings()
  let run = fn(input: Input, paid: Assets) {
    let t = Transaction {
      ..release_tx(),
      inputs: [relayer_input(), input],
      outputs: [pool_payout(paid, cauce_fee())],
    }
    release_full(s, datum(), base_tx_hash, input, t)
  }
  and {
    !run(rich, rich.output.value),
    run(funded, funded.output.value),
    // The token left behind (sent elsewhere) fails.
    !run(funded, assets.from_lovelace(locked(price) + 10_000_000)),
  }
}

// Fees follow Settings at release time (spec › Out of scope: no pinning).
test release_uses_settings_in_force() {
  let s = CauceSettings {
    ..fixtures.launch_settings(),
    pool_fee_bps: 300,
    cauce_fee_bps: 250,
  }
  let needed = price + fee(price, 300) + fee(price, 250)
  let input = own_with(assets.from_lovelace(needed))
  let t = Transaction {
    ..release_tx(),
    inputs: [relayer_input(), input],
    outputs: [pool_payout(input.output.value, fee(price, 250))],
  }
  and {
    release_full(s, datum(), base_tx_hash, input, t),
    // The launch fee in the tag is no longer right.
    !release_full(
      s,
      datum(),
      base_tx_hash,
      input,
      with_outputs(t, [pool_payout(input.output.value, cauce_fee())]),
    ),
    // The order locked for launch fees can't pay the raised ones.
    !release_full(s, datum(), base_tx_hash, own(), release_tx()),
  }
}

test refund_before_deadline_fails() {
  !refund(with_range(refund_tx(), release_range()))
}

test refund_at_deadline_fails() {
  !refund(with_range(refund_tx(), interval.after(deadline)))
}

test refund_with_unbounded_range_fails() {
  !refund(with_range(refund_tx(), interval.everything))
}

// Nobody needs to sign: any submitter, including a stranger, gets the same
// result, because the money can only go to the buyer.
test refund_by_anyone_after_deadline() {
  and {
    refund(with_signers(refund_tx(), [])),
    refund(with_signers(refund_tx(), [someone])),
    refund(with_signers(refund_tx(), [relayer])),
  }
}

test refund_with_fee_in_tag_fails() {
  !refund(
    with_outputs(
      refund_tx(),
      [out(buyer(), own().output.value, tag(own_ref, 1))],
    ),
  )
}

test refund_underpaying_buyer_fails() {
  !refund(
    with_outputs(
      refund_tx(),
      [buyer_payout(assets.from_lovelace(locked(price) - 1))],
    ),
  )
}

test cancel_without_relayer_signature_fails() {
  !cancel(with_signers(cancel_tx(), [someone]))
}

test cancel_redirected_to_relayer_fails() {
  !cancel(
    with_outputs(
      cancel_tx(),
      [
        out(
          address.from_verification_key(relayer),
          own().output.value,
          tag(own_ref, 0),
        ),
      ],
    ),
  )
}

test cancel_without_payout_fails() {
  !cancel(with_outputs(cancel_tx(), [change()]))
}

// The fixtures are what they claim: realistic sizes for keys and hashes.
test fixtures_are_realistic() {
  let lengths = [
    (relayer, 28),
    (buyer_key, 28),
    (settlement_hash, 28),
    (pool_hash, 28),
    (base_tx_hash, 32),
    (own_ref.transaction_id, 32),
    (datum().order_hash, 32),
  ]
  list.all(lengths, fn((b, n)) { bytearray.length(b) == n })
}
