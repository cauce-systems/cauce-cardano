//// Tab mode of the settlement contract: prepaid tabs paid out on signed
//// vouchers. Spec: spec/settlement.md › Validator rules (`Claim`, `Close`,
//// and Rule S0). Implemented by A-02 (#10).
////
//// The dispatcher in validators/settlement.ak has already decoded the datum
//// and checked that the redeemer matches this mode. For `Claim` it has also
//// read and checked Settings (`cauce/settings.read`) and passes the result
//// in. Each function returns True only when every rule of its redeemer
//// holds, Rule S0 included.

use cardano/address.{Address}
use cardano/transaction.{OutputReference, Transaction}
use cauce/types.{CauceSettings}

/// `Claim { amount, signature }`: pay the payee up to a cumulative voucher.
/// Every datum field is passed, so the continuing tab's datum can be rebuilt.
pub fn claim(
  _pool_address: Address,
  _settings: CauceSettings,
  _owner: Address,
  _agent_vkey: ByteArray,
  _payee: Address,
  _tab_id: OutputReference,
  _claimed: Int,
  _fees: Int,
  _expiry: Int,
  _amount: Int,
  _signature: ByteArray,
  _own_ref: OutputReference,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Claim not implemented (#10)"
}

/// `Close`: after expiry, the owner's remainder goes back and the accrued
/// fees go to the pool.
pub fn close(
  _pool_address: Address,
  _owner: Address,
  _agent_vkey: ByteArray,
  _payee: Address,
  _tab_id: OutputReference,
  _claimed: Int,
  _fees: Int,
  _expiry: Int,
  _own_ref: OutputReference,
  _tx: Transaction,
) -> Bool {
  fail @"settlement: Close not implemented (#10)"
}
