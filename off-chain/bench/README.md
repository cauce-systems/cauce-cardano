# Test bench

A local page for running every Cauce transaction by hand and seeing what happened. It's for us, to test things end to end and understand them. It isn't the product's frontend.

```bash
just -f off-chain/Justfile bench      # then open http://127.0.0.1:5180
```

It only listens on your machine (127.0.0.1), and it runs one action at a time. Each button is one real transaction, or one signature for a voucher.

## Which chain it uses

The bench never starts or stops a devnet. It uses whatever the root `.env` names:

- **Devnet.** Start one first with `just -f devnet/Justfile dev`; only one process may run it. The bench makes a throwaway wallet for each run, and **Fund** tops a role up from the faucet. When the bench stops, the wallet is gone, and so is everything the bench did, because a devnet starts over every time.
- **Preprod.** With no devnet named in `.env`, the bench reads two keys from `off-chain/.env.local`, which is gitignored:

  ```
  MNEMONIC=<24 words of a throwaway preprod wallet>
  DEMETER_API_KEY=<your Demeter key>
  ```

  The mnemonic is only ever read from that file. Don't pass it on the command line or export it in your shell. The bench doesn't print it, return it from any request or write it to any file (a test checks this). Get test ADA for each role's address from the [preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet/). What the bench sets up on preprod is saved in `off-chain/.bench/preprod.json` (also gitignored), so it's still there next time.
- **Mainnet** is refused.

If something is missing, the bench doesn't crash: a yellow banner at the top of the page says what to add.

## Roles

One mnemonic gives one address per role (account 0, 1, 2…):

| Role | What it does |
|---|---|
| owner | Puts money in the agent wallet and buys (an order's buyer). Opens tabs and invests in the pool. Launches the bench's copy of everything. |
| agent | Spends from the agent wallet within its caps and signs vouchers. |
| relayer | Releases and cancels orders and rebalances the pool. In real life it pays on Base. |
| provider | An API provider: a tab's payee, which claims vouchers. |
| treasury | Cauce's treasury. It receives the accrued fees and never signs. |

## A typical run

1. **Fund** the owner (500), the agent (20), the relayer (50) and the provider (20).
2. **Set up** launches a separate copy for the bench: our Settings (1% + 1% fees, orders up to 50 ADA), the pool with a first deposit, and the settlement contract. Setting up again starts a fresh copy.
3. **Create** the agent wallet: the owner's money the agent may spend, within caps (the code and spec call it the *mandate wallet*). Use a period of a few minutes to watch it roll over.
4. **Lock** an order. Then **Release** it before the deadline (it goes to the pool), **Refund** it after the deadline (it goes back to the buyer), or **Cancel** it at any time.
5. In the pool, **Deposit**, then **Rebalance in** to collect the released orders. That raises the value per share. Then **Redeem**.
6. **Open** a tab, **Sign voucher** with a running total, **Claim** it as the payee, and **Close** it after it expires.

The log on the right shows every action, newest first, with its transaction hash and an explorer link. On the devnet the link is the indexer's JSON for the transaction. When something fails, the log says why in plain words, and you can expand the raw error underneath.

## Tests

- `bench/bench.test.ts` checks the configuration, the error messages, and that no request or log line carries the mnemonic or a key.
- `bench/bench.devnet.test.ts` runs a full scenario through the bench's HTTP API. It needs a devnet, and skips without one.
