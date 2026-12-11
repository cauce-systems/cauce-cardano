# Providers adapter

The dashboard's API providers screen (`#/providers`) reads paid calls and
earnings only through `ProvidersAdapter` (`types.ts`). Two implement it:
`gateway.ts`, the API gateway's records checked against the settlement
contract on the chain, and `mock.ts`, sample numbers labelled "Sample data".
`index.ts` picks one (`select.ts`): the real one when the root `.env` has a
`GATEWAY_URL` and the blueprint has `settlement.settlement.spend`, the mock
otherwise.

## Where each number comes from

Per tab (spec/settlement.md › Prepaid tab):

| Number | Source | Why there |
|---|---|---|
| Earned | the newest voucher the gateway holds for the tab | vouchers are cumulative and never touch the chain until claimed; only the gateway has them (#21 keeps just the newest per tab) |
| Claimed | the tab datum's `claimed` | on-chain, so it can be checked |
| Received | sum of the `Claim` payouts to the payee | `delta - fee(delta, cauce_fee_bps)` per claim |
| Unclaimed | earned − claimed | what the next batch claim will collect |
| Claimable | the tab UTxO's value minus the 3 ADA reserve and the fees it owes | the gateway never serves past it |
| Paid calls, recent calls | the gateway's table of served calls | chain state can't tell calls apart (#21) |

A provider's figures are the sums over its tabs. `adapterContract.ts` checks
every relation above, so an adapter that passes it can't show numbers the
chain couldn't have produced.

## Files

| File | What it is |
|---|---|
| `types.ts` | `ProviderSummary`, `ProviderDetail`, `Tab`, `PaidCall`, `Claim`, `ProvidersAdapter` |
| `math.ts` | `fee`, `claimSplit` (99% / 1%, rounded up for Cauce), `totals` |
| `format.ts` | "12 min ago", "in 10 h", short tab ids |
| `errors.ts` | `ProviderNotFoundError` |
| `adapterContract.ts` | The vitest suite every adapter must pass |
| `gateway.ts` | The real adapter: gateway `/ledger` plus the chain |
| `chain/` | Chain reads for it: `reader.ts` (devnet / Blockfrost / Koios, per `../config.ts`), `datums.ts` (Tab and Settings datums), `plutusData.ts` (CBOR), `address.ts` (bech32) |
| `mock.ts` | The sample adapter: seeded, follows the tab rules, claims in batches of 100 ADA or more |
| `select.ts`, `index.ts` | Which adapter runs. `index.ts` is the only file that names an implementation |

## How the real adapter reads

1. `GET <GATEWAY_URL>/ledger` (off-chain/src/gateway): routes (one per
   provider), each with its paid calls (count, the newest 20, per hour for 8
   days) and, per tab, the newest voucher. It also names the settlement and
   Settings addresses it claims on. The adapter refuses them unless they are
   scripts with the hashes the gateway names, on the network the dashboard
   reads.
2. Through the provider `../config.ts` picks: the tab UTxOs at the settlement
   address (`claimed`, `fees`, `expiry`, balance), the Settings UTxO (the one
   holding the Settings NFT: `cauce_fee_bps`), and, per tab, the transactions
   back from its UTxO to its opening: each step is a claim (`delta` = the rise
   in `claimed`, Cauce's fee = the rise in `fees`).
3. The check: a tab's newest voucher must be at least `claimed` and
   voucher − claimed must fit what the tab can pay (balance − 3 ADA reserve −
   fees). A tab that fails is shown with the chain's numbers (earned =
   claimed) and its calls are left out.
4. A tab belongs to the route that pays its payee. Closed tabs are gone from
   the chain, so they leave the totals; paid calls still count every call.

What the check can't catch: the ledger carries no voucher signatures, so a
buggy gateway could still report a voucher anywhere between `claimed` and what
the tab can pay. Received comes from the datums (`claimed - fees`); the claim
list from walking each tab's transactions. Calls per day are the gateway's
hourly counts put into local days, so a time zone with a half-hour offset can
move one hour to the next day. Routes are expected to pay providers' key
addresses: a tab paying the pool carries its fee in the payout instead of
`fees`, and would show no fee.

`GATEWAY_URL` and the blueprint are read when `just frontend` starts: restart
it after starting or stopping a gateway.

`explorerUrl` links Cardanoscan for preprod, preview and mainnet; nothing on
the devnet.

## Running it against the devnet

```bash
just -f devnet/Justfile dev                  # a devnet, INDEXER_URL in .env
just -f off-chain/Justfile gateway-devnet    # a gateway with calls and a claim, GATEWAY_URL in .env
just frontend                                # #/providers shows them
```

`gateway.devnet.test.ts` runs the contract against them when both URLs are in
`.env` (it skips otherwise).
