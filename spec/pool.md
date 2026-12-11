# Liquidity pool and share token

The pool fronts the money the relayer spends outside Cardano. Investors deposit
ADA and get **shares**. The pool earns its fee on every order the settlement
contract releases (see [`settlement.md`](settlement.md)). Fees raise the value
of each share without minting new ones, so a share is redeemed for more than it
cost.

The pool also **holds Cauce's fees** until they are paid to the treasury
(decision D2). A released order arrives whole, Cauce's 1% included, and its
payout tag says how much of it is Cauce's. The pool records that amount as
`cauce_owed`, keeps it out of the shares' value, and pays it to the treasury
in batches. Paying 1% as its own output on every order would fall below the
ledger's minimum UTxO.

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
| Investor | Deposits ADA for shares, and redeems shares for ADA. |
| Relayer | Moves money between the pool and its Base balance, reports the outside balance, and collects payouts into the pool, all through `Rebalance`. **Trusted** (see [Trust assumptions](#trust-assumptions)). |
| Settlement contract | Pays whole released orders into the pool address (price, pool fee and Cauce fee), pays tabs whose payee is the pool (claim), and pays tabs' accrued Cauce fees at close. |
| Cauce | Receives its accrued fees at `treasury`. |
| Anyone | May pay Cauce's accrued fees to the treasury once they reach `min_treasury_payout`. |

## Assets

- **ADA only** (decision D1, #6). Balances, deposits, redemptions and fees
  are lovelace. "Amount" below means lovelace.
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
| `relayer` | `VerificationKeyHash` | The relayer's key hash. Must sign `Rebalance`. |
| `treasury` | `Address` | Cauce's treasury. The only place `cauce_owed` can go. |

Constants: `min_treasury_payout = 10_000_000` (10 ADA) and
`pool_min_ada = 2_000_000` (2 ADA, the pool UTxO's own minimum, never owed to
Cauce).

`pool` depends on `share`'s hash and not the other way around, and
`settlement` takes the pool's address as a parameter, so there is no cycle.
Build order: `share`, `pool`, `settlement`.

From Settings `current` (`CauceSettings`), the pool reads only `outside_cap`,
the same way and with the same checks as the settlement contract. Only a
`Rebalance` that **raises** the outside balance needs it. Every other
operation, including bringing money back from Base and collecting payouts,
works without Settings, so a broken Settings UTxO can't trap investors'
money.

## Datum

The pool UTxO's inline datum. The validator declares its datum as `Data`,
because payouts at the same address carry other datums, and decodes the pool
UTxO's datum as `PoolDatum` itself:

```aiken
type PoolDatum {
  shares: Int,     // total shares in circulation, > 0 after launch
  outside: Int,    // recorded outside-Cardano balance, in lovelace, >= 0, capped by outside_cap when raised
  cauce_owed: Int, // Cauce fees held for the treasury, in lovelace, >= 0
}
```

**Payouts.** UTxOs at the pool address **without** the pool NFT are payouts
waiting to be collected: released orders, tab claims, tab fees at close,
donations. "At the pool address" means the payment credential is the `pool`
script hash, whatever the stake credential: that is what the ledger runs the
pool validator for. Spending a payout is allowed only in a transaction that
also spends the pool UTxO **with `Rebalance`**, so only the relayer collects.

Why only the relayer: a released order is money the relayer already spent on
Base, still counted in `O`. If anyone could collect it, they could redeem in
the same transaction with that money counted twice (once in `B`, once in `O`)
and take more than their share. The relayer collects payouts and lowers `O`
by what it spent in the same `Rebalance`, so `V` never counts it twice.

A payout's datum decides how much of it is Cauce's:

- If it is an inline datum that decodes as settlement's
  `Payout { ref, cauce_fee }`, then `cauce_fee` of it is Cauce's. The
  transaction fails unless `0 <= cauce_fee <= ` the payout's lovelace (the
  relayer simply leaves such a payout out).
- Otherwise (no datum, or another shape) all of it is the shareholders': a
  donation. This includes a settlement payout whose datum is malformed and
  doesn't decode as `Payout`: Cauce loses that fee, the investors never do.

Anyone can send a payout with a made-up `cauce_fee`. That only gives Cauce the
sender's own money, never the shareholders', because `cauce_fee` can't exceed
the payout it sits in.

## Redeemer

```aiken
type PoolRedeemer {
  Deposit
  Redeem
  Rebalance { outside: Int }
  PayTreasury
}
```

Payouts are spent with any `PoolRedeemer` value (off-chain builders use
`Rebalance { outside }` with the same `outside` as the pool UTxO's). Their
rule ignores which one and only asks that the pool UTxO is spent with
`Rebalance`.

## Share math

For a transaction that spends the pool UTxO:

- `B_in`: the lovelace across **every** input at the pool address (the pool
  UTxO, plus any payouts a `Rebalance` collects).
- `S`, `O`, `C`: `shares`, `outside` and `cauce_owed` from the input datum.
- `F = C + ` the sum of `cauce_fee` over the payouts collected in this
  transaction (none outside `Rebalance`): what Cauce is owed once they are
  in.
- `V = B_in + O - F`: the pool's value, which belongs to the shareholders.
- `B_out`, `S'`, `O'`, `C'`: the lovelace, `shares`, `outside` and
  `cauce_owed` of the continuing pool output.

| Operation | Moves | Rule |
|---|---|---|
| Deposit `d = B_out - B_in > 0` | mints `m` shares | `m = floor(d * S / V)`, `m > 0`, `V > 0`, `S' = S + m`, `O' = O`, `C' = F` |
| Redeem `m > 0` shares | burns `m`, pays `p = B_in - B_out` | `p <= floor(m * V / S)`, `S' = S - m > 0`, `O' = O`, `C' = F` |
| Rebalance | `w = B_in - B_out` leaves (or `-w` enters) | `S' = S`, `0 <= O' <= outside_cap`, `C' = F`; if `w > 0`, `O' = O + w` and no payouts collected; if `w <= 0`, `O' <= O` |
| PayTreasury | `t = B_in - B_out` to the treasury | `t = F >= min_treasury_payout`, `C' = 0`, `S' = S`, `O' = O` |

**Cauce's money stays on Cardano.** In every operation
`B_out >= C' + pool_min_ada`: what Cauce is owed is always backed by lovelace
in the pool UTxO, on top of the UTxO's own minimum, so a sweep can always
leave a valid pool UTxO behind. A redemption or a rebalance can't spend it,
and only `PayTreasury` lowers `C`.

**Rounding favors the pool.** Both directions round down: a depositor gets at
most their fair number of shares, and a redeemer at most their fair amount.
So `V / S` never decreases through a deposit or a redemption:

- Deposit: `m <= d*S/V`, so `(V + d) / (S + m) >= (V + d) / (S + d*S/V) = V / S`.
- Redeem: `p <= m*V/S`, so `(V - p) / (S - m) >= (V - m*V/S) / (S - m) = V / S`.

The rounding loss stays in the pool for the remaining holders.

**Fees accrue as value, not shares.** A release pays the whole order to the
pool address: `price + pool_fee + cauce_fee` (and any overpayment and the
order's min-ADA), tagged with `cauce_fee`. The relayer had already spent
`price` outside Cardano, so once it reports that spending (Rebalance lowers
`O` by `price`) and the payout is collected (`B` rises by the whole order, `F`
by `cauce_fee`), `V` has grown by `pool_fee` (plus any overpayment) with `S`
unchanged. Every share is worth more, and Cauce's fee never was.

**Fees go to the treasury in batches.** `PayTreasury` pays all of `C` at
once, and only when `C >= min_treasury_payout` (10 ADA). The threshold keeps
the treasury output well above the ledger's minimum UTxO, and stops anyone
from tying up the pool UTxO with tiny sweeps. A sweep spends the pool UTxO,
so it queues with deposits (#11 measured one accepted write per block); at
1% per order that is one sweep per 1,000 ADA of orders.

**The outside balance is bounded twice.** Every `Rebalance` that raises the
outside balance checks `O' <= outside_cap` against the Settings in force.
(If Settings later lowers the cap below the recorded `O`, nothing forces `O`
down: the pool stays above the new cap until inbound rebalances bring it
under, and until then no money can be sent out.) And money that leaves the
pool must be recorded in full: when `w > 0`, `O' = O + w` exactly, so a `Rebalance` that sends money out can't also write
the outside balance down. A single transaction can therefore move out at most
`outside_cap - O`. Write-downs (reporting money spent on orders, or lost on
Base) happen only in a `Rebalance` where nothing leaves (`w <= 0`). A report
can lower `V` but never raise it.

**Redemptions are paid on Cardano only.** `p` comes out of `B_in` and the
continuing output must still exist. If most of the value is outside, a
redemption waits until the relayer brings money back (Rebalance with `w < 0`).

**A pool with `V <= 0`** accepts no deposits: they would divide by zero, and
the shares in circulation would claim the depositor's money. In practice rule
5 keeps `B >= C + pool_min_ada` in every pool UTxO the validators produce, so
`V >= pool_min_ada > 0` even when everything outside is written down; the
check is defense in depth against a malformed pool UTxO.

## Validator rules

### `share` (minting policy)

Let `pool_minted` and `share_minted` be the quantities of `"pool"` and
`"share"` minted under this policy in the transaction, and nothing else may be
minted under it.

| Case | Must hold |
|---|---|
| Launch (`pool_minted == 1`) | `seed` is spent. `share_minted = d0 >= pool_min_ada`. There is exactly one output holding the pool NFT. Its inline datum is `PoolDatum { shares: d0, outside: 0, cauce_owed: 0 }`, and its value is exactly `d0` or more lovelace plus the pool NFT, nothing else (rule 3 from the start). |
| Shares only (`pool_minted == 0`, `share_minted != 0`) | An input holding the pool NFT is spent. The pool validator then checks the amount. |
| Anything else | Fails. The pool NFT is never burned in the MVP. |

The policy doesn't know the pool address (that would be a cycle). The launcher
sends the NFT to the pool address, and off-chain code checks it before anyone
deposits (see [Trust assumptions](#trust-assumptions)).

Redeemer: ignored (any `Data`). The case is read from the mint field.

### `pool` (spending validator)

**Payout input** (no pool NFT in it): passes if and only if an input holding
the pool NFT is spent in the same transaction. That the pool UTxO is spent
with `Rebalance` is enforced on the pool UTxO's side: `Deposit`, `Redeem` and
`PayTreasury` each fail when any other input sits at the pool address.

**Pool UTxO** (holds the pool NFT), for every redeemer:

1. Exactly one input holds the pool NFT (this one).
2. Exactly one output holds the pool NFT: the continuing output. It has the
   same address as the input, stake credential included, and an inline
   `PoolDatum`.
3. The continuing output's value is exactly lovelace plus the one pool NFT.
   No shares and no other tokens: nobody can bloat the pool UTxO. Tokens that
   arrive on payouts leave with the relayer's change in the same
   `Rebalance`.
4. Every payout input's `cauce_fee`, if it has one, is between 0 and its
   lovelace.
5. `C' >= 0` and `B_out >= C' + pool_min_ada`.

Then, per redeemer, using the [share math](#share-math):

| Redeemer | Must hold |
|---|---|
| `Deposit` | No payout inputs. `V > 0`. `d > 0`. Exactly `m = floor(d * S / V) > 0` `"share"` minted. `S' = S + m`, `O' = O`, `C' = F`. |
| `Redeem` | No payout inputs. Exactly `-m` `"share"` minted, `m > 0`. `S' = S - m > 0`. `p <= floor(m * V / S)`. `O' = O`, `C' = F`. |
| `Rebalance { outside }` | `relayer` signed the transaction. Settings read only if `outside > O`. Nothing minted under `share_policy`. `O' = outside`, `0 <= outside`, and `outside <= outside_cap` whenever `outside > O`. With `w = B_in - B_out`: if `w > 0`, `outside = O + w` and there are no payout inputs; if `w <= 0`, `outside <= O`. `S' = S`, `C' = F`. |
| `PayTreasury` | No payout inputs. Nothing minted under `share_policy`. `t = B_in - B_out = C >= min_treasury_payout`. An output to `treasury` (the full address, stake credential included) with at least `t` lovelace and an inline datum equal to the spent pool UTxO's own `OutputReference`. `C' = 0`, `S' = S`, `O' = O`. |

`S' > 0` on Redeem keeps at least one share outstanding, so `V / S` stays
defined. The launcher keeps its seed shares for this.

## Transactions

### Launch

| | |
|---|---|
| Inputs | The launcher's `seed` UTxO and funding. |
| Mint | `+1 "pool"`, `+d0 "share"` under `share(seed)`. |
| Outputs | Pool UTxO at the pool address: the NFT, `d0` lovelace, datum `{ shares: d0, outside: 0, cauce_owed: 0 }`. `d0` shares to the launcher. |
| After | Build `settlement` with this pool's address as its `pool_address` parameter. |

### Deposit

| | |
|---|---|
| Inputs | Pool UTxO (`Deposit`), the investor's funds. |
| Mint | `+m "share"`. |
| Outputs | Continuing pool UTxO with `d` more lovelace and `shares + m`. `m` shares to the investor. |

### Redeem

| | |
|---|---|
| Inputs | Pool UTxO (`Redeem`), the investor's shares. |
| Mint | `-m "share"`. |
| Outputs | Continuing pool UTxO with `p` less lovelace and `shares - m`. `p` to the investor. |

### Rebalance

| | |
|---|---|
| Inputs | Pool UTxO (`Rebalance { outside }`), any payouts, and, when bringing money back, the relayer's funds. |
| Reference inputs | Settings, only when `outside` rises. |
| Signers | The relayer. |
| Outputs | Continuing pool UTxO with the new `outside`. When sending money out, `w` lovelace to the relayer. |

Two kinds, never mixed in one transaction:

- **Inbound** (`w <= 0`): bring money back from Base (`outside` falls),
  report what the relayer spent on orders or lost (`outside` falls), and
  collect payouts (`B_in` grows, and so does `F`). The relayer collects each
  released order in the same `Rebalance` that reports its price as spent, so
  `V` never counts that order twice.
- **Outbound** (`w > 0`): send money out to fund Base. `outside` rises by
  exactly `w`, and no payouts are collected. Otherwise a collected order's
  price would sit in both `B` and `O` until the next inbound rebalance.

A funding cycle is therefore inbound first, then outbound: two writes to the
pool UTxO. The validator doesn't check where the `w` lovelace goes when money
leaves: the relayer is trusted with it (see
[Trust assumptions](#trust-assumptions)), and `outside` records all of it.

Tokens that arrive on payouts can't stay in the pool UTxO (rule 3). They
leave in the relayer's change in the inbound rebalance, and the relayer's own
inputs pay that change output's min-ADA, so `w` isn't pushed above 0.

### PayTreasury

| | |
|---|---|
| Inputs | Pool UTxO (`PayTreasury`). |
| Outputs | Continuing pool UTxO with `cauce_owed` less lovelace and `cauce_owed = 0`. `cauce_owed` lovelace to `treasury`, with the pool UTxO's `OutputReference` as its inline datum. |

Anyone can submit it: the money can only go to the treasury.

**The treasury output is tagged** with the pool UTxO it sweeps. Without the
tag, two pools paying the same treasury (a relaunch, or a second pool) could
be swept in one transaction with a single output of the larger amount, and
the sender would keep the smaller one. Each pool UTxO has its own output
reference, so one output can satisfy only one sweep. The tag is the bare
`OutputReference`, not settlement's `Payout { ref, cauce_fee }`: the treasury
is a key address that reads nothing, and a `cauce_fee` there would mean
nothing.

## Invariants

| ID | Invariant | Test |
|---|---|---|
| INV-P1 | Exactly one pool NFT ever exists, and it stays in the pool UTxO. | `inv_p1_single_pool_nft` |
| INV-P2 | Shares are minted or burned only when the pool UTxO is spent, and `shares` in the datum always equals the total minted minus the total burned. | `inv_p2_shares_track_supply` |
| INV-P3 | A deposit mints exactly `floor(d * S / V)` shares, never more. | `inv_p3_deposit_mints_fair_shares` |
| INV-P4 | A redemption pays at most `floor(m * V / S)`, only from the Cardano balance. | `inv_p4_redeem_pays_at_most_fair_value` |
| INV-P5 | Deposits and redemptions never lower the value per share `V / S`. | `inv_p5_rounding_favors_pool` |
| INV-P6 | A `Rebalance` that collects a released order and reports its price raises `V` by the pool fee without minting, so fees raise the value per share. | `inv_p6_fees_raise_share_value` |
| INV-P7 | `0 <= outside`, and a Rebalance that raises it keeps it `<= outside_cap`. A Rebalance that sends money out raises `outside` by exactly that amount and can neither write it down nor collect payouts in the same transaction; one that sends nothing out can't raise it. | `inv_p7_outside_balance_capped` |
| INV-P8 | Only the relayer can Rebalance. | `inv_p8_rebalance_requires_relayer` |
| INV-P9 | A payout at the pool address (any stake credential) can be spent only together with the pool UTxO under `Rebalance`. With `Deposit`, `Redeem` or `PayTreasury`, or without the pool UTxO, it fails. | `inv_p9_payouts_only_through_rebalance` |
| INV-P10 | No deposit is accepted when `V <= 0`, and a redemption can't burn the last share. | `inv_p10_no_division_by_zero` |
| INV-P11 | Cauce's fees are not part of `V`: collecting a payout raises `cauce_owed` by exactly its `cauce_fee` and the shares' value by the rest. A `cauce_fee` above the payout's lovelace, or negative, fails. | `inv_p11_cauce_fees_held_apart` |
| INV-P12 | `B_out >= cauce_owed' + pool_min_ada` in every operation: no redemption or rebalance spends Cauce's money or the pool UTxO's own minimum. | `inv_p12_cauce_owed_always_backed` |
| INV-P13 | `PayTreasury` pays only to `treasury`, exactly `cauce_owed`, only when it is at least `min_treasury_payout`, and through an output tagged with the swept pool UTxO's reference, so one output can't pay two sweeps. | `inv_p13_treasury_paid_only_what_is_owed` |
| INV-P14 | A `Rebalance` that doesn't raise `outside` works without the Settings reference input. One that raises it fails without it. | `inv_p14_settings_only_to_raise_outside` |
| INV-P15 | The continuing pool output holds exactly lovelace and the pool NFT. Any other token in it fails. | `inv_p15_pool_utxo_holds_only_ada_and_nft` |

INV-P3, INV-P4 and INV-P5 also get **property tests** (Aiken `test` with
fuzzed `S`, `V`, `d`, `m`): for random inputs, the rounding never mints more
than the fair share, never pays more than the fair value, and never lowers
`V / S`.

## Trust assumptions

- **The relayer's outside balance is trusted.** The pool can't see Base. The
  relayer could take `w` out and never fund Base, or report less than it
  holds. Recording every outflow in `outside` stops it from inflating the
  share price, and `outside_cap` bounds how much it can hold at once.
  Proving the Base balance on-chain is future work.
- **The relayer key can drain the pool over several transactions** (accepted
  for the MVP, decision on #49). One transaction can move out at most
  `outside_cap - O`. But the relayer must be able to write the outside
  balance down (an order paid and never released, a loss on Base), so a
  stolen key can alternate "write down" and "send out" until the pool is
  empty. Mitigations: the key stays on the relayer's server only, the
  dashboard alerts on several rebalances in a row or on a write-down without
  collected payouts, and a rate limit on write-downs is future work.
- **Losing the relayer key freezes money.** `relayer` is a parameter with no
  rotation. Without the key, payouts at the pool address and the outside
  balance can never be collected or reported, and redemptions are limited to
  what is in the pool UTxO.
- **The pool's own min-ADA can't be redeemed.** `pool_min_ada` (2 ADA)
  counts in `V` but must stay in the pool UTxO, so the last holders can't
  take out that last 2 ADA's worth. It comes from the launcher's seed.
- **Value lags reality.** Between the relayer paying an order on Base and
  the `Rebalance` that collects its release and reports its price, `V`
  doesn't yet include the order's pool fee (and briefly counts the spent
  price in `O`). Someone watching can time a deposit or redemption against
  that stale value. Because only the relayer collects, nobody can count a
  released order twice; what remains is about the pool fee of each
  uncollected order, and the relayer keeps the gap short by rebalancing
  often. The caps bound it.
- **The launch is trusted.** The `share` policy can't check that the NFT went
  to the pool address. Off-chain code and the dashboard check the pool UTxO's
  address and datum before anyone deposits.
- **Inflation of a young pool.** A large donation to a pool with few shares
  makes a later deposit round to few or zero shares. A zero-share deposit
  fails (`m > 0`). Rounding always costs a depositor less than one share's
  value, and a large seed deposit `d0` keeps one share's value small. The
  donation itself goes to the existing holders, so the attacker pays for it.
- **One pool UTxO means contention.** Deposits, redemptions, rebalances and
  treasury sweeps queue on it (#11: of five deposits against the same pool
  UTxO, one landed per block and the rest retried). Settlement payouts don't,
  because they land as separate UTxOs, and fees accrue in them until the
  relayer's next `Rebalance`.
- **Uncollected payouts are invisible.** Until the relayer collects them,
  released orders don't count in `V`. If the relayer stops, payouts wait at
  the pool address; nobody else can move them.
- **Currency risk is not tracked, and only losses can be reported.**
  `outside` is recorded in lovelace, but the relayer holds USDC on Base. When
  ADA/USD moves, the true value of the outside balance moves with it and
  `V` doesn't. The relayer can write `outside` down (a loss) but never up:
  `outside` rises only by lovelace that leaves the pool, which is what bounds
  the drain risk above. So a gain (ADA falls against USD) counts only once
  the relayer brings the money back; until then shares are priced low, and a
  depositor buys them cheap from existing holders. A mistaken write-down
  can't be undone either. `outside_cap` bounds the exposure. In the demo the
  Base balance is faucet USDC and the bookkeeping is nominal.
- **Deposits can still be spammed.** Any deposit that mints at least one
  share is valid, so someone paying transaction fees can keep the pool UTxO
  busy. It costs them a fee per block and gains them nothing.

## Out of scope

- Assets other than ADA (D1), or converting between ADA and a stablecoin
  on-chain.
- Withdrawal queues or limits on redemptions.
- Burning the pool NFT or winding the pool down.
- Fees on deposits or redemptions.

## Implementation

- Validators: `on-chain/validators/pool.ak` (`pool`) and
  `on-chain/validators/share.ak` (`share`) (Aiken), thin wrappers over
  `on-chain/lib/cauce/pool.ak`, `on-chain/lib/cauce/share_policy.ak` and
  the share math in `on-chain/lib/cauce/share_math.ak`.
- Tests: `on-chain/lib/cauce/pool_test.ak` (INV-P1 … INV-P15 and the rules),
  `share_policy_test.ak` (the `share` policy) and `share_math_test.ak`
  (property tests for INV-P3, INV-P4, INV-P5, using `aiken-lang/fuzz`
  v2.2.0, a test-only dependency).
- Transactions: `off-chain/` (MeshJS), B-04 (#20). `off-chain/src/pool.ts`
  builds the scripts in order (`share`, `pool`, then `settlement`), reads
  and checks the pool UTxO, and builds launch, deposit, redeem, rebalance
  and pay treasury. `off-chain/src/cauce-deploy.ts` submits them.
- Compiled validators: `blueprint/plutus.json`, titles `pool.pool.spend`
  and `share.share.mint`.
