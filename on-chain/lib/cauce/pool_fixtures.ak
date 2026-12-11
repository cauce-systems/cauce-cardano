//// Test fixtures for the pool and share tests. Nothing here is used by a
//// validator, so none of it reaches the blueprint.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{
  Datum, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use cauce/fixtures
use cauce/pool
use cauce/types.{
  Payout, PoolDatum, PoolRedeemer, pool_token_name, share_token_name,
}

/// One ADA, in lovelace.
pub const ada: Int = 1_000_000

/// The pool script hash (the pool address's payment credential).
pub const pool_hash: ScriptHash =
  #"90010000000000000000000000000000000000000000000000000000"

/// The `share` policy id.
pub const share_policy: PolicyId =
  #"5a4e0000000000000000000000000000000000000000000000000000"

/// The relayer's key hash.
pub const relayer: VerificationKeyHash =
  #"7e1a0000000000000000000000000000000000000000000000000000"

/// The pool UTxO being spent.
pub const pool_ref: OutputReference =
  OutputReference { transaction_id: #"9001", output_index: 0 }

/// Cauce's treasury.
pub fn treasury() -> Address {
  address.from_verification_key(
    #"7ea50000000000000000000000000000000000000000000000000000",
  )
}

/// Someone's wallet: investors, the relayer, an attacker.
pub fn wallet() -> Address {
  address.from_verification_key(
    #"0f000000000000000000000000000000000000000000000000000000",
  )
}

/// The pool address, with no stake credential.
pub fn pool_address() -> Address {
  address.from_script(pool_hash)
}

/// The pool's payment credential under some stake credential.
pub fn pool_address_staked(stake: VerificationKeyHash) -> Address {
  Address {
    payment_credential: Script(pool_hash),
    stake_credential: Some(Inline(VerificationKey(stake))),
  }
}

/// The value of a pool UTxO: lovelace and the pool NFT.
pub fn pool_value(lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(share_policy, pool_token_name, 1)
}

/// Shares minted (positive) or burned (negative).
pub fn shares(quantity: Int) -> Assets {
  assets.from_asset(share_policy, share_token_name, quantity)
}

pub fn pool_datum(shares: Int, outside: Int, cauce_owed: Int) -> PoolDatum {
  PoolDatum { shares, outside, cauce_owed }
}

pub fn inline(datum: PoolDatum) -> Datum {
  let d: Data = datum
  InlineDatum(d)
}

/// The pool UTxO, at the pool address.
pub fn pool_output(lovelace: Int, datum: PoolDatum) -> Output {
  Output {
    address: pool_address(),
    value: pool_value(lovelace),
    datum: inline(datum),
    reference_script: None,
  }
}

pub fn pool_input(lovelace: Int, datum: PoolDatum) -> Input {
  Input { output_reference: pool_ref, output: pool_output(lovelace, datum) }
}

/// A settlement payout's inline datum, tagged with `cauce_fee`.
pub fn tagged(cauce_fee: Int) -> Datum {
  let d: Data = Payout {
    ref: OutputReference { transaction_id: #"5e77", output_index: 0 },
    cauce_fee,
  }
  InlineDatum(d)
}

/// The output reference of payout number `index`.
pub fn payout_ref(index: Int) -> OutputReference {
  OutputReference { transaction_id: #"0a70", output_index: index }
}

/// A payout (no pool NFT) at `address`.
pub fn payout_input(
  index: Int,
  address: Address,
  lovelace: Int,
  datum: Datum,
) -> Input {
  Input {
    output_reference: payout_ref(index),
    output: Output {
      address,
      value: assets.from_lovelace(lovelace),
      datum,
      reference_script: None,
    },
  }
}

/// Funds from someone's wallet.
pub fn wallet_input(lovelace: Int) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"0f", output_index: 0 },
    output: Output {
      address: wallet(),
      value: assets.from_lovelace(lovelace),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// An output to `address` holding `value`.
pub fn output_to(address: Address, value: Assets) -> Output {
  Output { address, value, datum: NoDatum, reference_script: None }
}

/// A PayTreasury output: `lovelace` to the treasury, tagged with the pool
/// UTxO it sweeps.
pub fn treasury_output(lovelace: Int, swept: OutputReference) -> Output {
  let tag: Data = swept
  Output {
    address: treasury(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

/// A transaction with these inputs, outputs, mint, signers and reference
/// inputs, and nothing else.
pub fn tx(
  inputs: List<Input>,
  outputs: List<Output>,
  mint: Assets,
  signers: List<VerificationKeyHash>,
  refs: List<Input>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    mint,
    extra_signatories: signers,
    reference_inputs: refs,
  }
}

/// Our Settings reference input with the launch values (outside cap 1 000
/// ADA).
pub fn settings_ref() -> Input {
  fixtures.settings_input(fixtures.launch_settings())
}

/// Runs the pool rules for the input at `own_ref`.
pub fn run(
  redeemer: PoolRedeemer,
  own_ref: OutputReference,
  transaction: Transaction,
) -> Bool {
  pool.spend(
    fixtures.settings_policy,
    share_policy,
    relayer,
    treasury(),
    redeemer,
    own_ref,
    transaction,
  )
}

/// Runs the pool rules for the pool UTxO.
pub fn run_pool(redeemer: PoolRedeemer, transaction: Transaction) -> Bool {
  run(redeemer, pool_ref, transaction)
}
