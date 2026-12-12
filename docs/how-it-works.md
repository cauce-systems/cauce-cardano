# How Cauce works on Cardano

A plain-language tour of the contracts, with diagrams. The precise rules live
in [`spec/settlement.md`](../spec/settlement.md) and
[`spec/pool.md`](../spec/pool.md). When this page and the spec disagree, the
spec wins.

## Five words to read the rest

| Word | Think of it as |
|---|---|
| **UTxO** | An envelope holding money. Cardano has no accounts, only envelopes. Spending one means opening it and filling new ones. |
| **Validator** | The lock on an envelope: a program that decides whether a transaction may open it. |
| **Datum** | A label stuck on the envelope: "belongs to buyer X, expires Tuesday, price 10". |
| **Redeemer** | What you tell the lock when you try to open it: "release it, here is the proof" or "refund me, the deadline passed". |
| **Reference input** | An envelope a transaction reads without opening. Our **Settings** envelope (fees and caps) is read this way. |

## The big picture

```mermaid
flowchart TB
    agent["Agent<br/>(mandate wallet)"]
    investor["Investor"]

    subgraph cardano["Cardano"]
        settlement["Settlement contract<br/>orders and tabs"]
        pool["Pool contract<br/>+ share token"]
        treasury["Cauce treasury"]
        settings[("Settings: fees and caps<br/>read by both contracts")]
    end

    subgraph base["Base"]
        relayer["Relayer"]
        api["x402 API"]
    end

    provider["API provider<br/>(gateway)"]

    agent -- "locks an order<br/>or opens a tab" --> settlement
    investor -- "deposits, gets shares" --> pool
    settlement -- "the whole order:<br/>price + 1% pool fee + 1% Cauce fee" --> pool
    pool -- "Cauce's fees, in batches" --> treasury
    settlement -- "99% of each tab claim" --> provider
    pool -- "funds the Base balance" --> relayer
    relayer -- "pays the purchase" --> api
    relayer -- "reports the payment" --> settlement
```

## A purchase (conditional payment)

The agent wants something sold by an x402 API on Base. It pays in ADA on
Cardano. The pool's money on Base pays the API, and the agent's money
reimburses the pool. Everything on Cardano is ADA.

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent
    participant S as Settlement contract
    participant R as Relayer
    participant B as x402 API on Base
    participant P as Pool

    A->>S: Lock: price + 1% + 1% in ADA, with a deadline
    R->>S: Sees the order, checks price, quote and deadline
    R->>B: Pays the API with the pool's USDC on Base
    B-->>R: Base tx hash
    R->>S: Release, signed by the relayer, with the Base tx hash
    S->>P: The whole order, labeled "1% of this is Cauce's"
    Note over A,P: If the purchase fails, the relayer Cancels the order at once.<br/>If nobody does anything before the deadline,<br/>anyone can Refund. Either way the agent gets everything back.
```

Cauce's 1% is too small to send on its own: Cardano won't create an envelope
with less than about 1 ADA in it. So the pool keeps it in a separate drawer
and pays the treasury once it has piled up (see below).

Who can lose money:

- **The agent**, if the relayer lies about paying: the order goes to the pool
  but the purchase never happened. The relayer is trusted, but the Base tx
  hash is public, so anyone can check it.
- **The pool**, if the relayer pays but the release misses the deadline.
  That's why the relayer doesn't pay orders close to their deadline.
- **Nobody**, if the relayer cancels: the money can only go back to the
  agent. A refund always goes to a plain wallet address the agent controls,
  never back into the mandate wallet, which couldn't open an envelope labeled
  that way.

## A store's products (CSV catalog)

A store can hand Cauce a CSV file (`id,name,description,price_usd,stock`,
see `off-chain/stores/demo-store.csv`). Each row becomes an entry in the same
catalog the agent searches, and a paid route on the store's x402 seller
(`GET /store/<store>/products/<id>`). Buying a product is the purchase above,
unchanged: quote, buy, lock, the relayer pays the store in USDC on Base,
release. The quote reads the price from the seller's own answer and refuses a
seller that asks to be paid at an address other than the one the store
registered.

Stock goes down when the payment settles, not when the agent asks for a
quote. A quote reserves nothing, so a sold-out product is refused before any
payment is taken, and while a payment is in flight its unit is held so two
buyers cannot both pay for the last one.

## A tab (prepaid, for many small calls)

Like a bar tab. The agent leaves money in the contract once, then signs an IOU
note (a **voucher**) on every API call. Notes are free and instant because
they never touch the chain. The provider cashes the newest one now and then.

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent
    participant S as Settlement contract
    participant G as API provider (gateway)
    participant P as Pool

    A->>S: Open the tab: 50 ADA, expires in 7 days
    loop every API call, off-chain
        A->>G: Request + voucher "I owe you 0.3 ADA in total"
        G-->>A: Response
        A->>G: Request + voucher "I owe you 0.6 ADA in total"
        G-->>A: Response
    end
    G->>S: Claim with the newest voucher, once 5 ADA are owed
    S->>G: 99% of what was owed since the last claim
    Note over S: The 1% stays in the tab, written on its label
    Note over A,P: After expiry, the tab is Closed: the agent gets back<br/>what was not claimed, and Cauce's 1% goes to the pool.
```

