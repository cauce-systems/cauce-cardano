//// Settlement contract: conditional payments and prepaid tabs.
//// Spec: spec/settlement.md.
////
//// This validator only dispatches: it decodes the datum and redeemer, rejects
//// a redeemer of the other mode, enforces Rule S0 for every redeemer, reads
//// Settings for `Release` and `Claim` (cauce/settings), and hands each
//// redeemer to its rules in cauce/order (A-01 #9) or cauce/tab (A-02 #10).

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use cauce/fixtures
use cauce/order
use cauce/order_fixtures as order_fx
use cauce/points
use cauce/settings
use cauce/tab
use cauce/tab_fixtures
use cauce/types.{
  Cancel, CauceSettings, Claim, Close, Order, OrderDatum, Refund, Release,
  SettlementDatum, SettlementRedeemer, Tab, TabDatum,
}

validator settlement(
  settings_policy: PolicyId,
  relayer: VerificationKeyHash,
  pool_address: Address,
) {
  spend(
    datum: Option<SettlementDatum>,
    redeemer: SettlementRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum
    let (own, own_hash) = own_settlement_input(own_ref, tx)
    when datum is {
      Order { buyer, order_hash, price, deadline } -> {
        let order_datum = OrderDatum { buyer, order_hash, price, deadline }
        when redeemer is {
          Release { base_tx_hash } -> {
            // Settings first: without a valid one, Release fails here.
            let fees_and_caps = settings.read(settings_policy, tx)
            order.release(
              relayer,
              pool_address,
              fees_and_caps,
              order_datum,
              base_tx_hash,
              own,
              own_hash,
              tx,
            )
          }
          Refund -> order.refund(order_datum, own, own_hash, tx)
          Cancel -> order.cancel(relayer, order_datum, own, own_hash, tx)
          _ -> fail @"settlement: the redeemer doesn't match the datum's mode"
        }
      }
      Tab { owner, agent_vkey, payee, tab_id, claimed, fees, expiry } -> {
        let tab_datum = TabDatum {
          owner,
          agent_vkey,
          payee,
          tab_id,
          claimed,
          fees,
          expiry,
        }
        when redeemer is {
          Claim { amount, signature } -> {
            // Settings first: without a valid one, Claim fails here.
            let fees_and_caps = settings.read(settings_policy, tx)
            tab.claim(
              pool_address,
              fees_and_caps,
              tab_datum,
              amount,
              signature,
              own,
              own_hash,
              tx,
            )
          }
          Close -> tab.close(pool_address, tab_datum, own, own_hash, tx)
          _ -> fail @"settlement: the redeemer doesn't match the datum's mode"
        }
      }
    }
  }

  // Loyalty points (#30): the policy id is this script's hash. Spec:
  // spec/settlement.md › Validator rules › `mint`. Rules in cauce/points.
  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    points.mint(policy_id, tx)
  }

  else(_) {
    fail
  }
}

/// Rule S0: the input being validated, and the settlement script hash (its
/// payment credential). Fails unless it is the only input of the transaction
/// whose payment credential is that script, whatever its stake credential.
fn own_settlement_input(
  own_ref: OutputReference,
  tx: Transaction,
) -> (Input, ScriptHash) {
  expect Some(own) = transaction.find_input(tx.inputs, own_ref)
  expect Script(own_hash) = own.output.address.payment_credential
  expect
    list.count(
      tx.inputs,
      fn(input) { input.output.address.payment_credential == Script(own_hash) },
    ) == 1
  (own, own_hash)
}

// --------------------------------- TESTS --------------------------------------
// The dispatcher's own rules are tested here, and the Order mode end to end
// (block "Order end-to-end (#9)" below; its rules are tested in
// cauce/order_test), and the Tab mode end to end (block "Tab end-to-end
// (#10)" below; its rules are tested in cauce/tab_test).

const settlement_hash: ScriptHash =
  #"5e771e00000000000000000000000000000000000000000000000000"

