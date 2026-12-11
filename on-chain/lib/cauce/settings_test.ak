//// Tests of cauce/settings: one success test, then one failing test per rule
//// of the Settings read (INV-12), and the `fee` rounding. Kept apart so the
//// production module never imports the test fixtures.

use aiken/cbor
use cardano/address.{Address, VerificationKey}
use cardano/assets
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use cauce/fixtures
use cauce/settings.{fee, read}
use cauce/types.{CauceSettings, max_fee_bps, settings_token_name}

fn with_refs(inputs: List<Input>) -> Transaction {
  Transaction { ..placeholder, reference_inputs: inputs }
}

fn read_refs(inputs: List<Input>) -> CauceSettings {
  read(fixtures.settings_policy, with_refs(inputs))
}

fn read_with(current: CauceSettings) -> CauceSettings {
  read_refs([fixtures.settings_input(current)])
}

/// A Settings input whose inline datum's `current` is any `Data`.
fn input_with_current(current: Data) -> Input {
  fixtures.settings_input_with(
    0,
    fixtures.settings_address(),
    1,
    InlineDatum(fixtures.settings_datum(current)),
  )
}

/// Someone else's UTxO: no Settings token, but a token of the same name under
/// another policy.
fn unrelated_input() -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"aa", output_index: 9 },
    output: Output {
      address: address.from_verification_key(#"01"),
      value: assets.from_lovelace(5_000_000)
        |> assets.add(#"0123", settings_token_name, 1),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

test read_returns_current() {
  read_with(fixtures.launch_settings()) == fixtures.launch_settings()
}

test read_ignores_unrelated_reference_inputs() {
  read_refs(
    [unrelated_input(), fixtures.settings_input(fixtures.launch_settings())],
  ) == fixtures.launch_settings()
}

test read_accepts_bounds() {
  let edge = CauceSettings {
    pool_fee_bps: 0,
    cauce_fee_bps: max_fee_bps,
    max_order_price: 0,
    outside_cap: 0,
  }
  let edge2 = CauceSettings {
    ..edge,
    pool_fee_bps: max_fee_bps,
    cauce_fee_bps: 0,
  }
  read_with(edge) == edge && read_with(edge2) == edge2
}

test read_fails_without_settings() fail {
  read_refs([unrelated_input()]) == fixtures.launch_settings()
}

test read_fails_with_no_reference_inputs() fail {
  read_refs([]) == fixtures.launch_settings()
}

test read_fails_with_two_settings_inputs() fail {
  let c: Data = fixtures.launch_settings()
  let second = fixtures.settings_input_with(
    1,
    fixtures.settings_address(),
    1,
    InlineDatum(fixtures.settings_datum(c)),
  )
  read_refs([fixtures.settings_input(fixtures.launch_settings()), second]) == fixtures.launch_settings()
}

test read_fails_with_two_tokens() fail {
  let c: Data = fixtures.launch_settings()
  read_refs(
    [
      fixtures.settings_input_with(
        0,
        fixtures.settings_address(),
        2,
        InlineDatum(fixtures.settings_datum(c)),
      ),
    ],
  ) == fixtures.launch_settings()
}

test read_fails_at_a_key_address() fail {
  let c: Data = fixtures.launch_settings()
  let at_key = Address {
    payment_credential: VerificationKey(fixtures.settings_policy),
    stake_credential: None,
  }
  read_refs(
    [
      fixtures.settings_input_with(
        0,
        at_key,
        1,
        InlineDatum(fixtures.settings_datum(c)),
      ),
    ],
  ) == fixtures.launch_settings()
}

test read_fails_at_another_script() fail {
  let c: Data = fixtures.launch_settings()
  read_refs(
    [
      fixtures.settings_input_with(
        0,
        address.from_script(#"0bad"),
        1,
        InlineDatum(fixtures.settings_datum(c)),
      ),
    ],
  ) == fixtures.launch_settings()
}

test read_fails_without_datum() fail {
  read_refs(
    [fixtures.settings_input_with(0, fixtures.settings_address(), 1, NoDatum)],
  ) == fixtures.launch_settings()
}

test read_fails_with_datum_hash() fail {
  read_refs(
    [
      fixtures.settings_input_with(
        0,
        fixtures.settings_address(),
        1,
        DatumHash(#"00"),
      ),
    ],
  ) == fixtures.launch_settings()
}

test read_fails_with_malformed_datum() fail {
  let not_a_settings_datum: Data = 42
  read_refs(
    [
      fixtures.settings_input_with(
        0,
        fixtures.settings_address(),
        1,
        InlineDatum(not_a_settings_datum),
      ),
    ],
  ) == fixtures.launch_settings()
}

test read_fails_when_current_is_not_cauce_settings() fail {
  // A smart wallet's signer configuration, say: not our four integers.
  let other: Data = (#"00", 2)
  read_refs([input_with_current(other)]) == fixtures.launch_settings()
}

test read_fails_when_current_has_three_fields() fail {
  let short: Data = (100, 100, 50_000_000)
  read_refs([input_with_current(short)]) == fixtures.launch_settings()
}

test read_fails_on_negative_pool_fee() fail {
  read_with(CauceSettings { ..fixtures.launch_settings(), pool_fee_bps: -1 }) == fixtures.launch_settings()
}

test read_fails_on_pool_fee_above_max() fail {
  read_with(CauceSettings { ..fixtures.launch_settings(), pool_fee_bps: 301 }) == fixtures.launch_settings()
}

test read_fails_on_negative_cauce_fee() fail {
  read_with(CauceSettings { ..fixtures.launch_settings(), cauce_fee_bps: -1 }) == fixtures.launch_settings()
}

test read_fails_on_cauce_fee_above_max() fail {
  read_with(CauceSettings { ..fixtures.launch_settings(), cauce_fee_bps: 301 }) == fixtures.launch_settings()
}

test read_fails_on_negative_max_order_price() fail {
  read_with(CauceSettings { ..fixtures.launch_settings(), max_order_price: -1 }) == fixtures.launch_settings()
}

test read_fails_on_negative_outside_cap() fail {
  read_with(CauceSettings { ..fixtures.launch_settings(), outside_cap: -1 }) == fixtures.launch_settings()
}

test fee_is_exact_when_it_divides() {
  fee(100_000_000, 100) == 1_000_000 && fee(10_000, 100) == 100
}

test fee_rounds_up() {
  fee(1, 100) == 1 && fee(10_001, 100) == 101 && fee(199, 50) == 1
}

test fee_of_zero_is_zero() {
  fee(0, 100) == 0 && fee(5_000_000, 0) == 0
}

// The off-chain deploy (off-chain/src/settings.ts) writes these exact bytes;
// off-chain/src/settings.test.ts pins the same vectors.
test launch_settings_cbor_matches_off_chain() {
  let current: Data = fixtures.launch_settings()
  and {
    cbor.serialise(current) == #"d8799f186418641a02faf0801a3b9aca00ff",
    cbor.serialise(fixtures.settings_datum(current)) == #"d8799fd8799f186418641a02faf0801a3b9aca00ffd87a80d87a80ff",
  }
}
