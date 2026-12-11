# Pool adapter

The dashboard's pool screen (`#/pool`) talks to the pool only through
`PoolAdapter` (`types.ts`). `index.ts` picks the chain adapter (`chain.ts`)
when the chain the dashboard reads has a pool deployed, and the sample pool
(`mock.ts`) otherwise.

## Files

| File | What it is |
|---|---|
| `types.ts` | `PoolState`, `Position`, `PoolAdapter`: the interface, with units and errors documented per method |
| `math.ts` | The share math of `spec/pool.md` (V = B + O − F, floor(d·S/V), floor(m·V/S), what Cardano can pay), for estimates and limits |
| `amounts.ts` | ADA text ↔ lovelace, shares text ↔ base units, formatting. bigint only |
| `errors.ts` | `PoolBusyError`, `PoolRuleError`, `WalletError`. All are `DisplayableError`s: their message is shown as is |
| `retry.ts` | `withContentionRetry`: one automatic retry with fresh state when the pool UTxO was taken |
| `adapterContract.ts` | The vitest suite every adapter must pass |
| `chain.ts` | The chain adapter: reads the pool and Settings UTxOs, builds deposits and redemptions with the `off-chain/` library, signs with the CIP-30 wallet |
| `deployment.ts` | Which pool the chain adapter uses: the deployment record `off-chain/` committed for the network, rebuilt from the bundled blueprint and checked against it |
| `mock.ts` | The sample adapter. `?mockBusy=N` in the URL makes the next N submissions busy |
| `index.ts` | Picks the adapter. The only file that names an implementation |

## Which adapter runs

`deployment.ts` takes the record `just -f off-chain/Justfile deploy-cauce`
wrote for the network in `../.env` (`off-chain/deployments/preprod.json`,
imported through the library's package exports), rebuilds `share`, `pool` and
`settlement` from the blueprint the library bundles, and uses the chain
adapter only if they hash to what the record says was deployed. Otherwise the
screen shows sample data and the console says why:

- a local devnet (`INDEXER_URL` set): no record is committed for it
- a network with no record (preview, mainnet)
- no blueprint bundled (on-chain/ not built), golden rule 2
- the validators changed since the deploy: the record no longer matches

With the chain adapter, the "Sample data" labels and the sample wallet go away
(`poolSource`).

## The chain adapter

- **Reading.** `getPool()` reads the UTxOs at the pool address and checks the
  pool UTxO with the library's `readPool` before showing it (spec/pool.md ›
  Trust assumptions: one UTxO with the pool NFT, at the pool script, only
  lovelace and the NFT, a `PoolDatum`). B is that UTxO's lovelace, O and S
  and F (`cauce_owed`) come from its datum, the cap from Settings. Payouts
  beside it are reported (`payoutsLovelace`) but not counted: only the
  relayer's Rebalance collects them.
- **Provider.** The order in `../config.ts`: the devnet's `INDEXER_URL`, a
  Blockfrost project ID, then Koios. Koios sends no CORS headers, so the
  browser reaches it through `/koios/<network>` on the dev and preview
  servers (`vite.config.ts`). A static build served elsewhere needs a
  Blockfrost key.
- **Deposit and redeem.** The rules of spec/pool.md are checked first
  (`PoolRuleError`, the wallet is never asked). Then `depositParts` /
  `redeemParts` from `off-chain/` against the pool UTxO just read, built by
  MeshJS's `TxBuilder` with the CIP-30 wallet as payer, signed by it,
  submitted through the provider. Failures map as `types.ts` says: a spent
  pool UTxO (`BadInputsUTxO`, an unknown input) → `PoolBusyError`; a script
  that would fail → `PoolRuleError`; declined, short of ADA or collateral →
  `WalletError`.
- **Confirmation.** Found by hash, or, as off-chain's `submitAndWait` does,
  by its inputs: all spent means it landed; some spent while others stay
  means another transaction won and it never will.
- **Tests.** `chain.test.ts` runs against a fake provider and builder.
  `chain.devnet.test.ts` runs `adapterContract.ts` against a devnet with
  real transactions: `just -f devnet/Justfile dev`, then
  `just -f frontend/Justfile test`.

Screens don't change: they handle building, submitted, pending, confirmed,
busy (retry once, then a Notice with Retry), rule errors and wallet errors.
