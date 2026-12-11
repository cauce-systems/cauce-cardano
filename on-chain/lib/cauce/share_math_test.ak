//// Property tests of cauce/share_math for INV-P3, INV-P4 and INV-P5
//// (spec/pool.md › Invariants). Random share supplies S, pool values V,
//// deposits d and redemptions m; every comparison is cross-multiplied, so no
//// test relies on the division it checks.

use aiken/fuzz
use cauce/share_math.{deposit_shares, redeem_limit, value_per_share_not_lower}

/// Up to a billion ADA in lovelace, and as many shares.
const big: Int = 1_000_000_000_000_000

fn pool() -> Fuzzer<(Int, Int)> {
  fuzz.tuple(fuzz.int_between(1, big), fuzz.int_between(1, big))
}

/// (S, V, d): a pool and a deposit.
fn deposit_sample() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(
    fuzz.int_between(1, big),
    fuzz.int_between(1, big),
    fuzz.int_between(1, big),
  )
}

/// (S, V, m): a pool with at least two shares, and a redemption that leaves
/// at least one.
fn redeem_sample() -> Fuzzer<(Int, Int, Int)> {
  fuzz.and_then(
    pool(),
    fn(pair) {
      let (s, v) = pair
      fuzz.map(fuzz.int_between(1, s), fn(m) { (s + 1, v, m) })
    },
  )
}

/// INV-P3: never more than the fair share, and exactly its floor:
/// m * V <= d * S < (m + 1) * V.
test prop_inv_p3_deposit_never_mints_more_than_fair(sample via deposit_sample()) {
  let (s, v, d) = sample
  let m = deposit_shares(d, s, v)
  and {
    m >= 0,
    m * v <= d * s,
    d * s < ( m + 1 ) * v,
  }
}

/// INV-P4: never more than the fair value, and exactly its floor:
/// p * S <= m * V < (p + 1) * S, so p never exceeds V.
test prop_inv_p4_redeem_never_pays_more_than_fair(sample via redeem_sample()) {
  let (s, v, m) = sample
  let p = redeem_limit(m, s, v)
  and {
    p >= 0,
    p * s <= m * v,
    m * v < ( p + 1 ) * s,
    p <= v,
  }
}

/// INV-P5, deposit: (V + d) / (S + m) >= V / S.
test prop_inv_p5_deposit_never_lowers_value_per_share(
  sample via deposit_sample(),
) {
  let (s, v, d) = sample
  let m = deposit_shares(d, s, v)
  value_per_share_not_lower(v, s, v + d, s + m)
}

/// INV-P5, redemption: (V - p) / (S - m) >= V / S.
test prop_inv_p5_redeem_never_lowers_value_per_share(sample via redeem_sample()) {
  let (s, v, m) = sample
  let p = redeem_limit(m, s, v)
  value_per_share_not_lower(v, s, v - p, s - m)
}

// Unit checks of the helpers at the edges.

test deposit_shares_rounds_down() {
  // 7 ADA into V = 103 ADA, S = 100 000 000: 6 796 116.5 -> 6 796 116.
  deposit_shares(7_000_000, 100_000_000, 103_000_000) == 6_796_116
}

test redeem_limit_rounds_down() {
  redeem_limit(3_333_333, 100_000_000, 103_000_000) == 3_433_332
}

test value_per_share_comparison_is_strict_about_drops() {
  // 100/100 -> 99/100 is a drop; 100/100 -> 100/99 is not.
  !value_per_share_not_lower(100, 100, 99, 100) && value_per_share_not_lower(
    100,
    100,
    100,
    99,
  )
}
