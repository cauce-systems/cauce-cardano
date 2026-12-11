//// Reading our Settings instance, and the fee arithmetic that uses it.
//// Spec: spec/settlement.md › Settings ("How a validator reads Settings")
//// and › Validator rules (`fee`). The pool reads `outside_cap` the same way
//// (spec/pool.md, INV-P14). Tests: cauce/settings_test.

use aiken/collection/list
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Input, Transaction}
use cauce/types.{CauceSettings, SettingsDatum, max_fee_bps, settings_token_name}

/// The fees and caps in force, read from the one Settings reference input.
///
/// Fails unless, among `tx.reference_inputs`, exactly one input holds a
/// `(settings_policy, "settings")` token; it holds exactly one such token;
/// its payment credential is `Script(settings_policy)`; its inline datum
/// decodes as `SettingsDatum` whose `current` decodes as `CauceSettings`; and
/// `0 <= pool_fee_bps <= max_fee_bps`, `0 <= cauce_fee_bps <= max_fee_bps`,
/// `max_order_price >= 0` and `outside_cap >= 0`.
pub fn read(settings_policy: PolicyId, tx: Transaction) -> CauceSettings {
  let holds_token = fn(input: Input) {
    assets.quantity_of(input.output.value, settings_policy, settings_token_name) != 0
  }
  expect [Input { output: settings_output, .. }] = list.filter(
    tx.reference_inputs,
    holds_token,
  )
  expect
    assets.quantity_of(
      settings_output.value,
      settings_policy,
      settings_token_name,
    ) == 1
  expect settings_output.address.payment_credential == Script(settings_policy)
  expect InlineDatum(raw) = settings_output.datum
  expect SettingsDatum { current, .. }: SettingsDatum = raw
  expect settings: CauceSettings = current
  expect and {
      settings.pool_fee_bps >= 0,
      settings.pool_fee_bps <= max_fee_bps,
      settings.cauce_fee_bps >= 0,
      settings.cauce_fee_bps <= max_fee_bps,
      settings.max_order_price >= 0,
      settings.outside_cap >= 0,
    }
  settings
}

/// `ceil(amount * bps / 10_000)`: fees round up, in favor of the party being
/// paid the fee.
pub fn fee(amount: Int, bps: Int) -> Int {
  // `/` floors, so ceil(n / d) = -((-n) / d). Exact for any sign of `n`.
  -(-(amount * bps) / 10_000)
}
