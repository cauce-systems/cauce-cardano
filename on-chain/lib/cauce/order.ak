//// Order mode of the settlement contract: conditional payments the relayer
//// pays outside Cardano. Spec: spec/settlement.md › Validator rules
//// (`Release`, `Refund`, `Cancel`). Implemented by A-01 (#9).
////
//// The dispatcher in validators/settlement.ak has already decoded the datum,
//// checked that the redeemer matches this mode, and enforced Rule S0: `own`
//// is the only input whose payment credential is `Script(own_hash)`, the
//// settlement script (`own.output_reference` is `own_ref`). For `Release`
//// it has also read and checked Settings (`cauce/settings.read`) and passes
//// the result in. Each function returns True only when every other rule of
//// its redeemer holds.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Address}
use cardano/transaction.{Input, Transaction}
use cauce/types.{CauceSettings, OrderDatum}

/// `Release { base_tx_hash }`: the relayer reports the payment and the whole
/// order goes to the pool.
pub fn release(
  _relayer: VerificationKeyHash,
  _pool_address: Address,
  _settings: CauceSettings,
  _datum: OrderDatum,
  _base_tx_hash: ByteArray,
  _own: Input,
  _own_hash: ScriptHash,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Release not implemented (#9)"
}

/// `Refund`: after the deadline, the whole order back to the buyer.
pub fn refund(
  _datum: OrderDatum,
  _own: Input,
  _own_hash: ScriptHash,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Refund not implemented (#9)"
}

/// `Cancel`: the relayer returns the whole order to the buyer, at any time.
pub fn cancel(
  _relayer: VerificationKeyHash,
  _datum: OrderDatum,
  _own: Input,
  _own_hash: ScriptHash,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Cancel not implemented (#9)"
}