const test_ref: OutputReference =
  OutputReference { transaction_id: #"0e", output_index: 0 }

fn order() -> SettlementDatum {
  Order {
    buyer: address.from_verification_key(#"00"),
    order_hash: #"00",
    price: 1,
    deadline: 0,
  }
}

fn tab() -> SettlementDatum {
  Tab {
    owner: address.from_verification_key(#"00"),
    agent_vkey: #"00",
    payee: address.from_verification_key(#"01"),
    tab_id: OutputReference { transaction_id: #"00", output_index: 0 },
    claimed: 0,
    fees: 0,
    expiry: 0,
  }
}

/// An input at the settlement script, with this stake credential.
fn settlement_input(ref: OutputReference, stake: Option<ScriptHash>) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: Address {
        payment_credential: Script(settlement_hash),
        stake_credential: when stake is {
          None -> None
          Some(hash) -> Some(Inline(VerificationKey(hash)))
        },
      },
      value: assets.from_lovelace(10_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// A fee input from someone's key address.
fn wallet_input() -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"fe", output_index: 0 },
    output: Output {
      address: address.from_verification_key(#"0f"),
      value: assets.from_lovelace(5_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// Spends our settlement input and a wallet input. `refs` are the reference
/// inputs.
fn tx_with(refs: List<Input>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(), settlement_input(test_ref, None)],
    reference_inputs: refs,
  }
}

/// Spends our settlement input with a valid Settings reference input.
fn with_settings() -> Transaction {
  tx_with([fixtures.settings_input(fixtures.launch_settings())])
}

fn run_in(
  tx: Transaction,
  datum: SettlementDatum,
  redeemer: SettlementRedeemer,
) -> Bool {
  settlement.spend(
    fixtures.settings_policy,
    #"01",
    address.from_script(#"02"),
    Some(datum),
    redeemer,
    test_ref,
    tx,
  )
}

fn run(datum: SettlementDatum, redeemer: SettlementRedeemer) -> Bool {
  run_in(with_settings(), datum, redeemer)
}

// Rule S0, the half of INV-11 the dispatcher enforces. The other half (every
// payout carries the `own_ref` tag) is #9's and #10's.
test inv_11_no_double_satisfaction() {
  // One settlement input among other inputs: found, with the script hash.
  let (own, own_hash) = own_settlement_input(test_ref, with_settings())
  own.output_reference == test_ref && own_hash == settlement_hash
}

test inv_11_two_settlement_inputs_fail_in_s0() fail {
  let other = OutputReference { transaction_id: #"0e", output_index: 1 }
  let tx = Transaction {
    ..with_settings(),
    inputs: [
      settlement_input(test_ref, None),
      settlement_input(other, Some(#"57a4e0")),
    ],
  }
  let (own, _) = own_settlement_input(test_ref, tx)
  own.output_reference == test_ref
}

test s0_fails_when_own_input_is_missing() fail {
  let (own, _) = own_settlement_input(test_ref, placeholder)
  own.output_reference == test_ref
}

test s0_fails_when_own_input_is_not_a_script() fail {
  let tx = Transaction { ..placeholder, inputs: [wallet_input()] }
  let (own, _) = own_settlement_input(wallet_input().output_reference, tx)
  own.output_reference == test_ref
}

// ---- Tab end-to-end (#10) ----
// Claim and Close through `settlement.spend`, so the dispatcher's wiring
// (Settings read for Claim only, own_hash in the voucher) is tested with the
// rules in cauce/tab. Values: the shared voucher vector (cauce/tab_fixtures).

/// A provider tab of 20 ADA at `script_hash` claims the 5 ADA voucher: 4.95
/// ADA to the provider, the tab keeps 15.05 ADA with fees 0.05 ADA.
fn tab_e2e_claim(
  refs: List<Input>,
  script_hash: ScriptHash,
  signature: ByteArray,
) -> Bool {
  let own = tab_fixtures.tab_input(
    test_ref,
    script_hash,
    tab_fixtures.provider_tab(0, 0),
    20_000_000,
  )
  let tx = Transaction {
    ..placeholder,
    inputs: [wallet_input(), own],
    reference_inputs: refs,
    outputs: [
      tab_fixtures.payout(test_ref, tab_fixtures.provider(), 0, 4_950_000),
      tab_fixtures.continuing(
        script_hash,
        tab_fixtures.provider_tab(5_000_000, 50_000),
        15_050_000,
      ),
    ],
    validity_range: tab_fixtures.before_expiry(),
  }
  settlement.spend(
    fixtures.settings_policy,
    #"01",
    tab_fixtures.pool(),
    Some(tab_fixtures.provider_tab(0, 0)),
    Claim { amount: 5_000_000, signature },
    test_ref,
    tx,
  )
}

fn launch() -> List<Input> {
  [fixtures.settings_input(fixtures.launch_settings())]
}

test tab_e2e_claim_passes() {
  tab_e2e_claim(
    launch(),
    tab_fixtures.vector_script_hash,
    tab_fixtures.sig_provider_5,
  )
}

// The voucher names the script it was signed for, and the dispatcher hands
// the tab's own script hash to the check: a voucher signed for one
// deployment pays on that one only.
test tab_e2e_claim_on_another_deployment_passes() {
  tab_e2e_claim(
    launch(),
    tab_fixtures.other_script_hash,
    tab_fixtures.sig_provider_5_other_script,
  )
}

test tab_e2e_claim_signed_for_another_script_fails() fail {
  tab_e2e_claim(
    launch(),
    tab_fixtures.other_script_hash,
    tab_fixtures.sig_provider_5,
  )
}

test inv_12_claim_without_settings_fails() fail {
  // The Claim that passes in `tab_e2e_claim_passes`, without Settings.
  tab_e2e_claim(
    [],
    tab_fixtures.vector_script_hash,
    tab_fixtures.sig_provider_5,
  )
}

// INV-12, Close half: Close reads no Settings. The tab after claims of 8
// ADA (12.08 ADA, fees 0.08 ADA): a 1.5 ADA envelope to the pool tagged 0.08
// ADA, 10.58 ADA to the owner. No reference inputs, no signer.
test inv_12_close_works_without_settings() {
  let datum = tab_fixtures.provider_tab(8_000_000, 80_000)
  let tx = Transaction {
    ..placeholder,
    inputs: [
      wallet_input(),
      tab_fixtures.tab_input(
        test_ref,
        tab_fixtures.vector_script_hash,
        datum,
        12_080_000,
      ),
    ],
    reference_inputs: [],
    outputs: [
      tab_fixtures.payout(test_ref, tab_fixtures.pool(), 80_000, 1_500_000),
      tab_fixtures.payout(test_ref, tab_fixtures.owner(), 0, 10_580_000),
    ],
    validity_range: tab_fixtures.after_expiry(),
  }
  settlement.spend(
    fixtures.settings_policy,
    #"01",
    tab_fixtures.pool(),
    Some(datum),
    Close,
    test_ref,
    tx,
  )
}

// ---- end Tab end-to-end (#10) ----

// INV-15, dispatcher part.
test rejects_close_on_an_order() fail {
  run(order(), Close)
}

test rejects_claim_on_an_order() fail {
  run(order(), Claim { amount: 1, signature: #"00" })
}

test rejects_release_on_a_tab() fail {
  run(tab(), Release { base_tx_hash: #"00" })
}

// ---- Order end-to-end (#9) ----
// Through `settlement.spend` with realistic parameters (a 28-byte relayer
// key, the pool script address) and the fixture order of
// cauce/order_fixtures: a 10 ADA order locking 10.2 ADA, with the Release,
// Refund and Cancel transactions a builder makes for it. Each failing test
// below starts from one of the passing transactions and changes one thing.

fn run_order(
  tx: Transaction,
  datum: Option<SettlementDatum>,
  redeemer: SettlementRedeemer,
) -> Bool {
  settlement.spend(
    fixtures.settings_policy,
    order_fx.relayer,
    order_fx.pool_address(),
    datum,
    redeemer,
    order_fx.own_ref,
    tx,
  )
}

fn release_redeemer() -> SettlementRedeemer {
  Release { base_tx_hash: order_fx.base_tx_hash }
}

fn with_refs(tx: Transaction, refs: List<Input>) -> Transaction {
  Transaction { ..tx, reference_inputs: refs }
}

/// A Settings input whose `cauce_fee_bps` (9 999) is far above the 3% ceiling.
fn bad_settings() -> Input {
  fixtures.settings_input(
    CauceSettings { ..fixtures.launch_settings(), cauce_fee_bps: 9_999 },
  )
}

test e2e_release_passes() {
  run_order(
    order_fx.release_tx(),
    Some(order_fx.order_datum()),
    release_redeemer(),
  )
}

test e2e_refund_passes() {
  run_order(order_fx.refund_tx(), Some(order_fx.order_datum()), Refund)
}

test e2e_cancel_passes() {
  run_order(order_fx.cancel_tx(), Some(order_fx.order_datum()), Cancel)
}

// Rule S0 (INV-11): the refund of `e2e_refund_passes`, valid in every other
// way, plus a second settlement UTxO under another stake credential. Its
// payout is tagged for our input, so without S0 the refund would pass.
test inv_11_two_settlement_inputs_fail() fail {
  let refund_tx = order_fx.refund_tx()
  let second = Input {
    output_reference: order_fx.other_ref,
    output: Output {
      ..order_fx.own().output,
      address: Address {
        payment_credential: Script(order_fx.settlement_hash),
        stake_credential: Some(
          Inline(
            VerificationKey(
              #"57a4e000000000000000000000000000000000000000000000000000",
            ),
          ),
        ),
      },
    },
  }
  let tx = Transaction {
    ..refund_tx,
    inputs: list.concat(refund_tx.inputs, [second]),
  }
  run_order(tx, Some(order_fx.order_datum()), Refund)
}

// INV-12: the Release of `e2e_release_passes`, valid in every other way,
// without its Settings reference input. The companion tests below cover two
// Settings inputs, one at another address and one with a fee above 3%.
test inv_12_settings_required_and_checked() fail {
  run_order(
    with_refs(order_fx.release_tx(), []),
    Some(order_fx.order_datum()),
    release_redeemer(),
  )
}

test inv_12_release_with_two_settings_fails() fail {
  let second = fixtures.settings_input_with(
    1,
    fixtures.settings_address(),
    1,
    fixtures.settings_input(fixtures.launch_settings()).output.datum,
  )
  run_order(
    with_refs(
      order_fx.release_tx(),
      [fixtures.settings_input(fixtures.launch_settings()), second],
    ),
    Some(order_fx.order_datum()),
    release_redeemer(),
  )
}

test inv_12_release_with_settings_elsewhere_fails() fail {
  // The Settings NFT and datum, but at a key address.
  let elsewhere = fixtures.settings_input_with(
    0,
    address.from_verification_key(order_fx.someone),
    1,
    fixtures.settings_input(fixtures.launch_settings()).output.datum,
  )
  run_order(
    with_refs(order_fx.release_tx(), [elsewhere]),
    Some(order_fx.order_datum()),
    release_redeemer(),
  )
}

test inv_12_release_with_bad_settings_fails() fail {
  run_order(
    with_refs(order_fx.release_tx(), [bad_settings()]),
    Some(order_fx.order_datum()),
    release_redeemer(),
  )
}

// INV-12, Order part: Refund and Cancel never read Settings, so a missing,
// duplicated or out-of-range Settings UTxO can't trap the buyer's money.
test inv_12_refund_and_cancel_work_without_settings() {
  let datum = Some(order_fx.order_datum())
  let refund_tx = order_fx.refund_tx()
  let cancel_tx = order_fx.cancel_tx()
  let two = [bad_settings(), bad_settings()]
  and {
    run_order(with_refs(refund_tx, []), datum, Refund),
    run_order(with_refs(cancel_tx, []), datum, Cancel),
    run_order(with_refs(refund_tx, [bad_settings()]), datum, Refund),
    run_order(with_refs(cancel_tx, [bad_settings()]), datum, Cancel),
    run_order(with_refs(refund_tx, two), datum, Refund),
    run_order(with_refs(cancel_tx, two), datum, Cancel),
  }
}

// INV-15, Order cases: each starts from a passing Order transaction.
test inv_15_refund_on_a_tab_fails() fail {
  run_order(order_fx.refund_tx(), Some(tab()), Refund)
}

test inv_15_cancel_on_a_tab_fails() fail {
  run_order(order_fx.cancel_tx(), Some(tab()), Cancel)
}

test inv_15_release_on_a_tab_fails() fail {
  run_order(order_fx.release_tx(), Some(tab()), release_redeemer())
}

test inv_15_missing_datum_fails() fail {
  run_order(order_fx.refund_tx(), None, Refund)
}

// A non-decoding datum never reaches `spend`: the compiled validator decodes
// the datum as `SettlementDatum` with this same `expect` before calling it,
// and Aiken tests can only pass `spend` a typed datum. An Order missing its
// deadline, and an unknown constructor, both fail to decode.
test inv_15_non_decoding_datum_fails() fail {
  expect decoded: SettlementDatum = order_fx.order_without_deadline()
  run_order(order_fx.refund_tx(), Some(decoded), Refund)
}

test inv_15_unknown_constructor_fails() fail {
  expect decoded: SettlementDatum = order_fx.unknown_constructor()
  run_order(order_fx.refund_tx(), Some(decoded), Refund)
}

// ------------------------------ Points (#30) ----------------------------------
// The rules are tested in cauce/points_test. These check the wiring: the
// `mint` handler is this script, and burns need nothing else.

test points_mint_handler_allows_a_burn() {
  let unit: Data = Void
  settlement.mint(
    fixtures.settings_policy,
    #"01",
    address.from_script(#"02"),
    unit,
    settlement_hash,
    Transaction {
      ..placeholder,
      mint: assets.from_asset(settlement_hash, "points", -3),
    },
  )
}

test points_mint_handler_refuses_a_free_mint() fail {
  let unit: Data = Void
  settlement.mint(
    fixtures.settings_policy,
    #"01",
    address.from_script(#"02"),
    unit,
    settlement_hash,
    Transaction {
      ..placeholder,
      mint: assets.from_asset(settlement_hash, "points", 3),
    },
  )
}
