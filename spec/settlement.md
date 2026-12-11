# Settlement contract

One spending validator, `settlement`, that settles what an agent buys through
Cauce. It has two modes, picked by the datum:

- **Conditional payment** (`Order`). The buyer locks ADA for one purchase that
  the relayer pays outside Cardano (an x402 API on Base). After the relayer
  reports the payment, the whole order goes to the pool: the price it already
  paid outside, its fee and Cauce's fee, which the pool holds apart for Cauce
  (see [`pool.md`](pool.md)). If no report arrives before the deadline, or the
  relayer cancels the order, the buyer gets everything back.
- **Prepaid tab** (`Tab`). The owner prepays a balance for one payee (an API
  provider, or the pool when the payee is the relayer). The agent signs
  off-chain vouchers for a growing cumulative amount. The payee claims the
  difference since the last claim: 99% goes to the payee and 1% is Cauce's
  fee. When the payee is the pool, the fee travels in the same payout. When
  it is a provider, the fee stays in the tab and moves to the pool when the
  tab closes. After expiry, the owner recovers what was not claimed.

The same script also mints Cauce's **loyalty points** (#30): a buyer earns
points on each released order and can spend them on a later order to pay less
of Cauce's fee (see [Points](#points)).

Fees and caps come from the protocol's **Settings instance** (see
[Settings](#settings)). The relayer's key and the pool's address are validator
parameters.

## Actors

| Actor | Role |
|---|---|
| Buyer | Locks an `Order`. Usually funded from the agent's mandate wallet. Gets the refund, so it must be a **key address** (see [Trust assumptions](#trust-assumptions)). Earns points on a release, and may put points in an order to pay less of Cauce's fee. |
| Owner | Opens and funds a `Tab`. Gets the unclaimed balance back, so it must be a key address too. |
| Agent | Holds the ed25519 key named in a tab. Signs vouchers off-chain. Never needs to submit a transaction. |
| Payee | Receives tab payouts: an API provider (a key address), or the pool for tabs paid to the relayer. |
| Relayer | Pays orders on Base, releases them, and may cancel them. **Trusted** (see [Trust assumptions](#trust-assumptions)). |
| Pool | Receives every released order, the Cauce fee of each claim on a tab paid to the pool, and provider tabs' accrued Cauce fees at close. Holds Cauce's share apart and pays it to the treasury in batches (see [`pool.md`](pool.md)). |
| Anyone | May submit refunds after the deadline, claims and closes. Every payout goes to an address fixed by the datum or by a parameter, so the submitter can't redirect funds. |

## Assets

- **ADA only.** Everything in this contract is priced and paid in lovelace
  (decision D1, evidence in #6: the smart wallet can only cap lovelace).
  "Amount" below always means lovelace. Other assets that end up in a UTxO
  travel with its value but are never counted.
- **Points.** The script mints one token, asset name `"points"` (hex
  `706f696e7473`) under its own hash as policy id: the settlement script hash
  is also the points policy (an Aiken multivalidator, a `spend` and a `mint`
  handler in one script). Points are fungible and carry no ADA value of their
  own. See [Points](#points).

## Parameters

| Parameter | Type | Meaning |
|---|---|---|
| `settings_policy` | `PolicyId` | Policy id (= script hash) of our Settings instance. Its NFT identifies the Settings UTxO. |
| `relayer` | `VerificationKeyHash` | The relayer's key hash (28 bytes). Must sign `Release` and `Cancel`. |
| `pool_address` | `Address` | The pool script address (see [`pool.md`](pool.md)). Releases and tab fees are paid there. |

Changing any of them means a new settlement address. The pool doesn't depend
on settlement, so there is no cycle: build `share`, then `pool`, then
`settlement` with the pool's address.

## Settings

The Settings instance is the ContractsLibrary `settings` contract
(`@contracts-library/meshjs` 0.2.0, Aiken library
`input-output-hk/contracts-library-aiken` v0.2.0). It is **our own instance**,
separate from the one that holds the mandate wallet's signer configuration
(#12: a different seed UTxO gives a different policy, and a datum the wallet
can't read would halt it). Its UTxO holds one NFT with policy
`settings_policy` and asset name `"settings"` (hex `73657474696e6773`), and an
inline `SettingsDatum { current, next, next_apply }`. Our validators read
**only `current`**, which must decode as:

```aiken
type CauceSettings {
  pool_fee_bps: Int,    // fee to the pool on each order, in basis points. 100 = 1%
  cauce_fee_bps: Int,   // fee to Cauce on each order and each tab claim. 100 = 1%
  max_order_price: Int, // cap on an order's price, in lovelace
  outside_cap: Int,     // cap on the pool's outside-Cardano balance, in lovelace (see pool.md)
}
```

Settings holds fees and caps only (decision D4). Keys and addresses are
parameters: they change rarely, and a wrong one should not be one Settings
update away.

Launch values for the demo (#12): `pool_fee_bps = 100`, `cauce_fee_bps = 100`,
`max_order_price = 50_000_000` (50 ADA) and `outside_cap = 1_000_000_000`
(1 000 ADA). As data, `current` is `Constr 0 [100, 100, 50000000,
1000000000]`. The deployer's key is both the proposer and the applier, and
the apply delay is 1 hour. `just -f off-chain/Justfile deploy-settings`
launches an instance with these values and prints its `settings_policy`; the
README lists the deployment.

**How a validator reads Settings.** Settings is a **reference input**, never
spent. The validator looks for the reference inputs whose value holds a
`(settings_policy, "settings")` token. It fails unless there is exactly one,
holding exactly one such token, **at an address whose payment credential is
the script `settings_policy`** (so a token that somehow left the Settings
contract can't publish fees without the apply delay), with an inline datum
that decodes as `SettingsDatum` whose `current` decodes as `CauceSettings`.
It also fails unless `0 <= pool_fee_bps <= max_fee_bps`,
`0 <= cauce_fee_bps <= max_fee_bps`, and both caps are `>= 0`, with the
hard-coded ceiling `max_fee_bps = 300` (3%). Raising a fee above 3% needs a
new version of the contracts, not a Settings update. The Settings contract
itself accepts any `Data`, so these checks live in our validators.

`current` stays in force until an `Apply` transaction moves `next` into it;
our validators never read `next`. Checked against the library source
(`lib/contracts_library/settings/reference.ak` and `mint.ak`): mint and spend
are one multivalidator, the mint sends the NFT to `Script(own_policy)`, so
the Settings UTxO's payment credential is `settings_policy`; the library
also has a `Close` that burns the NFT, after which no Settings exists and
`Release` and `Claim` stop (refunds, cancels and closes keep working). #12
pins this against the v0.2.0 tag.

Only `Release` and `Claim` read Settings. `Refund`, `Cancel` and `Close` don't,
so a broken or missing Settings UTxO can never trap a buyer's or owner's money.

A change to Settings goes through Settings' propose → delay → apply flow. A
change applies to every order or claim validated after it, including orders
locked before it (see [Out of scope](#out-of-scope)). A raised fee or a lower
`max_order_price` can make an order the relayer already paid unreleasable, so
the relayer doesn't pay an order whose release window would cross a pending
`next_apply`.

## Datum

```aiken
type SettlementDatum {
  Order {
    buyer: Address,          // gets the refund. A key address
    order_hash: ByteArray,   // blake2b-256 of the off-chain order (see below), 32 bytes
    price: Int,              // what the relayer pays outside Cardano, in lovelace
    deadline: Int,           // POSIX ms. Release before it, refund after it
  }
  Tab {
    owner: Address,          // gets the unclaimed balance at close. A key address
    agent_vkey: ByteArray,   // ed25519 key that signs vouchers, 32 bytes
    payee: Address,          // gets each claim: 99% for a provider, 100% (fee labeled) for the pool
    tab_id: OutputReference, // stable id signed in every voucher (see Voucher)
    claimed: Int,            // cumulative amount already claimed, starts at 0
    fees: Int,               // Cauce fees accrued by claims, starts at 0
    expiry: Int,             // POSIX ms. Claims before it, close after it
  }
}
```

Every field is fixed-size, so the datum can't grow. In a claim, only
`claimed` and `fees` change.

**`order_hash`** is the blake2b-256 of the canonical JSON of the off-chain
order: the x402 resource URL, the Base recipient, the USD amount and the quote
id. The contract never interprets it. It binds the lock to one quote, so the
relayer pays exactly what the buyer agreed to.

The canonical JSON has exactly four fields: `amountUsd` (a decimal string,
e.g. `"0.001"`), `payTo` (the Base address), `quoteId` and `resource`, keys in
alphabetical order, no whitespace. `off-chain/src/relayer/order.ts`
(`canonicalOrderJson`, `orderHash`) is the one implementation; whoever builds a
lock must register the same order with the relayer first.

**`tab_id`** is the output reference of an input the open transaction spends.
The UTxO's own output reference changes with every claim (the tab continues
into a new output), so it can't be what the agent signs. Spending the input
that `tab_id` names makes the id unique. The open transaction is not
validated on-chain, so nothing stops two tabs from sharing a `tab_id`. If
they do, a voucher for one is valid on the other. Off-chain code must open one
tab per spent input (see [Trust assumptions](#trust-assumptions) and INV-13).

## Payout tag

Every output a settlement transaction pays carries this inline datum:

```aiken
type Payout {
  ref: OutputReference, // the settlement input being spent (own_ref)
  cauce_fee: Int,       // lovelace in this output that belongs to Cauce, 0 if none
}
```

`ref` ties the output to one settlement input, so one output can't satisfy two
obligations. `cauce_fee` tells the pool how much of a payout to hold for
Cauce instead of counting it as the shareholders' value. Only outputs to
`pool_address` carry a non-zero `cauce_fee`.

`tag(o, f)` below means output `o` has the inline datum
`Payout { ref: own_ref, cauce_fee: f }`.

## Redeemer

```aiken
type SettlementRedeemer {
  Release { base_tx_hash: ByteArray } // Order only. Relayer signs the transaction
  Refund                              // Order only. After the deadline, anyone
  Cancel                              // Order only. Relayer signs, any time
  Claim { amount: Int, signature: ByteArray } // Tab only
  Close                               // Tab only. After expiry, anyone
}
```

A redeemer that doesn't match the datum's mode fails. A missing or
non-decoding datum fails.

## Relayer authorization

The relayer authorizes `Release` and `Cancel` by **signing the transaction**:
`relayer` must be in the transaction's required signers. The relayer submits
both transactions anyway (it pays their fee), so this costs nothing extra, and
the ledger checks the signature, which is cheaper than an ed25519 check in the
script and needs no message format.

`base_tx_hash` is in the `Release` redeemer for audit only. The contract checks
it is 32 bytes and nothing else: it can't see Base (see
[Trust assumptions](#trust-assumptions)). Anyone can read it from the chain
and look the payment up on Base.

## Voucher

A voucher is a 64-byte ed25519 signature by `agent_vkey` over:

```aiken
type Voucher {
  script: ScriptHash,      // the settlement script hash: own input's payment credential
  payee: Address,          // the tab's payee
  tab_id: OutputReference, // Constr 0 [tx_id: ByteArray, output_index: Int]
  amount: Int,             // cumulative amount, in lovelace
}
// message = "cauce/voucher/v1" ++ cbor.serialise(voucher)
```

The prefix and `script` are a **domain separator**. The prefix keeps a
voucher from being any other message the agent's key might sign. `script`
keeps it from being valid on another deployment of this contract (another
relayer or pool gives another hash). `tab_id` keeps it to one tab, and
`payee` keeps it to one recipient even if two tabs ever share a `tab_id`.

`cbor.serialise` is Aiken's, the same bytes as the `serialiseData` builtin
(constructor `Constr 0` uses tag 121, and non-empty field lists are
indefinite-length arrays). Off-chain code must produce byte-identical
messages: `voucherMessage` in `off-chain/src/voucher.ts` builds them, and
the test vector in `off-chain/src/voucher.test.ts` (a fixed ed25519 seed,
script hash, payee, `tab_id` and amount, with the exact message bytes and the
signature) is hard-coded in `on-chain/lib/cauce/tab_test.ak` too. The check is
`verify_ed25519_signature(agent_vkey, message, signature)`.

## Points

Constants, fixed in the script (changing them needs a new version):

| Constant | Value | Meaning |
|---|---|---|
| `points_token_name` | `"points"` | The only asset name the policy mints. |
| `lovelace_per_point` | `1_000_000` | A release earns `price / lovelace_per_point` points, rounded down: 1 point per whole ADA of the order's price. |
| `point_discount` | `5_000` | Each point in an order takes 0.005 ADA off Cauce's fee on its release: half of a 1% fee back on what earned it. |

**Earning.** A `Release` may mint, in the same transaction,
`earned(price) = price / lovelace_per_point` points to the order's `buyer`.
Points are minted only alongside a release, so they only exist for purchases
the relayer settled. Whether a release mints them is the relayer's choice:
the points need their own output to the buyer, about 1.2 ADA of minimum UTxO
that the relayer pays and the buyer keeps. The relayer mints them only when
the order's price is at least `POINTS_MIN_PRICE` (off-chain, 10 ADA at
launch) and the order holds no points.

**Spending.** The buyer puts `p` points in the order's value when locking it.
On release:

- `discount = min(p * point_discount, fee(price, cauce_fee_bps))`;
- Cauce's fee becomes `cauce_fee = fee(price, cauce_fee_bps) - discount`, so
  the order must hold `price + pool_fee + cauce_fee` and the tag says
  `cauce_fee`;
- the transaction burns at least `p` points (the mint field's `"points"`
  quantity is `<= -p`), and the pool's output must cover the order's value
  **except** its points.

Only Cauce's fee is discounted. The pool's fee belongs to the shareholders
and never changes. Points above what the fee can absorb are burned for
nothing, so the lock builder puts in at most
`ceil(fee(price, cauce_fee_bps) / point_discount)`. A release that burns
points can't also earn them (the net mint is negative). A refund or a cancel
returns the points to the buyer with the rest of the order.

## Validator rules

Shared notation:

- `own` is the input being validated, `own_ref` its output reference and
  `v_in` the lovelace in it.
- `tab_reserve = 3_000_000` (3 ADA). A tab always keeps at least this much
  of the owner's money, so its UTxO stays above the ledger's minimum and
  `Close` can always pay both the owner and the fee envelope.
- `fee_envelope = 1_500_000` (1.5 ADA). The least lovelace an output carrying
  a `Payout` datum needs to clear the ledger's minimum UTxO, with margin
  (about 1.2 ADA at current parameters).
- "Pays `x`": the output's address has the same **payment credential** as
  `x`. The stake credential must match too unless stated otherwise.
- "Is a key address": the payment credential is a verification key hash.
- `fee(x, bps) = ceil(x * bps / 10_000)`. Fees round **up**, in favor of the
  party being paid the fee.
- "Before `t`": the validity range has a finite upper bound `<= t`. "After
  `t`": the validity range has a finite lower bound `> t`. The two never
  overlap, so at any moment only one of each pair of redeemers can succeed.
  The bound's value is compared regardless of whether the bound is inclusive
  (the ledger sets upper bounds as exclusive), which only makes each check
  stricter by one millisecond.
  A transaction whose range has already expired builds fine and is rejected
  by the ledger at submit (#9), so builders must check the clock.

**Rule S0 (every redeemer).** The transaction spends exactly **one** input
whose payment credential is the `settlement` script, whatever its stake
credential (`own`). This rules out double satisfaction
between two settlement UTxOs, at the cost of one order or one tab per
transaction.

### `Release` (Order)

1. Before `deadline`.
2. `relayer` signed the transaction.
3. `length(base_tx_hash) == 32`.
4. Settings read and checked as above.
5. `0 < price <= max_order_price`.
6. With `p` the `"points"` in `own` under the settlement hash,
   `pool_fee = fee(price, pool_fee_bps)`,
   `discount = min(p * point_discount, fee(price, cauce_fee_bps))` and
   `cauce_fee = fee(price, cauce_fee_bps) - discount`:
   `v_in >= price + pool_fee + cauce_fee`.
7. There is an output to `pool_address`, tagged with exactly
   `tag(o, cauce_fee)`, whose value is at least the whole value of `own`
   without its points.
8. When `p > 0`, the transaction's mint field holds at most `-p` `"points"`
   under the settlement hash: the order's points are burned.

The pool gets everything: the price it already paid outside Cardano, its fee,
Cauce's fee (marked by the tag so the pool holds it apart), any overpayment
and the UTxO's min-ADA. Nothing is paid to the treasury here (decision D2): a
1% output of a small order would be below the ledger's minimum UTxO.

### `Refund` (Order)

1. After `deadline`.
2. There is an output to `buyer`, `tag(o, 0)`, whose value is at least the
   whole value of `own`.

No signature is needed: the funds can only go to `buyer`. The transaction fee
is paid from other inputs.

### `Cancel` (Order)

1. `relayer` signed the transaction.
2. There is an output to `buyer`, `tag(o, 0)`, whose value is at least the
   whole value of `own`.

The relayer cancels an order it won't pay (the purchase failed on Base, the
quote expired), so the buyer doesn't wait for the deadline (decision D3, #22).
No time check: after the deadline `Refund` gives the same result. Like
`Refund`, it can only pay the buyer.

### `mint` (points)

The policy id is the settlement script hash. The redeemer is ignored. Let
`q` be the mint field's quantity under the policy.

1. The mint field holds no asset name under the policy other than
   `"points"`.
2. When `q < 0` (a burn): nothing else. Anyone may burn points they hold.
3. When `q > 0` (earning):
   1. The transaction spends exactly one input whose payment credential is
      the settlement script (Rule S0), with an inline `Order` datum.
   2. Its redeemer is `Release`. The spend handler runs on the same input,
      so every `Release` rule holds too, the relayer's signature included.
   3. `q == price / lovelace_per_point`, which is `> 0`.
   4. There is an output to `buyer` (same payment and stake credential)
      holding at least `q` points.
4. `q == 0` with no asset under the policy means the handler doesn't run.

Nobody but the relayer can earn points, and only `earned(price)` per
released order, once: the order is spent by the release.

### `Claim` (Tab)

1. Before `expiry`.
2. Settings read and checked as above.
3. `payee` is a key address, or is `pool_address`. Any other payee fails, so
   a tab opened with a payee that could never spend its payouts (a script)
   can't be claimed and goes back to the owner at close.
4. `claimed >= 0`, `fees >= 0` and `amount > claimed`. Let
   `delta = amount - claimed` and
   `cauce_fee = fee(delta, cauce_fee_bps)`.
5. `signature` verifies under `agent_vkey` over the voucher message for
   `Voucher { script: own script hash, payee, tab_id, amount }`.
6. **Payee is the pool** (`payee == pool_address`): there is an output to
   `pool_address`, tagged with exactly `tag(o, cauce_fee)`, with at least
   `delta`. Let `out = delta` and `accrued = 0`.
   **Payee is a provider** (any other key address): there is an output to
   `payee`, `tag(o, 0)`, with at least `delta - cauce_fee`. Let
   `out = delta - cauce_fee` and `accrued = cauce_fee`.
7. `v_in - out >= tab_reserve + fees + accrued`. The tab keeps the owner's
   reserve and every fee it owes Cauce.
8. There is exactly one output whose payment credential is the `settlement`
   script, whatever its stake credential (the continuing tab), and it has:
   - the same address as `own`, stake credential included;
   - an inline datum equal to the input datum with only `claimed` set to
     `amount` and `fees` set to `fees + accrued`;
   - a value equal to `own`'s value minus `out` lovelace. No other asset
     leaves.

Either way a claim needs only one payout output (decision D2). With a
provider, Cauce's 1% stays inside the tab, recorded in `fees`. With the pool,
it travels in the pool's payout and the pool holds it apart. The payout still
has to clear the ledger's minimum UTxO, which is why the gateway batches
claims (see [Claim batching](#claim-batching)).

A tab never drains by claims: the continuing output keeps at least
`tab_reserve + fees`. The agent must not sign a cumulative amount the tab
can't cover (#10 notes nothing on-chain stops it from signing one). The payee
checks every voucher before serving: with `v` the tab's lovelace on-chain,
rule 7 holds for either kind of payee exactly when
`amount - claimed <= v - tab_reserve - fees`. It keeps the newest voucher
that passes and stops serving when none does.

Nobody needs to sign the transaction: a voucher is only worth something to the
payee, who is the only one paid.

### `Close` (Tab)

1. After `expiry`.
2. If `claimed < 0`, `fees <= 0` or `fees > v_in - tab_reserve`, there is an output to
   `owner`, `tag(o, 0)`, with at least the whole value of `own`. Such a tab
   was opened malformed (honest claims always leave
   `v_in >= tab_reserve + fees`); it can't be claimed, and this rule returns
   it to the owner instead of locking it.
3. Otherwise, with `envelope = max(fees, fee_envelope)`:
   - there is an output to `pool_address`, tagged with exactly
     `tag(o, fees)`, with at least `envelope`;
   - there is an output to `owner`, `tag(o, 0)`, with at least the whole
     value of `own` minus `envelope` lovelace.

When the fees are smaller than an envelope, the owner's reserve tops the
pool's output up to `fee_envelope`. Cauce gets exactly `fees` (the tag says
so), and the top-up, at most 1.5 ADA, counts for the pool's shareholders.
`tab_reserve` is 3 ADA so the owner's output still clears the minimum after
the top-up.

No Settings read: the fee was fixed when each claim happened.

## Transactions

### Lock (Order)

| | |
|---|---|
| Inputs | The buyer's UTxOs (in the demo, the mandate wallet's). |
| Outputs | One UTxO at `settlement` with an `Order` inline datum and at least `price + fee(price, pool_fee_bps) + fee(price, cauce_fee_bps)` lovelace, or, with `p` points in it, that minus the discount (see [Points](#points)). |
| Validation | None on-chain: nothing is spent from the script. The relayer checks the datum (including that `buyer` is a key address), the value, the quote behind `order_hash` and the deadline before it pays. |

When the buyer pays from the mandate wallet (A-06, #14), the lock is built
from the wallet library's parts plus the inline `Order` datum: the library's
own spend builder pays without a datum (#7). The wallet's allow-list must
contain the settlement address and also the agent's change address, or the
spend fails: the allow-list checks every output, change included (#7). The pre-build check also needed the placeholder change
address an older MeshJS builder used while estimating fees; MeshJS 2.0.1's
`TxBuilder` doesn't (#14). The wallet is one UTxO, so one agent's
purchases go one at a time, and each spend must fit inside one period of the
monthly cap (#14).

The mandate wallet as built (`off-chain/src/mandate-wallet.ts`, #7, #14):

- **Signer.** The wallet's own Settings instance holds
  `WalletConfig { members: [agent key], threshold: 1 }`. The owner (a key) is
  the wallet's admin and that instance's administrator: only the owner can
  change the caps, the destinations or the signer, or close the wallet.
- **Per-purchase cap.** `lovelace_spending_limit`: one spend takes out at most
  `perPurchaseMax` (the script's bound is strict, so it is set to
  `perPurchaseMax + 1`). Demo: 51 ADA, the lock of a 50 ADA order with both
  1% fees.
- **"Monthly" cap.** `lovelace_spending_period_limit`: at most `periodMax`
  per fixed 30-day period of POSIX time. Calendar months can't be expressed.
  Demo: 250 ADA. A lock's validity range sits inside one period, and the
  continuation datum carries the new `{ period, acc_spend }`.
- **Destinations.** `payment_staking_allow_list` on payment credentials: the
  settlement script and the agent's key (its change comes back to it). Any
  stake credential passes. No placeholder address is listed.
- **What a stolen agent key can take: up to the caps.** The list says where
  money may go, not whose it is once there. Whoever holds the agent's key can
  lock an `Order` with `buyer` set to their own address and a deadline a
  second away, then `Refund` it (no signature needed) to themselves, again
  and again within the caps. It can also pay the agent's own address
  directly, but taking that off the list would close nothing. Only the caps
  bound the loss. The wallet library's `recipient_datum_check` could pin the
  `Order` (its `buyer` to the owner), which is pending the owner's decision.
- Caps count lovelace leaving the wallet; the fee is paid by the agent. The
  wallet keeps `WALLET_MIN_LOVELACE` (2 ADA) for its own UTxO; the agent
  can't spend it, the owner gets it back on close.
- Tokens other than the wallet NFT (anyone can deposit them: the wallet has
  no depositor scripts) leave with the next spend, into the agent's change.
- Off-chain, the lock builder also refuses a `buyer` that isn't a key address
  (the wallet included), an amount over either cap or over what the wallet
  can spend, and a window across a period boundary. After a lock lands,
  `lockOrderFromMandate` checks that the wallet holds exactly what it built
  and that the settlement output with its `Order` exists.

### Release (Order)

| | |
|---|---|
| Inputs | The Order UTxO, redeemer `Release { base_tx_hash }`. Fee and collateral inputs from the relayer. |
| Reference inputs | The Settings UTxO. |
| Outputs | The whole order except its points to `pool_address`, `tag(o, cauce_fee)` (discounted when the order holds points). When the relayer grants points: `earned(price)` points to `buyer`, with the minimum ADA from the relayer. |
| Mint | Either `+earned(price)` `"points"` (earning) or `-p` (the order's points burned), never both. Nothing when neither applies. |
| Validity | Upper bound `<= deadline`. |
| Signers | `relayer`. |

### Refund (Order)

| | |
|---|---|
| Inputs | The Order UTxO, redeemer `Refund`. |
| Outputs | The whole value to `buyer`, `tag(o, 0)`. |
| Validity | Lower bound `> deadline`. |

### Cancel (Order)

| | |
|---|---|
| Inputs | The Order UTxO, redeemer `Cancel`. Fee and collateral inputs from the relayer. |
| Outputs | The whole value to `buyer`, `tag(o, 0)`. |
| Signers | `relayer`. |

### Open (Tab)

| | |
|---|---|
| Inputs | The owner's UTxOs, including the one whose reference becomes `tab_id`. |
| Outputs | One UTxO at `settlement` with a `Tab` inline datum (`claimed = 0`, `fees = 0`) and at least `tab_reserve` plus the prepaid balance. |
| Validation | None on-chain. The payee checks the datum before accepting vouchers. The builder refuses an `owner` that isn't a key address and a `payee` that is neither a key address nor `pool_address`. |

### Claim (Tab)

| | |
|---|---|
| Inputs | The Tab UTxO, redeemer `Claim { amount, signature }` with the newest voucher. |
| Reference inputs | The Settings UTxO. |
| Outputs | The payee's payout (`tag(o, 0)` to a provider, `tag(o, cauce_fee)` to the pool). The continuing tab with the new `claimed` and `fees`. |
| Validity | Upper bound `<= expiry`. |

### Close (Tab)

| | |
|---|---|
| Inputs | The Tab UTxO, redeemer `Close`. |
| Outputs | The owner's remainder, `tag(o, 0)`. When `fees > 0`, at least `max(fees, fee_envelope)` to `pool_address`, `tag(o, fees)`. |
| Validity | Lower bound `> expiry`. |

### Claim batching

Not enforced on-chain; it is how the API gateway (#21) avoids outputs below the
ledger's minimum UTxO (#10: a +10 ADA claim with a separate 1% output was
rejected). The gateway keeps the newest voucher that passes its balance check (see
[`Claim`](#claim-tab)) for each tab, and claims:

- when the unclaimed amount reaches **5 ADA** (the payee then gets 4.95 ADA,
  well above the minimum of about 1.2 ADA for a tagged output), or
- one hour before `expiry`, if the unclaimed amount pays the payee at least
  `fee_envelope` (1.5 ADA).

Below that, the gateway keeps serving against the voucher and claims later.
Claims don't touch the pool UTxO, so they don't queue behind deposits.

## Invariants

Each invariant names the Aiken test that must prove it (A-05, #13).

| ID | Invariant | Test |
|---|---|---|
| INV-1 | An order's value leaves only to `pool_address` on a release (its points are burned, INV-21), or to `buyer` on a refund or a cancel. | `inv_1_order_funds_only_to_pool_or_buyer` |
| INV-2 | `Release` needs the `relayer` signature on the transaction and a 32-byte Base tx hash. Another signer, or a hash of another length, fails. | `inv_2_release_requires_relayer` |
| INV-3 | `Release` only before `deadline`, `Refund` only after it. An unbounded range fails both. | `inv_3_release_before_refund_after_deadline` |
| INV-4 | On release, the pool gets the whole order value except its points, tagged with exactly `cauce_fee = fee(price, cauce_fee_bps)` (less the points' discount, INV-20). A lower or higher `cauce_fee` in the tag, or less value, fails. | `inv_4_release_pays_pool_and_tags_cauce_fee` |
| INV-5 | An order above `max_order_price`, or locking less than price plus both fees, can't be released. | `inv_5_release_respects_cap_and_fees` |
| INV-6 | A claim pays only on a voucher signed by `agent_vkey` whose cumulative amount is greater than `claimed`. A replayed or lower voucher, or one signed by another key, fails. | `inv_6_claim_requires_newer_voucher` |
| INV-7 | After a claim the tab still holds `tab_reserve + fees`. A voucher above what the tab can cover fails. | `inv_7_claim_never_exceeds_balance` |
| INV-8 | A claim splits `delta` exactly. To a provider: the payee gets at least `delta - fee(delta, cauce_fee_bps)` and `fees` grows by exactly `fee(delta, cauce_fee_bps)`. To the pool: the pool gets at least `delta`, tagged with exactly that fee, and `fees` is unchanged. | `inv_8_claim_splits_exactly` |
| INV-9 | A continuing tab keeps its address and every datum field except `claimed` and `fees`, and loses exactly the payout in lovelace and nothing else. | `inv_9_tab_continues_unchanged_but_claimed` |
| INV-10 | `Claim` only before `expiry`, `Close` only after it. `Close` pays the owner everything except `max(fees, fee_envelope)` when `fees > 0`, and the pool gets at least that, tagged with exactly `fees`. | `inv_10_claim_before_close_after_expiry` |
| INV-11 | A transaction spends at most one settlement input, and every payout carries the `own_ref` tag, so one output can't satisfy two obligations. | `inv_11_no_double_satisfaction` and `inv_11_two_settlement_inputs_fail` (Rule S0), `inv_11_payout_tag_binds_own_ref` (Order payouts) |
| INV-12 | `Release` and `Claim` read fees and caps from exactly one Settings reference input, at the Settings script address. Without it, with two, at another address, with a malformed datum, or with a fee above `max_fee_bps` (3%), they fail. `Refund`, `Cancel` and `Close` work without it. | `inv_12_settings_required_and_checked` (Release and Claim), `inv_12_refund_and_cancel_work_without_settings`, `inv_12_claim_without_settings_fails`, `inv_12_close_works_without_settings` |
| INV-13 | A voucher is valid only for the settlement script, `tab_id` and `payee` it names, with the domain prefix. The same signature fails on another `tab_id`, another payee, under another script hash, or without the prefix. The test uses a signature made off-chain by the MeshJS builder (a fixed test vector shared with `off-chain/`), so both sides are proven to produce the same bytes. | `inv_13_voucher_bound_to_tab_and_validator` |
| INV-14 | `Cancel` needs the `relayer` signature and pays the whole order to `buyer`. Without the signature it fails, at any time. | `inv_14_cancel_requires_relayer_and_pays_buyer` |
| INV-15 | A missing or non-decoding datum fails, and so does a redeemer of the other mode (`Claim` on an `Order`, `Release` on a `Tab`, and so on). | One `fail` test per case in `validators/settlement.ak`, e.g. `inv_15_refund_on_a_tab_fails` (a failure is an error, so cases can't share one test) |
| INV-16 | A claim to a payee that is neither a key address nor `pool_address` fails. | `inv_16_claim_payee_must_be_key_or_pool` |
| INV-17 | A tab with negative `claimed` or `fees`, or with `fees` above what it holds beyond `tab_reserve`, can't be claimed, and `Close` returns all of it to the owner. | `inv_17_negative_tab_fields_go_to_owner` |
| INV-18 | Points are minted only by a transaction that releases one order, exactly `price / lovelace_per_point` of them, to the order's `buyer`. Minting without a settlement input, with a `Refund` or `Cancel`, on a `Tab`, more or fewer points, to another address, or another asset name, fails. | `inv_18_points_only_on_release_to_buyer` |
| INV-19 | Anyone may burn points. | `inv_19_anyone_burns_points` |
| INV-20 | An order holding `p` points releases with Cauce's fee lowered by exactly `min(p * point_discount, fee(price, cauce_fee_bps))`, never below 0, the pool's fee unchanged. A tag or a lock that doesn't match the discounted fee fails. | `inv_20_points_discount_cauce_fee_only` |
| INV-21 | An order's points are burned on its release: a release that doesn't burn at least `p` points fails, and so does one that also mints. | `inv_21_release_burns_the_orders_points` |

## Trust assumptions

What the MVP does **not** protect, stated so nobody mistakes it for a
guarantee:

- **The relayer's report is trusted.** The contract checks that the relayer
  signed the release and that it names a 32-byte Base tx hash. It does not
  check that the Base transaction exists or paid the right amount to the
  right recipient. A dishonest relayer can release an order without paying.
  What it can't do is hide it: `base_tx_hash` is public in every release, and
  the dashboard links each release to it. Replacing the signature with an
  oracle or a Base light client is future work.
- **The relayer can cancel any order.** A cancel only returns the buyer's own
  money, so the worst a dishonest relayer can do is refuse service.
- **The relayer must stop paying near the deadline.** If the relayer pays on
  Base but the release doesn't land before `deadline`, the buyer can refund
  and the pool absorbs the loss. The relayer only pays orders whose deadline
  leaves enough time to release (B-01 sets the margin).
- **Buyers and owners must be key addresses.** Refunds, cancels and closes pay
  the address in the datum with a `Payout` datum. A smart wallet address
  would receive a UTxO without the wallet's own datum, which it can never
  spend (#14). Locking isn't validated, so the contract can't refuse such an
  order; checking it at refund time would only lock the money forever
  instead. The guard is off-chain: the lock and open builders refuse a script
  `buyer` or `owner`, and the relayer refuses to pay such an order.
- **Opening and locking aren't validated.** A UTxO sent to the script with a
  malformed datum, or an `Order` with too little value, can't be released.
  A malformed one may be locked forever. Off-chain builders are the only
  guard.
- **The payee must claim before `expiry`.** Vouchers not claimed by then are
  lost to the payee, and the owner closes the tab.
- **Small tab fees cost the owner an envelope.** A provider tab that accrued
  less than `fee_envelope` in fees pays the pool a 1.5 ADA envelope at close,
  topped up from the owner's reserve. The owner loses at most 1.5 ADA per tab
  to the pool's shareholders.
- **`tab_id` uniqueness is off-chain.** Opening isn't validated, so two tabs
  can share a `tab_id`, and a voucher for one then pays out on both. The
  open builder takes `tab_id` from an input it spends and creates one tab per
  transaction, and the agent signs vouchers only for tabs it opened. A tab
  someone else funds with our `agent_vkey` only risks that someone's money.
- **`agent_vkey` is a hot key.** Whoever holds it can sign vouchers up to the
  tab's balance. The tab's balance bounds the loss, and the mandate wallet's
  caps (A-06) bound the balance.
- **Tabs must hold only ADA.** Other assets travel with the tab and raise its
  minimum UTxO above `tab_reserve`, so claims could fail at the ledger after
  the payee has served. The payee refuses tabs whose value isn't lovelace
  only, and checks `claimed == fees == 0` on a new tab.
- **The relayer decides who earns points.** It can skip the points on any
  release (it pays their minimum ADA), but it can't mint more than
  `earned(price)` or mint them to anyone but the buyer. The leaderboard counts
  what was minted, so it reflects the relayer's choices too.
- **Points can be bought and sold.** They are ordinary tokens: whoever holds
  them gets the discount. Their worth is capped at `point_discount` each, and
  only against Cauce's fee.
- **Orders from the mandate wallet don't carry points.** The wallet pays
  lovelace only, and other tokens in it leave with the next spend into the
  agent's change (see Lock (Order)). Points earned on those orders go to the
  owner (the order's `buyer`), who can spend them on an order it locks
  itself.
- **The Settings administrator is trusted.** Whoever controls our Settings
  instance can change fees (up to 3% each) and caps after the apply delay.
  A cap lowered after the relayer paid an order makes that order
  unreleasable, and the pool loses its price; the relayer's rule about
  pending changes guards against it.

## Out of scope

- Topping up a tab, or closing it early by agreement.
- Partial release of an order.
- Pinning fees at lock time: an order uses the fees in force when it is
  released. Settings changes go through an apply delay, so the relayer sees
  them coming.
- Several orders or tabs in one transaction (Rule S0).
- Assets other than ADA (D1). A stablecoin needs a new version of the
  contracts.

## Implementation

- Validator: `on-chain/validators/settlement.ak` (Aiken), with the mode logic
  in `on-chain/lib/cauce/order.ak` and `on-chain/lib/cauce/tab.ak`, and the
  Settings read in `on-chain/lib/cauce/settings.ak`. The validator itself
  checks the datum and the redeemer's mode, enforces Rule S0 for every
  redeemer, and reads Settings for `Release` and `Claim` before handing over
  to the mode logic.
- Transactions: `off-chain/` (MeshJS), B-04 (#20). The parts are built in
  `off-chain/src/settlement.ts` (lock, release, refund, cancel, open, claim,
  close, and reading orders and tabs) and submitted by
  `off-chain/src/cauce-deploy.ts`. Vouchers are signed by
  `off-chain/src/voucher-sign.ts`. The lock from the mandate wallet is in
  `off-chain/src/mandate-wallet.ts`.
- Compiled validator: `blueprint/plutus.json`, titles
  `settlement.settlement.spend` and `settlement.settlement.mint` (one script,
  one hash). The points rules are in `on-chain/lib/cauce/points.ak`.
