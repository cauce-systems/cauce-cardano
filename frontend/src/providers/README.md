# Providers adapter

The dashboard's API providers screen (`#/providers`) reads paid calls and
earnings only through `ProvidersAdapter` (`types.ts`). Today it runs on a mock
(`mock.ts`) with sample numbers. This page is for whoever wires the real source
once the API gateway (#21) and the prepaid tab (#10) run on preprod.

## Where each number comes from

Per tab (spec/settlement.md › Prepaid tab):

| Number | Source | Why there |
|---|---|---|
| Earned | the newest voucher the gateway holds for the tab | vouchers are cumulative and never touch the chain until claimed; only the gateway has them (#21 keeps just the newest per tab) |
| Claimed | the tab datum's `claimed` | on-chain, so it can be checked |
| Received | sum of the `Claim` payouts to the payee | `delta - fee(delta, cauce_fee_bps)` per claim |
| Unclaimed | earned − claimed | what the next batch claim will collect |
| Claimable | the tab UTxO's value minus the 2 ADA reserve | the gateway never serves past it |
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
| `mock.ts` | The sample adapter: seeded, follows the tab rules, claims in batches of 100 ADA or more |
| `index.ts` | Picks the adapter. The only file that names an implementation |

## Wiring the real adapter

1. Write `gateway.ts` exporting `createGatewayProviders(...)`: ProvidersAdapter.
   - Ask the gateway (#21) for its providers, the newest voucher per tab, its
     served calls and the claims it submitted. The gateway's URL goes in the
     root `.env` as a new key, blank meaning "not running" (golden rule 3).
   - Read each tab UTxO at the `settlement` address (title
     `settlement.settlement.spend` in `blueprint/plutus.json`, never from
     `on-chain/`) through `chain.provider` from `../config.ts`, and take
     `claimed`, `expiry` and the claimable balance from it, not from the
     gateway.
   - Check what the gateway says against the chain before showing it: the
     newest voucher is at least `claimed`, and voucher − claimed fits the
     claimable balance. A tab that fails the check is the gateway's bug; show
     the chain's numbers.
   - `cauceFeeBps` comes from the Settings UTxO (`current.cauce_fee_bps`).
2. `getProvider(id)`: throw `ProviderNotFoundError` for an unknown id. Keep
   `recentCalls` to the newest `RECENT_LIMIT`.
3. `explorerUrl`: Cardanoscan for preprod
   (`https://preprod.cardanoscan.io/transaction/<hash>`), `undefined` on devnet.
4. Run the contract against it: a `gateway.test.ts` that calls
   `providersAdapterContract("gateway", setup)` with a devnet, the gateway and
   a few paid calls.
5. In `index.ts`, use it when the gateway's URL is set and the blueprint has
   the settlement validator, and keep the mock as the fallback so the screen
   degrades instead of breaking (golden rule 2). `source: "chain"` hides the
   "Sample data" notice and badges.

The screen doesn't change.
