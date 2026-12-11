//// Test fixtures shared by the on-chain tests. Nothing here is used by a
//// validator, so none of it reaches the blueprint.

use cardano/address.{Address, Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{Datum, InlineDatum, Input, Output, OutputReference}
use cauce/types.{CauceSettings, SettingsDatum, settings_token_name}

/// The Settings policy the tests parameterize the validators with.
pub const settings_policy: PolicyId =
  #"5e771465000000000000000000000000000000000000000000000000"

/// The launch values (spec/settlement.md › Settings, PR #12): 1% each fee,
/// a 50 ADA order cap and a 1 000 ADA outside cap.
pub fn launch_settings() -> CauceSettings {
  CauceSettings {
    pool_fee_bps: 100,
    cauce_fee_bps: 100,
    max_order_price: 50_000_000,
    outside_cap: 1_000_000_000,
  }
}

/// The Settings script address: payment credential `Script(settings_policy)`.
pub fn settings_address() -> Address {
  Address {
    payment_credential: Script(settings_policy),
    stake_credential: None,
  }
}

/// A `SettingsDatum` with this `current` and nothing pending, as `Data`.
pub fn settings_datum(current: Data) -> Data {
  let d: Data = SettingsDatum { current, next: None, next_apply: None }
  d
}

/// A reference input at `address` holding `quantity` Settings tokens of
/// `settings_policy` and carrying `datum`.
pub fn settings_input_with(
  index: Int,
  address: Address,
  quantity: Int,
  datum: Datum,
) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"5e77",
      output_index: index,
    },
    output: Output {
      address,
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy, settings_token_name, quantity),
      datum,
      reference_script: None,
    },
  }
}

/// A well-formed Settings reference input whose `current` is `current`.
pub fn settings_input(current: CauceSettings) -> Input {
  let c: Data = current
  settings_input_with(0, settings_address(), 1, InlineDatum(settings_datum(c)))
}
