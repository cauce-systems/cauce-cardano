# A 10-minute tour

Cauce lets an AI agent pay for an API that charges USDC on Base, using ADA on Cardano. This page is the
shortest way to check that it works. Everything below ran on **Cardano preprod** and **Base Sepolia**
(test networks, test money).

| | |
|---|---|
| Dashboard (live, preprod data) | https://frontend-production-9e008e46.up.railway.app |
| Stack behind it (relayer, stores, gateway, MCP) | https://backend-production-bdf6744c.up.railway.app |
| Full README | [README.md](../README.md) |

## Minute 0–2: the idea

An agent wants a paid API that speaks [x402](https://www.x402.org) and takes USDC on Base. The agent holds ADA.
It locks the price in a Cardano validator. A relayer pays the API on Base from a liquidity pool. The validator
then releases the agent's ADA to the pool. Read [How it works](../README.md#how-it-works) (one screen) and, if you
want the why, [Why Cardano](../README.md#why-cardano).

The difference from other x402 projects: we do not pay inside Cardano. We open the APIs that charge on Base
to an agent that lives on Cardano.

## Minute 2–5: the dashboard, with real data

Open the dashboard and look at, in this order:

1. **Overview**: what the product is.
2. **Stores** (`#/stores`): the demo store's products with live stock, units sold and the latest purchases.
   This screen reads the hosted stack: the numbers are not a mock. The "Sample data" badge is absent.
3. **Pool** (`#/pool`): the liquidity pool's value and share price, read from preprod through Koios.
4. **API providers** (`#/providers`): the gateway's ledger of paid calls and prepaid tabs.

## Minute 5–7: one purchase, on both chains

On Dec 12 2026 an agent, through the MCP server, searched the store for a mug, got a quote in ADA and bought
it. We ran it with [`hosted-e2e.ts`](../off-chain/src/stack/hosted-e2e.ts) against the hosted backend. Check each
step yourself:

| Step | Evidence |
|---|---|
| The agent locks 2.295 ADA in the `settlement` validator | [Cardano tx `a3998e79…`](https://preprod.cardanoscan.io/transaction/a3998e79e77babefd40d6294af2371580750fddbd8cf5fb687338aec3e58a2d6) |
| The relayer pays 0.9 USDC to the store on Base Sepolia | [Base tx `0x21a79eac…`](https://sepolia.basescan.org/tx/0x21a79eaca275bb298cb33d8a942b91147b5d6ba1c631ae62cb6e7336c416c379) (a USDC `Transfer` of 900000 units) |
| The validator releases the ADA to the pool | [Cardano tx `600c7336…`](https://preprod.cardanoscan.io/transaction/600c733604c9302542d6e8c0dc09a150b66a9cfaad64974c882039f5f9d74f0f): spends the locked output and pays its 2.295 ADA into the pool address: the 2.25 ADA price, the 0.0225 pool fee and 0.0225 set aside for Cauce |
| The pool's share price rose | Pool value 329.303207 → 329.325707 ADA (+0.0225 ADA, the 1% pool fee); per share 1.218163 → 1.218247 |
| The store's stock went down | `mug`: stock 5 → 4, sold 0 → 1 (`GET /stores` on the backend) |

The order's hash is `ec6a00f2d55045b8f3a672f281bd71fce9cabf5581fd02bdde116a3f32a613c2`; it shows in the
dashboard's Stores screen under "Latest purchases".

## Minute 7–9: what you should doubt, and what we did about it

The first question is trust: the relayer reports the payments, and the pool trusts the operator. The README's
[Security](../README.md#security) section answers it, in this order:

- [Trust in the relayer](../README.md#trust-in-the-relayer): what a dishonest relayer can and cannot do.
- [Refunds after the deadline](../README.md#refunds-after-the-deadline): if the relayer does not report, anyone can
  run the refund and the buyer's money goes back.
- [Caps](../README.md#caps): fees and limits live in an on-chain Settings instance; a change waits one hour, and its
  administrator can close it at once.
- [Exchange rate risk](../README.md#exchange-rate-risk): the pool holds ADA and the relayer pays USDC, so investors
  carry the ADA/USD price between quote and settlement. What bounds it today and what does not.
- [What each validator checks](../README.md#what-each-validator-checks): the three validators, one line per action.

The README's [Security](../README.md#security) opening lists the known limits (unaudited contracts, no real bridge,
a single trusted relayer), and [What works today](../README.md#what-works-today) says what runs and what is pending.
The x402 payer signs at most the order's own amount, and never above the per-order cap ($2 in the stack).

## Minute 9–10: run it yourself

```bash
just build && just test            # the validators and the off-chain code
just -f off-chain/Justfile stack   # the whole stack on a devnet (or on preprod with the keys in .env.local)
just -f off-chain/Justfile stack-smoke   # the same story as one command: buy, pool, tab, claim, refund
```

To repeat the hosted purchase you need the backend's MCP token, which the team holds:
`MCP_TOKEN=… npx tsx off-chain/src/stack/hosted-e2e.ts https://backend-production-bdf6744c.up.railway.app mug`
(from `off-chain/`; it spends test money).

Where to look in the code: validators in [`on-chain/validators/`](../on-chain/validators) with their spec in
[`spec/`](../spec); the relayer in [`off-chain/src/relayer/`](../off-chain/src/relayer); the MCP server in
[`off-chain/src/mcp/`](../off-chain/src/mcp); how it is hosted in [`deploy/`](../deploy).
