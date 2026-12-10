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
| **Reference input** | An envelope a transaction reads without opening. Our **Settings** envelope (fees, caps, addresses) is read this way. |

## The big picture

```mermaid
flowchart TB
    agent["Agent<br/>(mandate wallet)"]
    investor["Investor"]

    subgraph cardano["Cardano"]
        settlement["Settlement contract<br/>orders and tabs"]
        pool["Pool contract<br/>+ share token"]
        treasury["Cauce treasury"]
        settings[("Settings: fees, caps, addresses<br/>read by both contracts")]
    end

    subgraph base["Base"]
        relayer["Relayer"]
        api["x402 API"]
    end

    provider["API provider<br/>(gateway)"]

    agent -- "locks an order<br/>or opens a tab" --> settlement
    investor -- "deposits, gets shares" --> pool
    settlement -- "price + 1% pool fee" --> pool
    settlement -- "1% Cauce fee" --> treasury
    settlement -- "99% of each tab claim" --> provider
    pool -- "funds the Base balance" --> relayer
    relayer -- "pays the purchase" --> api
    relayer -- "reports the payment" --> settlement
```

## A purchase (conditional payment)

The agent wants something sold by an x402 API on Base. It pays in Cardano.
The pool's money on Base pays the API, and the agent's money reimburses the
pool.

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent
    participant S as Settlement contract
    participant R as Relayer
    participant B as x402 API on Base
    participant P as Pool
    participant T as Cauce treasury

    A->>S: Lock: price + 1% + 1%, with a deadline
    R->>S: Sees the order, checks price, quote and deadline
    R->>B: Pays the API with the pool's USDC on Base
    B-->>R: Base tx hash
    R->>S: Release, with a signed report of the Base tx hash
    S->>P: price + 1% pool fee
    S->>T: 1% Cauce fee
    Note over A,T: If no release lands before the deadline,<br/>anyone can Refund and the agent gets everything back.
```

Who can lose money:

- **The pool**, if the relayer lies about paying (it is trusted, but the Base
  tx hash is public, so anyone can check it).
- **The pool**, if the relayer pays but the release misses the deadline.
  That's why the relayer doesn't pay orders close to their deadline.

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
    participant T as Cauce treasury

    A->>S: Open the tab: 10 USDC, expires in 7 days
    loop every API call, off-chain
        A->>G: Request + voucher "I owe you 0.03 in total"
        G-->>A: Response
        A->>G: Request + voucher "I owe you 0.06 in total"
        G-->>A: Response
    end
    G->>S: Claim with the newest voucher (one transaction for many calls)
    S->>G: 99% of what was owed since the last claim
    S->>T: 1%
    Note over A,G: After expiry, the agent Closes the tab<br/>and gets back what was not claimed.
```

Each voucher states the **total** owed so far, not the price of one call. An
old voucher is worth less than the last claim, so it can't be cashed twice.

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
    orders -- "4 price + 1% fee back" --> poolc
    poolc -- "5 redeem: shares in, money out<br/>(only from the Cardano part)" --> investor
```

- **Share value** = (money on Cardano + money recorded outside) ÷ shares. The
  1% fee on every order raises it without minting new shares. That's the
  investors' yield.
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
| The relayer reports a Base payment it never made | Pool | Public Base tx hash, `max_order_price` |
| The relayer pays but releases after the deadline | Pool | The relayer skips orders near their deadline |
| The relayer misreports the outside balance | Pool | `outside_cap`, and the balance can only grow by money that left the pool |
| The provider doesn't claim before expiry | Provider | The provider claims in batches, well before expiry |
| The agent's signing key leaks | Agent | Tab balance, mandate wallet caps |
| The share value is stale between a payment and its report | Investors | Caps, frequent rebalances |

The full list, with the reasoning, is under *Trust assumptions* in each spec.
