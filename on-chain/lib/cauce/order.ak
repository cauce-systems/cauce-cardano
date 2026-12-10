//// Order mode of the settlement contract: conditional payments the relayer
//// pays outside Cardano. Spec: spec/settlement.md › Validator rules
//// (`Release`, `Refund`, `Cancel`, and Rule S0). Implemented by A-01 (#9).
////
//// The dispatcher in validators/settlement.ak has already decoded the datum
//// and checked that the redeemer matches this mode. For `Release` it has
//// also read and checked Settings (`cauce/settings.read`) and passes the
//// result in. Each function returns True only when every rule of its
//// redeemer holds, Rule S0 included.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/transaction.{OutputReference, Transaction}
use cauce/types.{CauceSettings}

/// `Release { base_tx_hash }`: the relayer reports the payment and the whole
/// order goes to the pool.
pub fn release(
  _relayer: VerificationKeyHash,
  _pool_address: Address,
  _settings: CauceSettings,
  _buyer: Address,
  _order_hash: ByteArray,
  _price: Int,
  _deadline: Int,
  _base_tx_hash: ByteArray,
  _own_ref: OutputReference,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Release not implemented (#9)"
}

/// `Refund`: after the deadline, the whole order back to the buyer.
pub fn refund(
  _buyer: Address,
  _order_hash: ByteArray,
  _price: Int,
  _deadline: Int,
  _own_ref: OutputReference,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Refund not implemented (#9)"
}

/// `Cancel`: the relayer returns the whole order to the buyer, at any time.
pub fn cancel(
  _relayer: VerificationKeyHash,
  _buyer: Address,
  _order_hash: ByteArray,
  _price: Int,
  _deadline: Int,
  _own_ref: OutputReference,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Cancel not implemented (#9)"
}
