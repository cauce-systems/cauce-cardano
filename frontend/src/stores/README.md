# Stores adapter

The dashboard's stores screen (`#/stores`) reads stores, stock and sales only
through `StoresAdapter` (`types.ts`). Two implement it: `live.ts`, which reads
the store seller and the relayer, and `mock.ts`, sample numbers labelled
"Sample data". `index.ts` picks one (`select.ts`): the real one when the root
`.env` has both `STORES_URL` and `RELAYER_URL`, the mock otherwise (golden
rule 3). The frontend never imports from `off-chain/`: it reads those two
HTTP endpoints and checks what comes back.

## Where each number comes from

| Number | Source | Why there |
|---|---|---|
| Products, price, stock left, sold | the seller's `GET <STORES_URL>/stores` | the stock book is the only place that knows the live stock |
| Orders, revenue, latest purchases | the relayer's `GET <RELAYER_URL>/public/store-orders` | a store order's `response` is the receipt `{store, sku, name, priceUsd}`; only `paid` and `released` orders count (the store has been paid on Base) |
| Items left | sum of the products' stock | |

`sold` is the units gone since the catalog was imported (starting stock minus
stock left). That counts every purchase, also a direct x402 or MCP one that
never touched the relayer, and a restock lowers it (a known limit: the seller
keeps no sales count of its own). Orders and revenue come from the relayer's
ledger instead, so the two can differ. Ledger entries that are not a store
purchase (an API call's answer, a cancelled order, a cut response) are skipped.

## Files

| File | What it is |
|---|---|
| `types.ts` | `StoreSummary`, `StoreProduct`, `Purchase`, `StoresReport`, `StoresAdapter` |
| `usd.ts` | Prices as exact decimal strings, sums as micro-USD (bigint), formatting |
| `build.ts` | Puts catalog and sales together; the mock and the live adapter share it |
| `live.ts` | The real adapter, with the checks on what it reads |
| `mock.ts` | The sample adapter: the demo store and five invented purchases |
| `select.ts`, `index.ts` | Which adapter runs. `index.ts` is the only file that names an implementation |
| `adapterContract.ts` | The vitest suite every adapter must pass |

## What the real adapter refuses

A reply that is not the expected shape throws and the screen says it couldn't
read: a list that is not a list, a store with a bad id, a `payTo` that is not an
address, a store listed twice. A single bad product (a stock or sold that is not
a whole number of 0 or more, a price that is not a plain dollar amount with at
most 6 decimals, a sku listed twice) is left out and counted: the screen says
how many it skipped. A
store's names and descriptions are the store's own text: control characters are
dropped, they are cut to a length and they are only ever rendered as text.

`STORES_URL` and `RELAYER_URL` are read when `just frontend` starts: restart it
after starting or stopping the stack. Both endpoints answer GET with CORS open
and carry no secrets: the relayer's full `/status` stays closed to web pages
on purpose, since it holds every note, utxo and API answer.

## Running it against the stack

```bash
just -f devnet/Justfile dev            # a devnet
just -f off-chain/Justfile stack       # writes STORES_URL and RELAYER_URL to .env while it runs
just frontend                          # #/stores shows the demo store
```

`live.devnet.test.ts` runs the contract against them when both URLs are in
`.env` and answer (it skips otherwise).
