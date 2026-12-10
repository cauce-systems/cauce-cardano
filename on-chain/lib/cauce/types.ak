//// Types shared by the Cauce validators. Their meaning, and the rules that
//// use them, are in spec/settlement.md and spec/pool.md.

use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

// ------------------------------- Settings -------------------------------------

/// Asset name of the Settings NFT: "settings".
pub const settings_token_name: AssetName = "settings"

/// The datum of the ContractsLibrary Settings UTxO. Our validators read only
/// `current`, and decode it as `CauceSettings`.
pub type SettingsDatum {
  current: Data,
  next: Option<Data>,
  next_apply: Option<Int>,
}

/// The value of our Settings instance (`SettingsDatum.current`).
/// See spec/settlement.md › Settings.
pub type CauceSettings {
  /// Fee paid to the pool on each order, in basis points. 100 = 1%.
  pool_fee_bps: Int,
  /// Fee paid to Cauce on each order and each tab claim, in basis points.
  cauce_fee_bps: Int,
  /// Where Cauce fees go.
  cauce_treasury: Address,
  /// The pool script address.
  pool_address: Address,
  /// The relayer's ed25519 verification key, 32 bytes.
  relayer_vkey: ByteArray,
  /// Cap on an order's price, in pool-asset units.
  max_order_price: Int,
  /// Cap on the pool's outside-Cardano balance, in pool-asset units.
  outside_cap: Int,
}

// ------------------------------ Settlement ------------------------------------

/// The settlement datum. The constructor picks the mode.
pub type SettlementDatum {
  /// Conditional payment for one purchase the relayer pays outside Cardano.
  Order {
    /// Gets the refund.
    buyer: Address,
    /// blake2b-256 of the off-chain order, 32 bytes.
    order_hash: ByteArray,
    /// What the relayer pays outside Cardano, in pool-asset units.
    price: Int,
    /// POSIX ms. Release before it, refund after it.
    deadline: Int,
  }
  /// Prepaid tab paid out on signed vouchers.
  Tab {
    /// Gets the unclaimed balance at expiry.
    owner: Address,
    /// ed25519 key that signs vouchers, 32 bytes.
    agent_vkey: ByteArray,
    /// Gets 99% of each claim.
    payee: Address,
    /// Stable id signed in every voucher.
    tab_id: OutputReference,
    /// Cumulative amount already claimed.
    claimed: Int,
    /// POSIX ms. Claims before it, close after it.
    expiry: Int,
  }
}

pub type SettlementRedeemer {
  /// Order: the relayer's signed report of the Base payment.
  Release { base_tx_hash: ByteArray, signature: ByteArray }
  /// Order: back to the buyer after the deadline.
  Refund
  /// Tab: pay out up to a cumulative voucher.
  Claim { amount: Int, signature: ByteArray }
  /// Tab: back to the owner after expiry.
  Close
}

/// Signed by the tab's `agent_vkey`. The message is `cbor.serialise(voucher)`.
pub type Voucher {
  tab_id: OutputReference,
  amount: Int,
}

/// Signed by the relayer. The message is `cbor.serialise(report)`.
pub type Report {
  order_ref: OutputReference,
  base_tx_hash: ByteArray,
}

// --------------------------------- Pool ---------------------------------------

/// Asset name of the pool's state NFT, under the `share` policy.
pub const pool_token_name: AssetName = "pool"

/// Asset name of the pool's shares, under the `share` policy.
pub const share_token_name: AssetName = "share"

/// The pool asset: lovelace is `(#"", #"")`.
pub type PoolAsset =
  (PolicyId, AssetName)

/// The inline datum of the pool UTxO (the one holding the pool NFT).
pub type PoolDatum {
  /// Total shares in circulation.
  shares: Int,
  /// Recorded outside-Cardano balance, in pool-asset units.
  outside: Int,
}

pub type PoolRedeemer {
  Deposit
  Redeem
  Collect
  Rebalance { outside: Int }
}