Each voucher states the **total** owed so far, not the price of one call. An
old voucher is worth less than the last claim, so it can't be cashed twice.
The provider waits until about 5 ADA are owed before cashing, again so that
no envelope is too small. When the tab closes, Cauce's 1% goes to the pool in
one envelope. If it is less than an envelope's minimum (1.5 ADA), the agent's
leftover tops it up, and the extra goes to the pool's investors.

When the payee is the pool itself (a tab paid to the relayer), the 1% just
travels inside the pool's payout, labeled as Cauce's, like an order.

## The pool's money

Investors' money lives in the pool on Cardano. Part of it goes out to Base so
the relayer can pay purchases, and it comes back with a fee.

```mermaid
flowchart TB
    investor["Investor"]
    poolc["Pool on Cardano<br/>(records how much is outside)"]
    relayer["Relayer's balance on Base<br/>(the outside balance)"]
    apis["x402 APIs on Base"]
    orders["Released orders<br/>(settlement contract)"]

    investor -- "1 deposit: money in, shares out" --> poolc
    poolc -- "2 Rebalance: send money out<br/>(at most outside_cap)" --> relayer
    relayer -- "3 pays purchases" --> apis
    orders -- "4 the whole order back, collected by the relayer<br/>(price + 1% pool fee + 1% Cauce fee)" --> poolc
    poolc -- "5 redeem: shares in, money out<br/>(only from the Cardano part)" --> investor
    poolc -- "6 Cauce's fees, all at once when they reach 10 ADA" --> treasury["Cauce treasury"]
```

- **Share value** = (money on Cardano + money recorded outside − Cauce's
  fees held for the treasury) ÷ shares. The 1% pool fee on every order raises
  it without minting new shares. That's the investors' yield. Cauce's 1% sits
  in the same envelope but never counts for the investors, and they can never
  withdraw it.
- **Withdrawals come only from the Cardano part.** If most of the money is
  on Base, an investor waits until the relayer brings some back.
- **The outside balance is capped** by `outside_cap` in Settings, and the
  relayer can only raise it by money that actually leaves the pool.
- **In the demo there is no real bridge.** The relayer's Base balance is
  test USDC from a Base Sepolia faucet, and the outside balance is
  bookkeeping. A real bridge is on the roadmap.

## What we trust, in one table

| Risk | Who bears it | What limits it |
|---|---|---|
| The relayer reports a Base payment it never made | Agent (paid for nothing) | Public Base tx hash, `max_order_price` |
| The relayer's key is stolen | Investors | One transaction moves at most `outside_cap` minus what is already outside; the dashboard alerts on unusual rebalances. Over many transactions the pool can be drained (accepted for the MVP) |
| Fees are raised in Settings | Agents | A hard ceiling of 3% each, and an apply delay |
| The relayer pays but releases after the deadline | Pool | The relayer skips orders near their deadline |
| The relayer misreports the outside balance | Pool | `outside_cap`, and the balance can only grow by money that left the pool |
| The provider doesn't claim before expiry | Provider | The provider claims in batches, well before expiry |
| The agent's signing key leaks | Agent | Tab balance, mandate wallet caps |
| The relayer cancels orders it should have paid | Agent (no purchase) | The money always goes back to the agent |
| A tab's Cauce fees are smaller than an envelope | Agent | At most 1.5 ADA per tab, to the pool's investors |
| ADA/USD moves while money sits on Base | Investors | `outside_cap`, frequent reports |
| The relayer stops collecting payouts | Investors (share value lags) | The money waits safely at the pool; the gap is the relayer's to keep short |
| The share value is stale between a payment and its report | Investors | Caps, frequent rebalances |

The full list, with the reasoning, is under *Trust assumptions* in each spec.
