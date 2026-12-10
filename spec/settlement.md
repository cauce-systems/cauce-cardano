# Settlement contract

One spending validator, `settlement`, that settles what an agent buys through
Cauce. It has two modes, picked by the datum:

- **Conditional payment** (`Order`). The buyer locks funds for one purchase
  that the relayer pays outside Cardano (an x402 API on Base). After the relayer
  reports the payment, the funds go to the pool (price plus pool fee) and to
  Cauce (Cauce fee). If no report arrives before the deadline, the buyer gets
  everything back.
- **Prepaid tab** (`Tab`). The owner prepays a balance for one payee (an API
  provider, or the pool when the payee is the relayer). The agent signs
  off-chain vouchers for a growing cumulative amount. The payee claims the
  difference since the last claim, split 99% to the payee and 1% to Cauce.
  After expiry, the owner recovers what was not claimed.

Fees, caps and the addresses that get paid come from the protocol's
**Settings instance** (see [Settings](#settings)), not from constants in the
code.

## Actors

| Actor | Role |
|---|---|
| Buyer | Locks an `Order`. Usually the agent's mandate wallet (a script address). Gets the refund. |
| Owner | Opens and funds a `Tab`. Usually the agent's mandate wallet. Gets the unclaimed balance back. |
| Agent | Holds the ed25519 key named in a tab. Signs vouchers off-chain. Never needs to submit a transaction. |
| Payee | Receives tab payouts: an API provider, or the pool for tabs paid to the relayer. |
| Relayer | Pays orders on Base and signs a report of each payment. **Trusted** (see [Trust assumptions](#trust-assumptions)). |
| Cauce | Receives the Cauce fee at `cauce_treasury`. |
| Anyone | May submit any of the transactions below. Every payout goes to an address fixed by the datum or by Settings, so the submitter can't redirect funds. |

## Assets

- **Pool asset**: the single asset everything in this contract is priced and
  paid in. It is a validator parameter (`pool_asset`), shared with the pool.
  It is either lovelace (`("", "")`) or the demo stablecoin, whichever K-02
  (#6) picks. "Amount" below always means a quantity of the pool asset.
- No tokens are minted by this contract.

## Parameters

| Parameter | Type | Meaning |
|---|---|---|
| `settings_policy` | `PolicyId` | Policy id (= script hash) of our Settings instance. Its NFT identifies the Settings UTxO. |
| `pool_asset` | `(PolicyId, AssetName)` | The pool asset. |

## Settings

The Settings instance is the ContractsLibrary `settings` contract
(`@contracts-library/meshjs` 0.2.0, Aiken library
`input-output-hk/contracts-library-aiken` v0.2.0). Its UTxO holds one NFT with
policy `settings_policy` and asset name `"settings"` (hex `73657474696e6773`),
and an inline `SettingsDatum { current, next, next_apply }`. Our validators
read **only `current`**, which must decode as:

```aiken
type CauceSettings {
  pool_fee_bps: Int,       // fee paid to the pool on each order, in basis points. 100 = 1%
  cauce_fee_bps: Int,      // fee paid to Cauce on each order and each tab claim. 100 = 1%
  cauce_treasury: Address, // where Cauce fees go
  pool_address: Address,   // the pool script address (see pool.md)
  relayer_vkey: ByteArray, // the relayer's ed25519 verification key, 32 bytes
  max_order_price: Int,    // cap on an order's price
  outside_cap: Int,        // cap on the pool's outside-Cardano balance (see pool.md)
}
```

Launch values for the demo: `pool_fee_bps = 100`, `cauce_fee_bps = 100`. The
caps are set at launch and listed in the README with the deployment.

**How a validator reads Settings.** Settings is a **reference input**, never
spent. The validator looks for the reference input whose value holds exactly
one `(settings_policy, "settings")` token, takes its inline datum as a
`SettingsDatum` and decodes `current` as `CauceSettings`. It fails if there is
no such reference input, if there are two, or if `current` doesn't decode. It
also fails unless `0 <= pool_fee_bps`, `0 <= cauce_fee_bps`,
`pool_fee_bps + cauce_fee_bps <= 10_000`, `length(relayer_vkey) == 32` and
both caps are `>= 0`. The Settings contract itself accepts any `Data`, so these
checks live in our validators.

A change to Settings goes through Settings' propose → delay → apply flow. A
change applies to every order or claim validated after it, including orders
locked before it (see [Out of scope](#out-of-scope)).

## Datum

```aiken
type SettlementDatum {
  Order {
    buyer: Address,          // gets the refund
    order_hash: ByteArray,   // blake2b-256 of the off-chain order (see below), 32 bytes
    price: Int,              // what the relayer pays outside Cardano, in pool-asset units
    deadline: Int,           // POSIX ms. Release before it, refund after it
  }
  Tab {
    owner: Address,          // gets the unclaimed balance at expiry
    agent_vkey: ByteArray,   // ed25519 key that signs vouchers, 32 bytes
    payee: Address,          // gets 99% of each claim
    tab_id: OutputReference, // stable id signed in every voucher (see Voucher)
    claimed: Int,            // cumulative amount already claimed, starts at 0
    expiry: Int,             // POSIX ms. Claims before it, close after it
  }
}
```

Every field is fixed-size, so the datum can't grow. In a claim, only
`claimed` changes.

**`order_hash`** is the blake2b-256 of the canonical JSON of the off-chain
order: the x402 resource URL, the Base recipient, the USD amount and the quote
id. The contract never interprets it. It binds the lock to one quote, so the
relayer pays exactly what the buyer agreed to.

**`tab_id`** is the output reference of an input the open transaction spends.
The UTxO's own output reference changes with every claim (the tab continues
into a new output), so it can't be what the agent signs. Spending the input
that `tab_id` names makes the id unique. The open transaction is not
validated on-chain, so nothing stops two tabs from sharing a `tab_id`. If
they do, a voucher for one is valid on the other. Off-chain code must open one
tab per spent input (see [Trust assumptions](#trust-assumptions) and INV-13).

## Redeemer

```aiken
type SettlementRedeemer {
  Release { base_tx_hash: ByteArray, signature: ByteArray } // Order only
  Refund                                                    // Order only
  Claim { amount: Int, signature: ByteArray }               // Tab only
  Close                                                     // Tab only
}
```

A redeemer that doesn't match the datum's mode fails. A missing or
non-decoding datum fails.

## Signed messages

Both messages are the Plutus data CBOR of a record, exactly as Aiken's
`cbor.serialise` produces it (the same bytes as the `serialiseData` builtin:
constructor `Constr 0` uses tag 121, and non-empty field lists are
indefinite-length arrays). Off-chain code must produce byte-identical CBOR,
and the test vectors in `off-chain/` pin it.

**Voucher** (D-12), signed by `agent_vkey`:

```aiken
type Voucher {
  tab_id: OutputReference, // Constr 0 [tx_id: ByteArray, output_index: Int]
  amount: Int,             // cumulative amount, in pool-asset units
}
// message = cbor.serialise(Voucher { tab_id, amount })
```

**Report** (D-13), signed by `relayer_vkey`:

```aiken
type Report {
  order_ref: OutputReference, // the Order UTxO being released
  base_tx_hash: ByteArray,    // the Base transaction that paid the order, 32 bytes
}
// message = cbor.serialise(Report { order_ref, base_tx_hash })
```

Signatures are 64-byte ed25519 signatures checked with
`verify_ed25519_signature(key, message, signature)`.

## Validator rules

Shared notation:

- `own` is the input being validated, `own_ref` its output reference and
  `v_in` the pool-asset quantity in it.
- `reserve` is what a tab keeps for the owner so its UTxO stays above the
  ledger's min-UTxO: `2_000_000` (2 ADA) when the pool asset is lovelace, `0`
  when it is a token (the min-ADA is then lovelace, which a claim never
  moves). A tab's **claimable balance** is `v_in - reserve`.
- `fee(x, bps) = ceil(x * bps / 10_000)`. Fees round **up**, in favor of the
  party being paid the fee.
- `tag(o)` means output `o` has the inline datum `own_ref`. Every payout output
  carries this tag.
- "Before `t`": the validity range has a finite upper bound `<= t`. "After
  `t`": the validity range has a finite lower bound `> t`. The two never
  overlap, so at any moment only one of each pair of redeemers can succeed.

**Rule S0 (every redeemer).** The transaction spends exactly **one** input at
the `settlement` script address (`own`). This rules out double satisfaction
between two settlement UTxOs, at the cost of one order or one tab per
transaction.

### `Release` (Order)

1. Before `deadline`.
2. Settings read and checked as above.
3. `0 < price <= max_order_price`.
4. `length(base_tx_hash) == 32`, and `signature` verifies under `relayer_vkey`
   over `Report { order_ref: own_ref, base_tx_hash }`.
5. With `pool_fee = fee(price, pool_fee_bps)` and
   `cauce_fee = fee(price, cauce_fee_bps)`:
   `v_in >= price + pool_fee + cauce_fee`.
6. If `cauce_fee > 0`, there is an output to `cauce_treasury`, tagged, with at
   least `cauce_fee` of the pool asset.
7. There is an output to `pool_address`, tagged, whose value is at least the
   whole value of `own` minus `cauce_fee` of the pool asset. The pool gets
   everything except Cauce's fee: the price it already paid outside Cardano,
   its fee, any overpayment and the UTxO's min-ADA.

### `Refund` (Order)

1. After `deadline`.
2. There is an output to `buyer`, tagged, whose value is at least the whole
   value of `own`.

No signature is needed: the funds can only go to `buyer`. The transaction fee
is paid from other inputs.

### `Claim` (Tab)

1. Before `expiry`.
2. Settings read and checked as above.
3. `amount > claimed`. Let `delta = amount - claimed`.
4. `delta <= v_in - reserve`.
5. `signature` verifies under `agent_vkey` over
   `Voucher { tab_id, amount }`.
6. With `cauce_fee = fee(delta, cauce_fee_bps)`: if `cauce_fee > 0`, there is
   an output to `cauce_treasury`, tagged, with at least `cauce_fee`.
7. If `delta - cauce_fee > 0`, there is an output to `payee`, tagged, with at
   least `delta - cauce_fee`.
8. If `delta < v_in`, there is exactly one output to the `settlement` address
   (the continuing tab) that has:
   - the same address as `own`, stake credential included;
   - an inline datum equal to the input datum with only `claimed` set to
     `amount`;
   - a value equal to `own`'s value minus `delta` of the pool asset. No other
     asset leaves.
9. If `delta == v_in` (only possible when the pool asset is a token and the
   tab is drained), there is no continuing output, and there is an output to
   `owner`, tagged, with at least `own`'s value minus `delta` of the pool
   asset (the min-ADA and anything else left).

With a lovelace pool asset, a tab never drains by claims: the continuing
output keeps at least `reserve`, and `Close` returns it to the owner after
expiry. The agent must not sign a cumulative amount above
`claimed + v_in - reserve`, since the payee could never claim it.

The payee and Cauce split `delta` exactly: Cauce gets `ceil(1%)` and the payee
the rest, so no unit is lost or created. Nobody needs to sign the transaction:
a voucher is only worth something to the payee, who is the only one paid.

### `Close` (Tab)

1. After `expiry`.
2. There is an output to `owner`, tagged, with at least the whole value of
   `own`.

## Transactions

### Lock (Order)

| | |
|---|---|
| Inputs | The buyer's UTxOs. |
| Outputs | One UTxO at `settlement` with an `Order` inline datum and at least `price + fee(price, pool_fee_bps) + fee(price, cauce_fee_bps)` of the pool asset. |
| Validation | None on-chain: nothing is spent from the script. The relayer checks the datum, the value, the quote behind `order_hash` and the deadline before it pays. |

### Release (Order)

| | |
|---|---|
| Inputs | The Order UTxO, redeemer `Release`. Fee and collateral inputs from the submitter (the relayer). |
| Reference inputs | The Settings UTxO. |
| Outputs | Pool payout to `pool_address` (tagged). Cauce fee to `cauce_treasury` (tagged). |
| Validity | Upper bound `<= deadline`. |
| Signers | None required. The relayer's report is in the redeemer. |

### Refund (Order)

| | |
|---|---|
| Inputs | The Order UTxO, redeemer `Refund`. |
| Outputs | The whole value to `buyer` (tagged). |
| Validity | Lower bound `> deadline`. |

### Open (Tab)

| | |
|---|---|
| Inputs | The owner's UTxOs, including the one whose reference becomes `tab_id`. |
| Outputs | One UTxO at `settlement` with a `Tab` inline datum (`claimed = 0`) and the prepaid balance. |
| Validation | None on-chain. The payee checks the datum before accepting vouchers. |

### Claim (Tab)

| | |
|---|---|
| Inputs | The Tab UTxO, redeemer `Claim { amount, signature }` with the newest voucher. |
| Reference inputs | The Settings UTxO. |
| Outputs | Payee payout and Cauce fee (both tagged). The continuing tab with `claimed = amount`, or, if drained, the remainder to `owner` (tagged). |
| Validity | Upper bound `<= expiry`. |

The API gateway batches: it keeps only the newest voucher and claims once for
all the calls since the last claim (B-05).

### Close (Tab)

| | |
|---|---|
| Inputs | The Tab UTxO, redeemer `Close`. |
| Outputs | The whole value to `owner` (tagged). |
| Validity | Lower bound `> expiry`. |

## Invariants

Each invariant names the Aiken test that must prove it (A-05, #13).

| ID | Invariant | Test |
|---|---|---|
| INV-1 | An order's funds leave only to `pool_address` and `cauce_treasury` on a valid relayer report, or to `buyer`. | `inv_1_order_funds_only_to_pool_cauce_or_buyer` |
| INV-2 | `Release` needs a valid relayer signature over this order's reference and a 32-byte Base tx hash. A signature for another order, or from another key, fails. | `inv_2_release_requires_relayer_report` |
| INV-3 | `Release` only before `deadline`, `Refund` only after it. | `inv_3_release_before_refund_after_deadline` |
| INV-4 | On release, the pool gets at least the order's value minus Cauce's fee, which is at least `price + fee(price, pool_fee_bps)`. Cauce gets at least `fee(price, cauce_fee_bps)`. | `inv_4_release_pays_pool_and_cauce_fees` |
| INV-5 | An order above `max_order_price`, or locking less than price plus both fees, can't be released. | `inv_5_release_respects_cap_and_fees` |
| INV-6 | A claim pays only on a voucher signed by `agent_vkey` for this `tab_id` whose cumulative amount is greater than `claimed`. A replayed or lower voucher fails. | `inv_6_claim_requires_newer_voucher` |
| INV-7 | A claim never pays more than the tab's claimable balance: `delta <= v_in - reserve`. | `inv_7_claim_never_exceeds_balance` |
| INV-8 | A claim splits `delta` exactly: `fee(delta, cauce_fee_bps)` to Cauce and the rest to the payee. | `inv_8_claim_splits_exactly` |
| INV-9 | A continuing tab keeps its address and every datum field except `claimed`, and loses exactly `delta` of the pool asset. | `inv_9_tab_continues_unchanged_but_claimed` |
| INV-10 | `Claim` only before `expiry`, `Close` only after it, and `Close` pays the whole tab to `owner`. | `inv_10_claim_before_close_after_expiry` |
| INV-11 | A transaction spends at most one settlement input, and every payout carries the `own_ref` tag, so one output can't satisfy two obligations. | `inv_11_no_double_satisfaction` |
| INV-12 | Fees and caps come from the Settings reference input. A transaction without it, with two, or with out-of-range values fails. | `inv_12_settings_required_and_checked` |
| INV-13 | A voucher is valid only on a tab whose `tab_id` it names: the same voucher fails on a tab with another `tab_id`, even with the same `agent_vkey`. (Two tabs sharing one `tab_id` aren't prevented on-chain; see Trust assumptions.) | `inv_13_voucher_bound_to_tab_id` |

## Trust assumptions

What the MVP does **not** protect, stated so nobody mistakes it for a
guarantee:

- **The relayer's report is trusted (D-13).** The contract checks that the
  relayer signed `(order, Base tx hash)`. It does not check that the Base
  transaction exists or paid the right amount to the right recipient. A
  dishonest relayer can release an order without paying. What it can't do is
  hide it: `base_tx_hash` is public in every release, so anyone can check on
  Base that the transaction exists and paid the order, and the dashboard links
  each release to it. Replacing the signature with an oracle or a Base light
  client is future work.
- **The relayer must stop paying near the deadline.** If the relayer pays on
  Base but the release doesn't land before `deadline`, the buyer can refund
  and the pool absorbs the loss. The relayer only pays orders whose deadline
  leaves enough time to release (B-01 sets the margin).
- **Opening and locking aren't validated.** A UTxO sent to the script with a
  malformed datum, or an `Order` with too little value, can't be released.
  A malformed one may be locked forever. Off-chain builders are the only
  guard.
- **The payee must claim before `expiry`.** Vouchers not claimed by then are
  lost to the payee, and the owner closes the tab.
- **`tab_id` uniqueness is off-chain.** Opening isn't validated, so two tabs
  can share a `tab_id`, and a voucher for one then pays out on both. The
  open builder takes `tab_id` from an input it spends and creates one tab per
  transaction, and the agent signs vouchers only for tabs it opened. A tab
  someone else funds with our `agent_vkey` only risks that someone's money.
- **`agent_vkey` is a hot key.** Whoever holds it can sign vouchers up to the
  tab's balance. The tab's balance bounds the loss, and the mandate wallet's
  caps (A-06) bound the balance.

## Out of scope

- Topping up a tab, or closing it early by agreement.
- Partial release of an order.
- Pinning fees at lock time: an order uses the fees in force when it is
  released. Settings changes go through an apply delay, so the relayer sees
  them coming.
- Several orders or tabs in one transaction (Rule S0).

## Implementation

- Validator: `on-chain/validators/settlement.ak` (Aiken).
- Transactions: `off-chain/` (MeshJS), B-04 (#20).
- Compiled validator: `blueprint/plutus.json`, title `settlement.settlement.spend`.
