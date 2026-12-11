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
// The order and tab rules are skeletons that reject every path until #9 and
// #10 implement them and add the INV-n tests named in spec/settlement.md.
// The dispatcher's own rules are tested here.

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

test inv_11_two_settlement_inputs_fail() fail {
  // A second settlement UTxO, under another stake credential, in the same tx.
  let other = OutputReference { transaction_id: #"0e", output_index: 1 }
  let tx = Transaction {
    ..with_settings(),
    inputs: [
      settlement_input(test_ref, None),
      settlement_input(other, Some(#"57a4e0")),
    ],
  }
  run_in(tx, order(), Refund)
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

// INV-12, dispatcher part: Release and Claim read Settings before their rules
// run, so without a Settings reference input they fail in `settings.read`
// ("expect [Input { .. }] = list.filter(..)" in the trace), never reaching the
// skeleton. The full test also covers a passing Release and Claim, and
// Refund, Cancel and Close working without Settings; #9 and #10 extend it.
test inv_12_settings_required_and_checked() fail {
  run_in(tx_with([]), order(), Release { base_tx_hash: #"00" })
}

test inv_12_claim_without_settings_fails() fail {
  // The Claim that passes in `tab_e2e_claim_passes`, without Settings.
  tab_e2e_claim(
    [],
    tab_fixtures.vector_script_hash,
    tab_fixtures.sig_provider_5,
  )
}

test inv_12_release_with_bad_settings_fails() fail {
  let too_high = CauceSettings {
    ..fixtures.launch_settings(),
    pool_fee_bps: 301,
  }
  run_in(
    tx_with([fixtures.settings_input(too_high)]),
    order(),
    Release { base_tx_hash: #"00" },
  )
}

// With Rule S0 met and a valid Settings input, each redeemer reaches its
// skeleton, which rejects.
test skeleton_rejects_release() fail {
  run(order(), Release { base_tx_hash: #"00" })
}

test skeleton_rejects_refund() fail {
  run(order(), Refund)
}

test skeleton_rejects_cancel() fail {
  run(order(), Cancel)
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
test skeleton_rejects_mismatched_mode() fail {
  run(order(), Close)
}

test rejects_claim_on_an_order() fail {
  run(order(), Claim { amount: 1, signature: #"00" })
}

test rejects_release_on_a_tab() fail {
  run(tab(), Release { base_tx_hash: #"00" })
}

test rejects_missing_datum() fail {
  settlement.spend(
    fixtures.settings_policy,
    #"01",
    address.from_script(#"02"),
    None,
    Refund,
    test_ref,
    with_settings(),
  )
}
