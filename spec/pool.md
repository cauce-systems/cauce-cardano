# Liquidity pool and share token

The pool fronts the money the relayer spends outside Cardano. Investors deposit
the pool asset and get **shares**. The pool earns its fee on every order the
settlement contract releases (see [`settlement.md`](settlement.md)). Fees raise
the value of each share without minting new ones, so a share is redeemed for
more than it cost.

Part of the pool's money is outside Cardano: the relayer's balance on Base,
which it uses to pay orders. The pool records that **outside balance** in its
datum and counts it in the share price, and Settings caps it. Redemptions are
paid only from the part that is on Cardano.

Two scripts:

- `pool`: spending validator holding the pool's state and Cardano balance.
- `share`: minting policy for the pool's state NFT and its share tokens.

## Actors

| Actor | Role |
|---|---|
| Launcher | Creates the pool once: mints the state NFT and the first shares against a seed deposit. |
| Investor | Deposits the pool asset for shares, and redeems shares for the pool asset. |
| Relayer | Moves money between the pool and its Base balance, and reports the outside balance. **Trusted** (see [Trust assumptions](#trust-assumptions)). |
| Settlement contract | Pays orders' price plus pool fee into the pool address (release), and pays tabs whose payee is the pool (claim). |
| Anyone | May collect payouts sitting at the pool address into the pool UTxO. |

## Assets

- **Pool asset**: the same `pool_asset` as the settlement contract: lovelace
  or the demo stablecoin, per K-02 (#6).
- **Pool NFT**: exactly one token `(share_policy, "pool")`. It marks the
  **pool UTxO**, the one UTxO that holds the pool's state.
- **Shares**: fungible tokens `(share_policy, "share")`. Total supply is
  tracked in the pool datum as `shares`.

Both tokens share the policy, so the pool needs no second one-shot script.

## Parameters

`share` (minting policy):

| Parameter | Type | Meaning |
|---|---|---|
| `seed` | `OutputReference` | One-shot nonce. The launch must spend it, so the pool NFT can be minted only once. |

`pool` (spending validator):

| Parameter | Type | Meaning |
|---|---|---|
| `settings_policy` | `PolicyId` | Our Settings instance (see [`settlement.md` › Settings](settlement.md#settings)). |
| `share_policy` | `PolicyId` | The `share` policy id. |
| `pool_asset` | `(PolicyId, AssetName)` | The pool asset. |

`pool` depends on `share`'s hash and not the other way around, so there is
no cycle. The pool address goes into Settings as `pool_address`, which is how
the settlement contract finds it.

From Settings `current` (`CauceSettings`), the pool reads `outside_cap` and
`relayer_vkey`. It reads them the same way, with the same checks, as the
settlement contract.

## Datum

The pool UTxO's inline datum. The validator declares its datum as `Data`,
because payouts at the same address carry other datums, and decodes the pool
UTxO's datum as `PoolDatum` itself:

```aiken
type PoolDatum {
  shares: Int,  // total shares in circulation, > 0 after launch
  outside: Int, // recorded outside-Cardano balance, in pool-asset units, 0 <= outside <= outside_cap
}
```

**Payouts.** UTxOs at the pool address **without** the pool NFT are payouts
waiting to be collected: release payouts, tab claims, donations. Their datum
is ignored (settlement tags them with the order or tab reference). Spending
one is allowed only in a transaction that also spends the pool UTxO, so the
pool validator's rules account for it.

## Redeemer

```aiken
type PoolRedeemer {
  Deposit
  Redeem
  Collect
  Rebalance { outside: Int }
}
```

Payouts are spent with any `PoolRedeemer` value (off-chain builders use
`Collect`). Their rule ignores which one and only asks that the pool UTxO is
spent too.

## Share math

For a transaction that spends the pool UTxO:

- `B_in`: the pool asset across **every** input at the pool address (the pool
  UTxO plus any payouts collected in this transaction).
- `S`, `O`: `shares` and `outside` from the input datum.
- `V = B_in + O`: the pool's value.
- `B_out`, `S'`, `O'`: the pool asset, `shares` and `outside` of the
  continuing pool output.

| Operation | Moves | Rule |
|---|---|---|
| Deposit `d = B_out - B_in > 0` | mints `m` shares | `m = floor(d * S / V)`, `m > 0`, `V > 0`, `S' = S + m`, `O' = O` |
| Redeem `m > 0` shares | burns `m`, pays `p = B_in - B_out` | `p <= floor(m * V / S)`, `B_out >= 0`, `S' = S - m > 0`, `O' = O` |
| Collect | nothing minted | `B_out = B_in`, `S' = S`, `O' = O` |
| Rebalance | `w = B_in - B_out` leaves (or `-w` enters) | `S' = S`, `0 <= O' <= outside_cap`, `O' <= O + w` |

**Rounding favors the pool.** Both directions round down: a depositor gets at
most their fair number of shares, and a redeemer at most their fair amount.
So `V / S` never decreases through a deposit or a redemption:

- Deposit: `m <= d*S/V`, so `(V + d) / (S + m) >= (V + d) / (S + d*S/V) = V / S`.
- Redeem: `p <= m*V/S`, so `(V - p) / (S - m) >= (V - m*V/S) / (S - m) = V / S`.

The rounding loss stays in the pool for the remaining holders.

**Fees accrue as value, not shares.** A release pays `price + pool_fee` (and
the order's min-ADA) to the pool address. The relayer had already spent
`price` outside Cardano, so once it reports that spending (Rebalance lowers
`O` by `price`) and the payout is collected (`B` rises by `price + pool_fee`),
`V` has grown by `pool_fee` with `S` unchanged. Every share is worth more.

**The outside balance is bounded twice.** `O' <= outside_cap` at all times.
And `O' <= O + w`: the recorded outside balance can grow only by what leaves
the pool in the same transaction. A report can lower `V` but never raise it.

**Redemptions are paid on Cardano only.** `p` comes out of `B_in` and the
continuing output must still exist. If most of the value is outside, a
redemption waits until the relayer brings money back (Rebalance with `w < 0`).

**A pool with `V == 0`** (all money lost outside and reported) accepts no
deposits: they would divide by zero, and the shares in circulation would claim
the depositor's money.

## Validator rules

### `share` (minting policy)

Let `pool_minted` and `share_minted` be the quantities of `"pool"` and
`"share"` minted under this policy in the transaction, and nothing else may be
minted under it.

| Case | Must hold |
|---|---|
| Launch (`pool_minted == 1`) | `seed` is spent. `share_minted = d0 >= 1`. There is exactly one output holding the pool NFT. Its inline datum is `PoolDatum { shares: d0, outside: 0 }`, and it holds at least `d0` of the pool asset. |
| Shares only (`pool_minted == 0`, `share_minted != 0`) | An input holding the pool NFT is spent. The pool validator then checks the amount. |
| Anything else | Fails. The pool NFT is never burned in the MVP. |

The policy doesn't know the pool address (that would be a cycle). The launcher
sends the NFT to the pool address, and off-chain code checks it before anyone
deposits (see [Trust assumptions](#trust-assumptions)).

Redeemer: ignored (any `Data`). The case is read from the mint field.

### `pool` (spending validator)

**Payout input** (no pool NFT in it): passes if and only if an input holding
the pool NFT is spent in the same transaction.

**Pool UTxO** (holds the pool NFT), for every redeemer:

1. Exactly one input holds the pool NFT (this one).
2. Exactly one output holds the pool NFT: the continuing output. It has the
   same address as the input, stake credential included, and an inline
   `PoolDatum`.
3. The continuing output holds no other asset under `share_policy` than the
   NFT. Shares never sit in the pool UTxO.
4. Settings is read and checked as in the settlement contract.

Then, per redeemer, using the [share math](#share-math):

| Redeemer | Must hold |
|---|---|
| `Deposit` | `V > 0`. `d > 0`. Exactly `m = floor(d * S / V) > 0` `"share"` minted. `S' = S + m`, `O' = O`. |
| `Redeem` | Exactly `-m` `"share"` minted, `m > 0`. `S' = S - m > 0`. `p <= floor(m * V / S)`. `O' = O`. |
| `Collect` | Nothing minted under `share_policy`. `B_out = B_in`, `S' = S`, `O' = O`. |
| `Rebalance { outside }` | The transaction is signed by `blake2b_224(relayer_vkey)`. Nothing minted under `share_policy`. `O' = outside`, `0 <= outside <= outside_cap`, `outside <= O + (B_in - B_out)`. `S' = S`. |

`S' > 0` on Redeem keeps at least one share outstanding, so `V / S` stays
defined. The launcher keeps its seed shares for this.

## Transactions

### Launch

| | |
|---|---|
| Inputs | The launcher's `seed` UTxO and funding. |
| Mint | `+1 "pool"`, `+d0 "share"` under `share(seed)`. |
| Outputs | Pool UTxO at the pool address: the NFT, `d0` of the pool asset, datum `{ shares: d0, outside: 0 }`. `d0` shares to the launcher. |
| After | Set `pool_address` in Settings (propose → apply). |

### Deposit

| | |
|---|---|
| Inputs | Pool UTxO (`Deposit`), any payouts to collect, the investor's funds. |
| Reference inputs | Settings. |
| Mint | `+m "share"`. |
| Outputs | Continuing pool UTxO with `d` more pool asset and `shares + m`. `m` shares to the investor. |

### Redeem

| | |
|---|---|
| Inputs | Pool UTxO (`Redeem`), any payouts to collect, the investor's shares. |
| Reference inputs | Settings. |
| Mint | `-m "share"`. |
| Outputs | Continuing pool UTxO with `p` less pool asset and `shares - m`. `p` to the investor. |

### Collect

| | |
|---|---|
| Inputs | Pool UTxO (`Collect`) and one or more payouts at the pool address. |
| Reference inputs | Settings. |
| Outputs | Continuing pool UTxO holding the sum. |

Anyone can collect. It never hurts holders, since it only adds to `B`.

### Rebalance

| | |
|---|---|
| Inputs | Pool UTxO (`Rebalance { outside }`), any payouts, and, when bringing money back, the relayer's funds. |
| Reference inputs | Settings. |
| Signers | The relayer. |
| Outputs | Continuing pool UTxO with the new `outside`. When sending money out, `w` of the pool asset to the relayer. |

Used for three things: sending money out to fund Base (`w > 0`, `outside`
rises by at most `w`), bringing it back (`w < 0`, `outside` falls), and
reporting what the relayer spent on orders (`w = 0`, `outside` falls).

## Invariants

| ID | Invariant | Test |
|---|---|---|
| INV-P1 | Exactly one pool NFT ever exists, and it stays in the pool UTxO. | `inv_p1_single_pool_nft` |
| INV-P2 | Shares are minted or burned only when the pool UTxO is spent, and `shares` in the datum always equals the total minted minus the total burned. | `inv_p2_shares_track_supply` |
| INV-P3 | A deposit mints exactly `floor(d * S / V)` shares, never more. | `inv_p3_deposit_mints_fair_shares` |
| INV-P4 | A redemption pays at most `floor(m * V / S)`, only from the Cardano balance. | `inv_p4_redeem_pays_at_most_fair_value` |
| INV-P5 | Deposits and redemptions never lower the value per share `V / S`. | `inv_p5_rounding_favors_pool` |
| INV-P6 | Collecting payouts raises `V` without minting, so fees raise the value per share. | `inv_p6_fees_raise_share_value` |
| INV-P7 | `0 <= outside <= outside_cap`, and a Rebalance can raise `outside` only by what leaves the pool in the same transaction. | `inv_p7_outside_balance_capped` |
| INV-P8 | Only the relayer can Rebalance. | `inv_p8_rebalance_requires_relayer` |
| INV-P9 | A payout at the pool address can be spent only together with the pool UTxO, and its pool asset ends in the continuing pool output (or is accounted for as `p` or `w`). | `inv_p9_payouts_only_into_pool` |
| INV-P10 | No deposit is accepted when `V == 0`, and a redemption can't burn the last share. | `inv_p10_no_division_by_zero` |

## Trust assumptions

- **The relayer's outside balance is trusted.** The pool can't see Base. The
  relayer could take `w` out and never fund Base, or report less than it
  holds. The rule `O' <= O + w` stops it from inflating the share price, and
  `outside_cap` bounds how much it can hold at once. Proving the Base
  balance on-chain is future work.
- **Value lags reality.** Between the relayer paying an order and reporting
  it, `O` is too high. Between a release and its collection, `B` is too low.
  Someone who sees both can time a deposit or redemption against the stale
  value. The relayer reports and collects together in one Rebalance to keep
  the gap short. The caps bound the size of the gap.
- **The launch is trusted.** The `share` policy can't check that the NFT went
  to the pool address. Off-chain code and the dashboard check the pool UTxO's
  address and datum before anyone deposits.
- **Inflation of a young pool.** A large donation to a pool with few shares
  makes a later deposit round to few or zero shares. A zero-share deposit
  fails (`m > 0`). Rounding always costs a depositor less than one share's
  value, and a large seed deposit `d0` keeps one share's value small. The
  donation itself goes to the existing holders, so the attacker pays for it.
- **One pool UTxO means contention.** Deposits, redemptions and rebalances
  queue on it. Settlement payouts don't, because they land as separate
  UTxOs.

## Out of scope

- Several pool assets, or converting between ADA and the stablecoin
  on-chain.
- Withdrawal queues or limits on redemptions.
- Burning the pool NFT or winding the pool down.
- Fees on deposits or redemptions.

## Implementation

- Validators: `on-chain/validators/pool.ak` (`pool`) and
  `on-chain/validators/share.ak` (`share`) (Aiken).
- Transactions: `off-chain/` (MeshJS), B-04 (#20).
- Compiled validators: `blueprint/plutus.json`, titles `pool.pool.spend`
  and `share.share.mint`.
