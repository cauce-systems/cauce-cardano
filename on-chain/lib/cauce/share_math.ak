//// The pool's share math. Spec: spec/pool.md › Share math.
////
//// Both directions round down, in favor of the pool: a depositor gets at most
//// their fair number of shares and a redeemer at most their fair amount.
//// Tests: cauce/share_math_test (INV-P3, INV-P4, INV-P5 property tests).

/// Shares a deposit of `d` lovelace mints into a pool with `s` shares and
/// value `v`: `floor(d * s / v)`. Callers check `v > 0` first.
pub fn deposit_shares(d: Int, s: Int, v: Int) -> Int {
  d * s / v
}

/// The most lovelace a redemption of `m` shares may pay out of a pool with
/// `s` shares and value `v`: `floor(m * v / s)`. Callers check `s > 0`.
pub fn redeem_limit(m: Int, s: Int, v: Int) -> Int {
  m * v / s
}

/// `v1 / s1 >= v0 / s0`, compared cross-multiplied (no division). Both share
/// counts must be positive.
pub fn value_per_share_not_lower(v0: Int, s0: Int, v1: Int, s1: Int) -> Bool {
  v1 * s0 >= v0 * s1
}
