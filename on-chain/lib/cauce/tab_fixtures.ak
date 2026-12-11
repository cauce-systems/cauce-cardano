//// Fixtures for the Tab end-to-end tests in validators/settlement.ak. The
//// values are the shared voucher test vector (off-chain/src/voucher.test.ts,
//// cauce/tab_test INV-13). Nothing here is used by a validator, so none of it
//// reaches the blueprint.

use aiken/interval.{Interval}
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{InlineDatum, Input, Output, OutputReference}
use cauce/types.{Payout, SettlementDatum, Tab}

/// The settlement script hash the vector was signed for.
pub const vector_script_hash: ByteArray =
  #"5e771e00000000000000000000000000000000000000000000000000"

/// agent_vkey of the seed 00 01 … 1f.
pub const agent_vkey: ByteArray =
  #"03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8"

/// The agent's signature of a 5 ADA voucher to `provider()` on `tab_id()`,
/// under `vector_script_hash`.
pub const sig_provider_5: ByteArray =
  #"d5d722a226ccf2e1532b53dfab52d269b2d2239660640fa01955f6a145bc0c6d7e41ebafab7ad5c6f7f089102399120ea9235fcf5e1bb0e9f4e33cad86ca7506"

/// Another deployment's settlement script hash.
pub const other_script_hash: ByteArray =
  #"5e771e01000000000000000000000000000000000000000000000000"

/// The same 5 ADA voucher, signed for `other_script_hash`.
pub const sig_provider_5_other_script: ByteArray =
  #"dbae39ebbce5bd99c303236814dd2c5010febed2d569672a1408ce201ebdbeeb5ebbe61ebecd5097caa7a43e5cb2715831e1faac7abd8a9bd32146113e641400"

pub const expiry: Int = 1_000_000

/// The pool address the vector's tests use.
pub fn pool() -> Address {
  address.from_script(
    #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  )
}

/// A provider: key aa…aa, staked with key bb…bb.
pub fn provider() -> Address {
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

pub fn owner() -> Address {
  address.from_verification_key(
    #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a",
  )
}

pub fn tab_id() -> OutputReference {
  OutputReference {
    transaction_id: #"7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a",
    output_index: 1,
  }
}

/// A provider tab with these `claimed` and `fees`.
pub fn provider_tab(claimed: Int, fees: Int) -> SettlementDatum {
  Tab {
    owner: owner(),
    agent_vkey,
    payee: provider(),
    tab_id: tab_id(),
    claimed,
    fees,
    expiry,
  }
}

/// The tab UTxO at `script_hash`, at `ref`.
pub fn tab_input(
  ref: OutputReference,
  script_hash: ByteArray,
  datum: SettlementDatum,
  lovelace: Int,
) -> Input {
  Input {
    output_reference: ref,
    output: continuing(script_hash, datum, lovelace),
  }
}

/// An output at `script_hash` (no stake credential) carrying `datum`.
pub fn continuing(
  script_hash: ByteArray,
  datum: SettlementDatum,
  lovelace: Int,
) -> Output {
  let data: Data = datum
  Output {
    address: Address {
      payment_credential: Script(script_hash),
      stake_credential: None,
    },
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(data),
    reference_script: None,
  }
}

/// An output to `to` with `tag(o, cauce_fee)` for the input at `ref`.
pub fn payout(
  ref: OutputReference,
  to: Address,
  cauce_fee: Int,
  lovelace: Int,
) -> Output {
  let tag: Data = Payout { ref, cauce_fee }
  Output {
    address: to,
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

pub fn before_expiry() -> Interval {
  interval.between(expiry - 600_000, expiry)
}

pub fn after_expiry() -> Interval {
  interval.after(expiry + 1)
}
