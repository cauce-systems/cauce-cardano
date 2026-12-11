//// Types shared by the Cauce validators. Their meaning, and the rules that
//// use them, are in spec/settlement.md and spec/pool.md.
////
//// Everything is priced and paid in lovelace (decision D1), so there is no
//// pool-asset type.

use aiken/crypto.{ScriptHash}
use cardano/address.{Address}
use cardano/assets.{AssetName}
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

/// The value of our Settings instance (`SettingsDatum.current`): fees and
/// caps only (decision D4). Keys and addresses are validator parameters.
/// See spec/settlement.md › Settings.
pub type CauceSettings {
  /// Fee paid to the pool on each order, in basis points. 100 = 1%.
  pool_fee_bps: Int,
  /// Fee paid to Cauce on each order and each tab claim, in basis points.
  cauce_fee_bps: Int,
  /// Cap on an order's price, in lovelace.
  max_order_price: Int,
  /// Cap on the pool's outside-Cardano balance, in lovelace.
  outside_cap: Int,
}

// ------------------------------ Settlement ------------------------------------

/// The settlement datum. The constructor picks the mode.
pub type SettlementDatum {
  /// Conditional payment for one purchase the relayer pays outside Cardano.
  Order {
    /// Gets the refund. Must be a key address (checked off-chain).
    buyer: Address,
    /// blake2b-256 of the off-chain order, 32 bytes.
    order_hash: ByteArray,
    /// What the relayer pays outside Cardano, in lovelace.
    price: Int,
    /// POSIX ms. Release before it, refund after it.
    deadline: Int,
  }
  /// Prepaid tab paid out on signed vouchers.
  Tab {
    /// Gets the unclaimed balance at close. Must be a key address.
    owner: Address,
    /// ed25519 key that signs vouchers, 32 bytes.
    agent_vkey: ByteArray,
    /// Gets each claim: 99% for a provider, 100% (fee labeled) for the pool.
    payee: Address,
    /// Stable id signed in every voucher.
    tab_id: OutputReference,
    /// Cumulative amount already claimed, in lovelace.
    claimed: Int,
    /// Cauce fees accrued by claims to a provider, in lovelace. Paid to the
    /// pool at close.
    fees: Int,
    /// POSIX ms. Claims before it, close after it.
    expiry: Int,
  }
}

/// The fields of an `Order` datum as one value, which the dispatcher hands to
/// cauce/order. Never on-chain: the datum itself stays `SettlementDatum`.
pub type OrderDatum {
  buyer: Address,
  order_hash: ByteArray,
  price: Int,
  deadline: Int,
}

/// The fields of a `Tab` datum as one value, which the dispatcher hands to
/// cauce/tab. Never on-chain: the datum itself stays `SettlementDatum`.
pub type TabDatum {
  owner: Address,
  agent_vkey: ByteArray,
  payee: Address,
  tab_id: OutputReference,
  claimed: Int,
  fees: Int,
  expiry: Int,
}

pub type SettlementRedeemer {
  /// Order: the relayer signs the transaction. The Base tx hash is for audit.
  Release { base_tx_hash: ByteArray }
  /// Order: back to the buyer after the deadline. Anyone can submit it.
  Refund
  /// Order: back to the buyer at any time, signed by the relayer.
  Cancel
  /// Tab: pay out up to a cumulative voucher.
  Claim { amount: Int, signature: ByteArray }
  /// Tab: back to the owner after expiry, accrued fees to the pool.
  Close
}

/// The inline datum on every output a settlement transaction pays.
pub type Payout {
  /// The settlement input being spent.
  ref: OutputReference,
  /// Lovelace in this output that belongs to Cauce. Non-zero only on outputs
  /// to the pool, which holds it apart for the treasury.
  cauce_fee: Int,
}

/// Signed by the tab's `agent_vkey`. The message is
/// `voucher_prefix ++ cbor.serialise(voucher)`.
pub type Voucher {
  /// The settlement script hash (domain separator).
  script: ScriptHash,
  /// The tab's payee.
  payee: Address,
  tab_id: OutputReference,
  /// Cumulative amount, in lovelace.
  amount: Int,
}

/// Hard ceiling on each fee in Settings, in basis points (3%).
pub const max_fee_bps: Int = 300

/// Domain prefix of every voucher message.
pub const voucher_prefix: ByteArray = "cauce/voucher/v1"

/// Lovelace a tab always keeps for its owner.
pub const tab_reserve: Int = 3_000_000

/// The least lovelace a payout output carries (min-UTxO with margin).
pub const fee_envelope: Int = 1_500_000

// -------------------------------- Points --------------------------------------

/// Asset name of Cauce's loyalty points, under the settlement script hash
/// (the script's `mint` handler). See spec/settlement.md › Points.
pub const points_token_name: AssetName = "points"

/// A release earns `price / lovelace_per_point` points: 1 per whole ADA.
pub const lovelace_per_point: Int = 1_000_000

/// Each point in an order takes this much lovelace off Cauce's fee.
pub const point_discount: Int = 5_000

// --------------------------------- Pool ---------------------------------------

/// Asset name of the pool's state NFT, under the `share` policy.
pub const pool_token_name: AssetName = "pool"

/// Asset name of the pool's shares, under the `share` policy.
pub const share_token_name: AssetName = "share"

/// The inline datum of the pool UTxO (the one holding the pool NFT).
pub type PoolDatum {
  /// Total shares in circulation.
  shares: Int,
  /// Recorded outside-Cardano balance, in lovelace.
  outside: Int,
  /// Cauce fees held for the treasury, in lovelace. Not part of the value.
  cauce_owed: Int,
}

/// Cauce's accrued fees are paid to the treasury only once they reach this.
pub const min_treasury_payout: Int = 10_000_000

/// The pool UTxO's own minimum lovelace, never owed to Cauce.
pub const pool_min_ada: Int = 2_000_000

pub type PoolRedeemer {
  Deposit
  Redeem
  /// The relayer moves money to or from Base, reports `outside`, and is the
  /// only one who collects payouts into the pool.
  Rebalance { outside: Int }
  /// Anyone: pays all of `cauce_owed` to the treasury.
  PayTreasury
}
