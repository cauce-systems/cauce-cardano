//// Tab mode of the settlement contract: prepaid tabs paid out on signed
//// vouchers. Spec: spec/settlement.md › Validator rules (`Claim`, `Close`).
//// Implemented by A-02 (#10).
////
//// The dispatcher in validators/settlement.ak has already decoded the datum,
//// checked that the redeemer matches this mode, and enforced Rule S0: `own`
//// is the only input whose payment credential is `Script(own_hash)`, the
//// settlement script (`own.output_reference` is `own_ref`). For `Claim` it
//// has also read and checked Settings (`cauce/settings.read`) and passes the
//// result in. Each function returns True only when every other rule of its
//// redeemer holds.

use aiken/crypto.{ScriptHash}
use cardano/address.{Address}
use cardano/transaction.{Input, Transaction}
use cauce/types.{CauceSettings, TabDatum}

/// `Claim { amount, signature }`: pay the payee up to a cumulative voucher.
/// The continuing tab's datum is `Tab { ..datum fields, claimed, fees }`.
pub fn claim(
  _pool_address: Address,
  _settings: CauceSettings,
  _datum: TabDatum,
  _amount: Int,
  _signature: ByteArray,
  _own: Input,
  _own_hash: ScriptHash,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Claim not implemented (#10)"
}

/// `Close`: after expiry, the owner's remainder goes back and the accrued
/// fees go to the pool.
pub fn close(
  _pool_address: Address,
  _datum: TabDatum,
  _own: Input,
  _own_hash: ScriptHash,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Close not implemented (#10)"
}
