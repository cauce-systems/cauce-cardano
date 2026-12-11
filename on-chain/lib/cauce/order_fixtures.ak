//// Order-mode test fixtures (A-01, #9): a realistic 10 ADA order and the
//// Release, Refund and Cancel transactions a builder would make for it.
//// Shared by cauce/order_test and the end-to-end tests in
//// validators/settlement.ak. Nothing here is used by a validator, so none of
//// it reaches the blueprint.

use aiken/builtin
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use cauce/fixtures
use cauce/settings.{fee}
use cauce/types.{Order, OrderDatum, Payout, SettlementDatum}

pub const settlement_hash: ScriptHash =
  #"5e771e00000000000000000000000000000000000000000000000000"

pub const relayer: VerificationKeyHash =
  #"7e1a7e00000000000000000000000000000000000000000000000000"

pub const someone: VerificationKeyHash =
  #"50e0e000000000000000000000000000000000000000000000000000"

pub const buyer_key: VerificationKeyHash =
  #"b0e70000000000000000000000000000000000000000000000000000"

pub const buyer_stake: VerificationKeyHash =
  #"b057a400000000000000000000000000000000000000000000000000"

pub const pool_hash: ScriptHash =
  #"90010000000000000000000000000000000000000000000000000000"

pub const own_ref: OutputReference =
  OutputReference {
    transaction_id: #"0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e",
    output_index: 0,
  }

pub const other_ref: OutputReference =
  OutputReference {
    transaction_id: #"0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e",
    output_index: 1,
  }

/// 2025-11-14T22:13:20Z, in POSIX ms.
pub const deadline: Int = 1_763_158_400_000

/// 10 ADA: the price the relayer pays on Base.
pub const price: Int = 10_000_000

pub const base_tx_hash: ByteArray =
  #"ba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5eba5e"

/// The buyer's base address: key payment credential and a stake key.
pub fn buyer() -> Address {
  Address {
    payment_credential: VerificationKey(buyer_key),
    stake_credential: Some(Inline(VerificationKey(buyer_stake))),
  }
}

pub fn pool_address() -> Address {
  address.from_script(pool_hash)
}

pub fn settlement_address() -> Address {
  address.from_script(settlement_hash)
}

pub fn datum_with(p: Int) -> OrderDatum {
  OrderDatum {
    buyer: buyer(),
    order_hash: #"0de70de70de70de70de70de70de70de70de70de70de70de70de70de70de70de7",
    price: p,
    deadline,
  }
}

pub fn datum() -> OrderDatum {
  datum_with(price)
}

/// What a lock must hold at launch fees: price + 1% + 1%.
pub fn locked(p: Int) -> Int {
  let s = fixtures.launch_settings()
  p + fee(p, s.pool_fee_bps) + fee(p, s.cauce_fee_bps)
}

/// The Order UTxO being spent, holding `value`.
pub fn own_with(value: Assets) -> Input {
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
pub fn own() -> Input {
  own_with(assets.from_lovelace(locked(price)))
}

/// The relayer's fee input.
pub fn relayer_input() -> Input {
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

pub fn tag(ref: OutputReference, cauce_fee: Int) -> transaction.Datum {
  let d: Data = Payout { ref, cauce_fee }
  InlineDatum(d)
}

pub fn out(to: Address, value: Assets, d: transaction.Datum) -> Output {
  Output { address: to, value, datum: d, reference_script: None }
}

/// The Release payout: the whole order to the pool, tagged with Cauce's fee.
pub fn pool_payout(value: Assets, cauce_fee: Int) -> Output {
  out(pool_address(), value, tag(own_ref, cauce_fee))
}

/// The Refund / Cancel payout: the whole order to the buyer, `tag(o, 0)`.
pub fn buyer_payout(value: Assets) -> Output {
  out(buyer(), value, tag(own_ref, 0))
}

/// The relayer's change.
pub fn change() -> Output {
  out(
    address.from_verification_key(relayer),
    assets.from_lovelace(19_800_000),
    NoDatum,
  )
}

pub fn range(lower: IntervalBound, upper: IntervalBound) -> Interval {
  Interval { lower_bound: lower, upper_bound: upper }
}

pub fn bound(t: Int, inclusive: Bool) -> IntervalBound {
  IntervalBound { bound_type: Finite(t), is_inclusive: inclusive }
}

/// What a MeshJS builder sets for a release: [slot start, deadline).
pub fn release_range() -> Interval {
  range(bound(deadline - 600_000, True), bound(deadline, False))
}

/// What a builder sets for a refund: (deadline, deadline + 10 min].
pub fn refund_range() -> Interval {
  range(bound(deadline + 1, True), bound(deadline + 600_000, False))
}

pub fn tx(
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
pub fn cauce_fee() -> Int {
  fee(price, fixtures.launch_settings().cauce_fee_bps)
}

pub fn release_tx() -> Transaction {
  tx(
    [pool_payout(own().output.value, cauce_fee()), change()],
    [relayer],
    release_range(),
  )
}

pub fn refund_tx() -> Transaction {
  tx([buyer_payout(own().output.value)], [], refund_range())
}

pub fn cancel_tx() -> Transaction {
  tx([buyer_payout(own().output.value), change()], [relayer], release_range())
}

pub fn with_outputs(t: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..t, outputs }
}

pub fn with_signers(
  t: Transaction,
  signers: List<VerificationKeyHash>,
) -> Transaction {
  Transaction { ..t, extra_signatories: signers }
}

pub fn with_range(t: Transaction, validity: Interval) -> Transaction {
  Transaction { ..t, validity_range: validity }
}

/// The fixture order as the on-chain datum the validator receives.
pub fn order_datum() -> SettlementDatum {
  let d = datum()
  Order {
    buyer: d.buyer,
    order_hash: d.order_hash,
    price: d.price,
    deadline: d.deadline,
  }
}

/// The fixture order without its `deadline`: `Constr 0 [buyer, order_hash,
/// price]`. Doesn't decode as `SettlementDatum`.
pub type OrderWithoutDeadline {
  buyer: Address,
  order_hash: ByteArray,
  price: Int,
}

pub fn order_without_deadline() -> Data {
  let d = datum()
  let raw: Data = OrderWithoutDeadline {
    buyer: d.buyer,
    order_hash: d.order_hash,
    price: d.price,
  }
  raw
}

/// `Constr 2 []`: neither `Order` (0) nor `Tab` (1).
pub fn unknown_constructor() -> Data {
  builtin.constr_data(2, [])
}
