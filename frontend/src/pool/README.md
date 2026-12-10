# Pool adapter

The dashboard's pool screen (`#/pool`) talks to the pool only through
`PoolAdapter` (`types.ts`). Today it runs on a mock (`mock.ts`) with sample
numbers. This page is for whoever wires the real chain once the pool validator
(#11) and its off-chain transactions (#20) land.

## Files

| File | What it is |
|---|---|
| `types.ts` | `PoolState`, `Position`, `PoolAdapter`: the interface, with units and errors documented per method |
| `math.ts` | The share math of `spec/pool.md` (V = B + O, floor(d·S/V), floor(m·V/S)), for estimates and limits |
| `amounts.ts` | ADA text ↔ lovelace, shares text ↔ base units, formatting. bigint only |
| `errors.ts` | `PoolBusyError`, `PoolRuleError`, `WalletError`. All are `DisplayableError`s: their message is shown as is |
| `retry.ts` | `withContentionRetry`: one automatic retry with fresh state when the pool UTxO was taken |
| `adapterContract.ts` | The vitest suite every adapter must pass |
| `mock.ts` | The sample adapter. `?mockBusy=N` in the URL makes the next N submissions busy |
| `index.ts` | Picks the adapter. The only file that names an implementation |

## Wiring the chain adapter

1. Write `chain.ts` exporting `createChainPool(...)`: PoolAdapter. Build the
   transactions with the `off-chain/` library (D-02), never by reading
   `on-chain/`. The wallet arrives as a CIP-30 API object (`Cip30Api` in
   `../wallet/cip30.ts`); MeshJS can wrap it for signing.
2. `getPool()`: find the pool UTxO (the one holding `(share_policy, "pool")`)
   and the payouts at the pool address. **Check the pool UTxO's address and
   datum before returning it** (spec/pool.md › Trust assumptions: the launch
   is trusted). Return `source: "chain"`. `cardanoLovelace` is B, including
   payouts the deposit or redeem transaction collects. `outsideCapLovelace`
   comes from Settings.
3. `deposit` / `redeem`: resolve once the wallet signed and the transaction is
   submitted. Map failures:
   - the pool UTxO was spent before ours landed (input already spent,
     `BadInputsUTxO`) → `PoolBusyError`
   - a rule the validator would reject (0 shares, last share, payout above B)
     → `PoolRuleError` with a message that says how to fix it. Check these
     before asking the wallet to sign.
   - CIP-30 errors (declined: code 2 / -3) → `WalletError` (see
     `walletErrorMessage`)
4. `awaitConfirmation(txHash)`: poll the provider (`chain.provider` from
   `../config.ts`: devnet, Blockfrost or Koios) until the transaction is in a
   block; reject if it expires (past its validity interval) so the screen can
   say it never landed.
5. `explorerUrl`: Cardanoscan for preprod
   (`https://preprod.cardanoscan.io/transaction/<hash>`), `undefined` on devnet.
6. Run the contract against it: a `chain.test.ts` that calls
   `poolAdapterContract("chain", setup)` with a devnet and a funded wallet.
7. In `index.ts`, use the chain adapter when the pool is configured (blueprint
   has `pool.pool.spend`, Settings has a pool address) and keep the mock as the
   fallback, so the screen degrades instead of breaking (golden rule 2). Set
   `poolSource` to match: the sample wallet is offered only for sample data.

Screens don't change: they already handle building, submitted, pending,
confirmed, busy (retry once, then a Notice with Retry), rule errors and wallet
errors.
