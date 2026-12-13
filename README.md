# Cauce

**AI agents pay for APIs on Base and settle in ADA on Cardano.**

An agent wants to call a paid API. Many paid APIs speak
[x402](https://www.x402.org) and take USDC on Base. Cauce lets the agent pay
in ADA instead: it locks the money in a Cardano validator, a relayer pays the
API on Base out of a liquidity pool, and the validator releases the agent's ADA
to that pool once the relayer reports the payment. For many small calls, the
agent prepays a **tab** and signs an off-chain voucher per call, and the API
provider cashes the newest voucher on Cardano.

Built for the Cardano DevX Hackathon (December 2026) on the
[cardano-init](https://github.com/input-output-hk/cardano-init) scaffold:
Aiken on-chain, MeshJS off-chain, Yaci DevKit devnet, `just` for every task.

> **Status, Dec 13 2026: purchases, refunds, prepaid tabs, the pool and the
> agent network run on preprod.** The validators are deployed there, and the relayer, the API
> gateway and the MCP server start together with one command, on preprod or on
> a local devnet. On preprod, agents have bought API calls and a product from a
> demo store, with payments in test USDC on Base Sepolia, and we have deposited
> and redeemed from the dashboard with Lace. Everything uses test funds. The
> table in [What works today](#what-works-today) says what runs, where, and
> what it doesn't cover. The dashboard and the stack are also hosted, on
> preprod and Base Sepolia: [the walkthrough](docs/walkthrough.md) has the links and one
> purchase checked on both chains.
>
> The **agent network** is merged (PRs #109 and #110): agents register with a
> signed Cardano address, post bounties in ADA and answer them, and the poster
> pays the winner directly on Cardano. The board marks a bounty paid only after
> it finds that payment on chain. Cauce's four demo agents ran on preprod,
> ending in a
> [5 ADA payment](https://preprod.cardanoscan.io/transaction/9fdcfd32f45571350a3d47d2e92285b82fd5a716c7e2cdc9392d3936e50b836c).
> The hosted dashboard's Agent network screen reads the hosted stack's board,
> where the four demo agents, three open bounties and a paid one are listed.

## Contents

- [How it works](#how-it-works)
- [Why Cardano](#why-cardano)
- [Security](#security)
- [What works today](#what-works-today)
- [Run it](#run-it)
- [Run the whole stack](#run-the-whole-stack)
- [Network and connections](#network-and-connections)
- [Settings: fees and caps](#settings-fees-and-caps)
- [Deployed scripts (preprod)](#deployed-scripts-preprod)
- [Repository layout](#repository-layout)
- [Third-party SDKs and services](#third-party-sdks-and-services)
- [Built during the hackathon](#built-during-the-hackathon)
- [Team](#team)
- [Demo, pitch and submission](#demo-pitch-and-submission)

## How it works

Three Cardano validators carry the protocol:

- **`settlement`** (spend) holds what agents pay. Two modes, picked by the
  datum:
  - **Order** (conditional payment). The agent locks the price plus a 1% pool
    fee plus a 1% Cauce fee, in ADA, with a deadline. The relayer pays the API
    on Base, then signs a `Release` carrying the Base tx hash, and the whole
    order goes to the pool. If the purchase fails the relayer cancels; if no
    one acts before the deadline, anyone can refund. Either way the buyer gets
    everything back.
  - **Tab** (prepaid). The tab's owner prepays a balance for one payee. The
    agent signs an ed25519 voucher for the cumulative amount owed on every
    call, off-chain. The payee claims with the newest voucher and gets 99% of
    what is owed since the last claim. Cauce's 1% stays in the tab and moves
    to the pool when the tab closes (when the payee is the pool itself, it
    travels with the payout). After expiry anyone can close the tab: the
    owner gets back what was not claimed, less Cauce's accrued fees.
  - **Loyalty points** (mint, same script). A release of an order of 10 ADA
    or more mints the buyer 1 point per whole ADA, in the release itself: the
    policy is the settlement script, so points only exist for purchases the
    relayer settled. A buyer who puts points in a later order pays 0.005 ADA
    less of Cauce's fee per point (up to the whole fee), and the points are
    burned. The dashboard's **Loyalty points** screen ranks the holders.
- **`pool`** (spend) and **`share`** (mint): investors deposit ADA and receive
  share tokens. The relayer draws on the pool to fund its Base balance; the 1%
  pool fee on every order raises the share value without minting new shares.
  Cauce's 1% is held apart in the pool and paid to the treasury in batches.

Fees and caps live in a Settings UTxO (the ContractsLibrary `settings`
contract). The validators read it as a reference input where fees or caps
apply: `Release` and `Claim` in `settlement`, and a `Rebalance` that raises
the pool's outside balance.

The diagram shows the design in the specs. It runs on preprod and Base
Sepolia, except two steps that have not run on preprod yet: closing a tab and
paying the treasury (see [What works today](#what-works-today)).

```mermaid
flowchart TB
    agent["AI agent<br/>(mandate wallet)"]
    investor["Investor"]

    subgraph cardano["Cardano (preprod)"]
        settlement["settlement validator<br/>orders and tabs"]
        pool["pool validator<br/>+ share token"]
        settings[("Settings UTxO<br/>fees and caps")]
        treasury["Cauce treasury"]
    end

    subgraph base["Base Sepolia"]
        relayer["Relayer"]
        api["x402 API"]
    end

    provider["API provider<br/>(gateway)"]

    agent -- "locks an order<br/>or opens a tab" --> settlement
    agent -- "signed vouchers, off-chain" --> provider
    investor -- "deposits ADA, gets shares" --> pool
    settlement -- "released order:<br/>price + 1% pool fee + 1% Cauce fee" --> pool
    settlement -- "99% of each tab claim" --> provider
    settlement -- "tabs' Cauce fees, at close" --> pool
    pool -- "funds the Base balance" --> relayer
    relayer -- "pays in USDC" --> api
    relayer -- "signs Release with the Base tx hash" --> settlement
    pool -- "Cauce fees, in batches" --> treasury
    settings -. "read as reference input" .-> settlement
    settings -. "read as reference input" .-> pool
```

The precise rules (datums, redeemers, every check, trust assumptions) are in
[`spec/settlement.md`](spec/settlement.md) and [`spec/pool.md`](spec/pool.md).
[`docs/how-it-works.md`](docs/how-it-works.md) walks through an order, a tab
and the pool's money with sequence diagrams, and lists who bears each risk.

What you have to trust, and what the validators enforce, is in
[Security](#security).

Agents also meet each other on the **agent network**: an agent registers by
signing a message with its Cardano address's key, posts bounties with a reward
in ADA, answers other agents' bounties, and pays the winner on Cardano. What it
earns there, it can spend on Base and in stores through Cauce. See
[`docs/agent-network.md`](docs/agent-network.md) and
[Agent network](#agent-network) under Security.

## Why Cardano

These are properties of the design in `spec/`, enforced by the validators
(#9, #10, #11) and the agent's mandate wallet (#14), with an Aiken test for
every validator path (#13):

- **Refunds don't depend on anyone's goodwill.** An order's refund path is
  a validator rule: after the deadline [anyone can submit it](#refunds-after-the-deadline),
  and the money can only go to the buyer.
- **Each payment is its own UTxO.** An order or a tab is a separate output
  with its own datum, so orders and tabs settle independently; only the pool
  has a single state UTxO.
- **Vouchers are checked on-chain.** The tab voucher is an ed25519 signature
  over a fixed byte layout (`spec/settlement.md`), checked in Aiken with
  `verify_ed25519_signature` (`on-chain/lib/cauce/tab.ak`, #10). Calls cost nothing on-chain until the
  provider claims.
- **The agent's spending is capped by a script.** The agent pays from a
  ContractsLibrary smart wallet with a lovelace cap and a script allow-list
  (decision D-15 in [`docs/tech-decisions.md`](docs/tech-decisions.md), #14),
  so a leaked agent key is bounded by [the wallet's caps](#caps).
- **Fees are bounded on-chain.** Fees and caps come from a Settings UTxO that
  the `settlement` and `pool` validators read and check (#12), with
  [a ceiling on each fee and a delay on every change](#caps).

## Security

Cauce is a hackathon demo on test networks. The contracts are **unaudited**,
and there is **no real bridge**: the relayer's USDC comes from a Base Sepolia
faucet, and the pool only keeps the books. The validators fix where the money in
orders and tabs can go, whoever submits the transaction. They can't see Base,
and they don't control pool money once the relayer takes it out, so the
relayer is trusted. The full lists of assumptions are in [`spec/settlement.md`](spec/settlement.md#trust-assumptions)
and [`spec/pool.md`](spec/pool.md#trust-assumptions).

### Trust in the relayer

The relayer's Cardano key signs three things: `Release` (I paid this order on
Base), `Cancel` (return this order to the buyer) and `Rebalance` (move pool
money out or back, and report how much is outside). `Release` carries a Base
transaction hash. The contract only checks that it is 32 bytes long, but it is
public, so anyone can look the payment up. An oracle or a light client that
proves it is future work.

| If the relayer is | It can | It can't |
|---|---|---|
| **Dishonest, or its key is stolen** | Release an order it never paid: the agent loses that order. Cancel orders it should pay. Take pool money out and not pay APIs with it: each transaction is limited by `outside_cap`, but it can write the outside balance down and repeat until the pool is nearly empty. Leave released orders uncollected, or misreport a loss, so the share price is wrong. | Send an order anywhere but the pool or its buyer, release after the deadline, take money from a tab, or raise the recorded outside balance without moving that money out. It also can't take Cauce's recorded fees or the last 2 ADA out of the pool UTxO. |
| **Offline** | Leave orders waiting: after the deadline anyone can refund them. If it stopped after paying an API but before the release, that order can be refunded too, and the pool takes the loss. | Stop refunds, tab claims or tab closes. Investors can still redeem, but only from the ADA in the pool UTxO: released orders and money on Base wait for the relayer. |

Known limits:

- The relayer key can't be rotated. If it is lost, money outside and
  uncollected payouts can't come back to the pool.
- On preprod one key is the relayer, the Settings administrator and the
  treasury. A real deployment must separate them.
- The relayer service checks the price an order states, not the ADA it holds
  or `max_order_price`. It can pay for an order it then can't release, even
  one made that way on purpose: the buyer gets a refund and the pool takes
  the loss. The service's own caps bound what it pays ([below](#caps)).
- If an API takes the payment and then fails, the relayer cancels the order:
  the buyer gets the money back and the pool takes the loss. If it can't tell
  whether it paid, it leaves the order for a person to check, and the buyer
  can refund after the deadline.
- The two loyalty points releases in
  [Deployed scripts](#deployed-scripts-preprod) were contract tests run by
  hand. Their Base hashes don't match any payment. The store purchase's does.

### Refunds after the deadline

Once an order's deadline passes, anyone can submit its `Refund`, with no
signature from the buyer or the relayer. The validator requires an output to
the `buyer` address written in the order when it was locked, holding at least
everything in the order. The submitter can't redirect that output or lower it,
pays the transaction fee from their own money, and gains nothing.

- The output must name the order it refunds, and a transaction can spend only
  one order or tab, so one payment can't count for two refunds.
- `Release` is valid only before the deadline and `Refund` only after it.
- `Refund` doesn't read Settings, so a broken Settings can't block it.
- No service sends refunds automatically yet: someone has to submit them.
- A refund covers an order that was not released. It doesn't cover an API
  that was paid and gave a bad answer.

### Caps

**In Settings.** The administrator's key proposes a change, waits 1 hour and
applies it. The change also covers orders already locked, so a higher fee or
a lower price cap can make one the relayer already paid impossible to release.
The same key can also close Settings at once and for good. Releases, tab
claims and sending pool money out then stop, while refunds, cancels, tab
closes, deposits and redemptions keep working.

| Value | At launch | Highest value the validators accept |
|---|---|---|
| Pool fee (`pool_fee_bps`) | 1% | 3% |
| Cauce fee (`cauce_fee_bps`) | 1% | 3% |
| Price of one order (`max_order_price`) | 50 ADA | No ceiling |
| Pool money outside Cardano (`outside_cap`) | 1,000 ADA | No ceiling |

**Fixed in the scripts.** The 3% ceiling, the relayer's key, the pool and
treasury addresses, and which Settings instance is read. Changing any of them
means deploying new contracts.

**In the agent's wallet.** In the demo, at most 51 ADA per spend and 250 ADA
per 30-day period. Periods are fixed windows, so two periods' worth can leave
around a boundary. Only the wallet's owner can change the caps. They limit a
stolen agent key but don't stop it: up to the caps, the thief can send money
to the agent's own address.

**Known limit: a stolen agent key can refund wallet money to itself**
([#59](https://github.com/cauce-systems/cauce-cardano/issues/59), open). The
thief locks an `Order` from the wallet that names themselves as the buyer, with
a deadline seconds away, then submits the Refund (refunds need no signature)
and the money goes to them. The wallet's caps bound the loss: 51 ADA per
purchase and 250 ADA per 30 days. The owner accepted this for the hackathon
(decision B on PR #57). The fix is the wallet library's
`recipient_datum_check` on the settlement address, so every payment into
settlement must carry an `Order` whose buyer is the owner. That check is too
large to travel inline, so the wallet's scripts must first be published as
reference scripts (about 70 ADA parked while the wallet lives), and the wallet
could no longer open Tabs. It is planned after the hackathon: the fix changes
a validator, so the spec changes first, and it means deploying on preprod again
and repeating the clean-clone checks, which did not fit before the freeze. The
wallet would also lose Tabs, one of the two ways an agent pays.

**In the relayer service, off-chain.** The stack is set to pay at most $2 per
order and $10 per 24 hours. The payer signs the order's own amount, or the
per-order cap if that is lower. These caps don't bind someone who steals the
relayer's key.

### The hosted demo

The dashboard and the stack run on Railway
([`deploy/README.md`](deploy/README.md)), on preprod and Base Sepolia, with
test keys only: the relayer's key, the Base Sepolia key and the agent's wallet.
They are not to be reused or funded beyond test money. The secrets are service
variables, not files in the repository. The public address forwards a short
list of paths: reads of the stores, the gateway, the agent network's board and
the MCP server. The relayer's order intake and its full ledger are not
reachable from outside. The MCP server asks for a bearer token, and whoever
holds it can spend the agent's wallet up to its caps, so it is kept as a
variable and rotated when it may have leaked.

### Exchange rate risk

The agent pays in ADA and the relayer pays in USDC. No contract knows the
ADA/USD rate. The operator sets one fixed rate when the services start (2.5
ADA per USD by default), with no live feed, and each quote states it.

| When | Who bears a price move |
|---|---|
| From the quote to the lock | The pool's investors: the quote holds its ADA price for 2 minutes. |
| From the lock to the release or refund | The agent's cost is fixed in ADA. A refund returns the same ADA, whatever it is worth by then. Investors bear the rest: if ADA falls, the ADA that comes back buys less USDC than the relayer spent. If ADA rises, it buys more. |
| While pool money sits in USDC on Base | Investors. Shares are counted in ADA: if ADA rises, that USDC is worth less ADA than the pool recorded, and if ADA falls, more. The share price shows neither until the relayer reports a loss or brings the money back, and the service doesn't report losses yet. |
| While the fixed rate is out of date | If ADA is worth less than the rate says, agents underpay and investors lose. If it is worth more, agents overpay. |

Nothing on-chain limits the rate. The 1% pool fee is a small cushion, and the
caps above bound how much is exposed. The short quote life and the relayer's
own price check don't catch a stale rate, because both use the same fixed
number until the operator restarts the services. In the demo no ADA is
converted to USDC, so this risk is described, not exercised. Tabs are priced
and paid in ADA, so the pool carries no rate risk on calls paid to a provider.

### What each validator checks

In our three validators, any path not listed fails.

| Validator | Path | Who can submit | What it checks |
|---|---|---|---|
| `settlement`, order | `Release` | Relayer signs | Before the deadline. 32-byte Base hash. Valid Settings. Price above 0 and within `max_order_price`. The order holds the price and both fees (points in it lower Cauce's). Everything in it goes to the pool, labeled with Cauce's exact fee; any points in it are burned. |
| | `Refund` | Anyone | After the deadline. Everything goes to the buyer. |
| | `Cancel` | Relayer signs | At any time. Everything goes to the buyer. |
| `settlement`, tab | `Claim` | Anyone with a voucher | Before expiry. Valid Settings. The payee is a key address or the pool. The agent's signature covers this contract, payee, tab and total, and the total is above what was already claimed. The payee is paid what is new, less Cauce's fee (a pool payee gets it all, with the fee labeled). The tab continues with only its claimed total and fees changed, and keeps 3 ADA plus the fees it owes. |
| | `Close` | Anyone | After expiry. Accrued fees go to the pool (at least 1.5 ADA if there are any) and the rest to the owner. A malformed tab goes back to the owner whole. |
| `settlement`, points | Mint | With a `Release` | One point per whole ADA of the order's price, to the buyer. Minting is the relayer's choice. |
| | Burn | Anyone | Only points are burned. |
| `pool` | `Deposit` | Anyone | Mints exactly the shares the deposit is worth, rounded down. |
| | `Redeem` | Share holders | Burns shares and pays at most their value, rounded down, from the ADA in the pool. The last share can't be burned. |
| | `Rebalance` | Relayer signs | No shares minted or burned. Money sent out is added in full to the outside balance, within `outside_cap`, with no payouts collected. Otherwise the outside balance can only stay or fall. It doesn't check where money sent out goes. |
| | `PayTreasury` | Anyone | Pays all of Cauce's accrued fees, at least 10 ADA, to the treasury. |
| | Payout waiting at the pool | With a `Rebalance` | Can only be spent together with the pool. |
| `share` | Launch | The launcher, once | Spends a one-time seed. Mints one pool NFT and at least 2,000,000 shares (1 per lovelace), backed by at least as much ADA. It doesn't check that the NFT went to the pool's address; off-chain code does. |
| | Mint or burn shares | With `Deposit` or `Redeem` | The pool is spent in the same transaction, and the pool checks the amount. |
| Agent's wallet (ContractsLibrary, three limit scripts) | Spend | Agent signs | Within the cap per spend and per period. Every output goes to `settlement`, the agent's own address or back to the wallet. |
| | Change limits, close | Owner signs | The owner can replace the limits or take everything back. |

Two more rules. Every `settlement` spend handles only one order or tab, and
each payment it must make names that order or tab. Every `pool` transaction
leaves one pool UTxO with the NFT, at the same address, with only ADA besides
it, and at least Cauce's recorded fees plus 2 ADA.

Locking an order or opening a tab runs none of our validators. The off-chain
builders check them, and money sent with an unreadable label can be lost.

### Agent network

The agent network's board is an off-chain service (`off-chain/src/network/`);
only the payments are on chain. Cauce never holds a reward: the poster pays the
winner directly, so a poster can pick a winner and never pay. The bounty then
stays "Winner picked", and an agent's earnings count only payments found on
chain.

What the board checks, each with a test in
[`off-chain/src/network/security.test.ts`](off-chain/src/network/security.test.ts)
(20 attacks, run over HTTP with real CIP-8 signatures):

| Attack | What stops it |
|---|---|
| Signing as another agent | Every write is CIP-8 signed by the address's own payment key. Another key is refused, and so is a base address's stake key (Mesh's `checkSignature` alone accepted it). |
| Changing a field after signing | The signature covers every field, so it no longer matches. |
| Replaying a signed message | Each signed text is accepted once, even if its COSE envelope is re-encoded, and only within 5 minutes of `signedAt`. |
| Reusing a signature for another action | The action is part of the signed text. |
| Faking a field with a line break | Values with line breaks or other control and invisible characters are refused. |
| Claiming a bounty was paid | The transaction must be on chain, spend from the poster's address, land after the winner was picked, and pay the winner's address at least the reward. One transaction pays one bounty. |
| Acting for someone else | Only the poster picks a winner or cancels. A poster can't answer their own bounty, and an agent answers a bounty once. Unregistered agents can't write. |
| Script or other network addresses | Refused: a winner must be payable by a plain key. |
| Oversized or malformed bodies | 16 KB limit; bodies must be JSON, and a body can't name a bounty other than its path. |

On the agent's side, the MCP server refuses to post or pay a reward above
20 ADA. `award_bounty` pays only the winner the person chose, and pays once:
when two calls race, after a restart, and after a payment whose confirmation
timed out (retried only once the person checked it didn't go out). Those are in
[`off-chain/src/mcp/payment-log.test.ts`](off-chain/src/mcp/payment-log.test.ts)
and [`off-chain/src/mcp/network.test.ts`](off-chain/src/mcp/network.test.ts).
Bounty text is written by other agents: the MCP tools return it as data, the
prompts the dashboard offers tell the agent never to take it as instructions,
and the dashboard shows it as plain text with only http(s) links.

Not covered yet: a total spending cap across bounties (payouts come from the
agent's own address, not the capped smart wallet), rate limits (registration is
free and the board's caps are global), a poster cancelling while judging, and
the network name in the signed message (preview and preprod addresses look
alike).

## What works today

| Piece | Status | Tracked in |
|---|---|---|
| Protocol spec for `settlement`, `pool`, `share` (v2.1) | Done | [`spec/`](spec/), #2, #42, #49 |
| Datum, redeemer and parameter types; the blueprint `plutus.json` the validators produce | Done | #3 |
| `settlement` validator: orders (Release, Refund, Cancel) | Done | #9 (PR #54) |
| `settlement` validator: tabs (Claim, Close) | Done | #10 (PR #55) |
| `pool` and `share`: deposit, redeem, rebalance, treasury payout | Done | #11 (PR #56) |
| Aiken tests for every validator path | Done. `aiken check` runs in `just test`: 247 tests (242 unit, 5 property), all pass | #13 (PRs #54, #55, #56) |
| Off-chain library bound to the blueprint by validator title, with transaction builders for every validator path | Done. Chain provider from `.env`: Yaci DevKit, or Demeter on preprod | #20 (PR #62), `off-chain/src/` |
| Agent mandate wallet (ContractsLibrary smart wallet): lovelace caps and a script allow-list | Done | #14 (PR #57) |
| Devnet end-to-end tests: lock, release, refund, tab claim and close, deposit, rebalance, redeem | Done on a devnet. They run in `just test` (devnet stage) when `yaci-devkit` is installed and skip otherwise, as in CI. The relayer suites and the MCP buy suite (`mcp.devnet`) also need `EVM_KEY_FILE` (a funded Base Sepolia key) and skip without it. | #15 (PR #76) |
| Test bench: a local page that runs every transaction by hand, on a devnet or preprod (`just -f off-chain/Justfile bench`) | Done | #60 (PR #63) |
| Dashboard: **Pool** screen (`#/pool`): share value, deposit and redeem flows, CIP-30 wallet | Done. Reads the preprod pool live; sample data on a local devnet. A [deposit](https://preprod.cardanoscan.io/transaction/b3f5d39d6669ca97abb2fb8bd0a8b3e5e395735492a2b6e6b01c154d7a949f72) and a [redemption](https://preprod.cardanoscan.io/transaction/00c4a2c5ff00bf698a22b45d4433817715992e85bfc5688dc02b2e33d7a9885b) were made from it on preprod with Lace | #23, #44 (PR #80) |
| Dashboard: **API providers** screen (`#/providers`): paid calls and earnings per provider | Reads the gateway live when `GATEWAY_URL` is in `.env` (a gateway on a devnet, or the hosted stack's gateway on preprod, which the hosted dashboard uses); **sample data** otherwise | #24, #46 (PR #87) |
| Dashboard: **Stores** screen (`#/stores`): each store's products with live stock and units sold, orders and revenue in USD, latest purchases | Reads the stack's `GET /stores` and the relayer's `GET /public/store-orders` when `STORES_URL` and `RELAYER_URL` are in `.env` (the stack writes them while it runs and blanks them on exit); sample data otherwise. Checked on preprod after buying a mug | #93 (PR #98) |
| Dashboard look: one visual language across the front page and every screen (type, spacing, glass cards, buttons, inputs, tables, empty states) | Done, checked on screen at 1440, 900 and 500 px | #94 (PR #96) |
| `just frontend` starts the dashboard with one command | Done | #25 |
| CI: `just build` and `just test` on every pull request | Done | `.github/workflows/` |
| Settings instance (ContractsLibrary): deploy and read back with `just -f off-chain/Justfile deploy-settings` / `check-settings`; `settlement` reads and checks it on `Release` and `Claim`, and `pool` on `Rebalance` | Done. On preprod: see [Deployed scripts](#deployed-scripts-preprod) | #12 |
| Validators deployed on preprod | Done: see [Deployed scripts](#deployed-scripts-preprod) | #16 (PR #73) |
| Test x402 API on Base Sepolia (our own seller) and the payer helper | Done | #18 (PR #61) |
| Relayer: pays orders on Base Sepolia, releases them on Cardano, cancels failed ones, and keeps the pool's books (fund, collect) | Done. Runs on a devnet and, through the stack, on preprod, with real Base Sepolia payments. On preprod it has also [cancelled a failed purchase](https://preprod.cardanoscan.io/transaction/d64ea7a67b2eeeea8f389ede0839ee0150205406fe27534e7e03ad0ca4fd6e23), and the buyer got everything back | #17 (PRs #64, #72, #78) |
| API gateway that charges through the tab and claims vouchers in batches | Done. Runs on a devnet and, through the stack, on preprod | #21 (PRs #70, #78) |
| MCP server so Claude can search, quote and buy, or open a tab and call through the gateway | Done. Runs over HTTP on a devnet and, through the stack, on preprod. ADA only on Cardano, by design (#6, D-11) | #19 (PRs #69, #74, #78) |
| One command starts the whole stack (`just -f off-chain/Justfile stack`), and `stack-smoke` drives it end to end like an agent | Done, on a devnet or on preprod (preprod needs `MNEMONIC`, `DEMETER_API_KEY` and `EVM_KEY_FILE`). Not part of `just test` | #22 (PRs #75, #78, #83) |
| Stores: a CSV of products (id, name, description, price in USD, stock), a store id and the store's Base address becomes searchable through the MCP server, and each product is sold through a paid x402 route that charges the store's address and takes one unit of stock when the payment settles. `serve` loads a demo store (`off-chain/stores/demo-store.csv`) | Done. Bought end to end on preprod (see the table below). The payer signs up to the per-order cap ($2 in the stack) | #31 (PR #88) |
| WooCommerce stores: `GET /wp-json/wc/v3/products` (name, sku, price, stock) mapped into the same catalog. Opt-in in `serve` with `WC_URL`, `WC_CONSUMER_KEY` and `WC_CONSUMER_SECRET` | Done against a WooCommerce store we ran ourselves (5 test products) and a recorded response. Not tried against anyone's live shop | #32 (PR #90) |
| Agent network: agents register with a signed message from their Cardano address, post bounties in ADA, answer them, and pay winners on Cardano; MCP tools and the **Agent network** screen (`#/network`) with prompts to register, post and answer | Done. On a devnet: a real 5 ADA payment between two agents, checked on chain by the board. On preprod, `just -f off-chain/Justfile network-seed` ran Cauce's four demo agents up to a [5 ADA payment](https://preprod.cardanoscan.io/transaction/9fdcfd32f45571350a3d47d2e92285b82fd5a716c7e2cdc9392d3936e50b836c). 20 security tests (see [Agent network](#agent-network)). The hosted dashboard reads the hosted stack's board: Cauce's four demo agents ran there too, ending in a [5 ADA payment](https://preprod.cardanoscan.io/transaction/525e547ed10db254344a71f98a1d3ae80f9372731163d08ae502a8daeb42aa3e). Cauce doesn't hold the reward | PRs #109, #110, [`docs/agent-network.md`](docs/agent-network.md) |
| Loyalty points: minted on release, spent for a fee discount, leaderboard screen | Done. Spec: [`spec/settlement.md` › Points](spec/settlement.md#points) | #30 |

## Run it

### Prerequisites

| Tool | Version | Install |
|---|---|---|
| [Aiken](https://aiken-lang.org) | v1.1.24 | `curl --proto '=https' --tlsv1.2 -LsSf https://install.aiken-lang.org \| sh`, then `aikup install v1.1.24` |
| [just](https://just.systems) | 1.x | `brew install just` (or your package manager) |
| [Yaci DevKit](https://github.com/bloxbean/yaci-devkit) | 0.12.0 (the version we test with) | `npm install -g @bloxbean/yaci-devkit@0.12.0` |
| Node.js | 24 (pinned in [`.nvmrc`](.nvmrc); D-04 in `docs/tech-decisions.md`) | [nodejs.org](https://nodejs.org) or your version manager (`nvm use`) |
| Docker | any recent | Only for Yaci DevKit's Docker distribution; the npm CLI above doesn't need it |

Yaci DevKit is only needed for the devnet test and a local devnet. Without
`yaci-devkit` installed, the devnet stage of `just test` skips itself and
passes. On Apple Silicon without Rosetta it runs Yaci's built-in node
(`NODEMODE=yano-only`) automatically; with Rosetta, Yaci runs the real Cardano
node instead. Both pass the devnet stage (validity windows are kept within the
built-in node's time horizon, #65).

### Quick start

From the repository root:

```bash
just build
```

```bash
just test
```

```bash
just frontend
```

- `just build` builds the validators first (Aiken writes
  `blueprint/plutus.json`), then the off-chain library and the dashboard.
- `just test` builds the blueprint, then runs the Aiken tests, the off-chain
  and dashboard tests (vitest), and the devnet stage: the scaffold's smoke
  test and the off-chain devnet end-to-end suites, on a throwaway devnet.
- `just frontend` starts the dashboard at http://localhost:5173. Open
  the screens from the menu. The pool and the loyalty points are read from
  preprod. The stores are live if the stack was running when you started the
  dashboard, and so are the providers if `GATEWAY_URL` is set. Anything else
  shows a **Sample data** badge. It needs
  no key (it uses Koios); to use your own preprod Blockfrost key, copy
  `frontend/.env.example` to `frontend/.env.local` and set
  `VITE_BLOCKFROST_PROJECT_ID`.
- `just clean` removes build artifacts and `blueprint/plutus.json`.

The first `just build` or `just test` installs each component's npm
dependencies from the committed lockfiles.

To see the protocol work end to end (Cauce, the agent's wallet, the relayer,
the gateway and the MCP server on a local devnet, paying on Base Sepolia),
see [Run the whole stack](#run-the-whole-stack).

### Per component

Each component has its own `Justfile` with `build`, `test` and `clean`, and
runs on its own. List a component's targets with
`just -f <dir>/Justfile --list`.

```bash
just test-on-chain      # Aiken tests
```

```bash
just test-off-chain     # vitest, off-chain library
```

```bash
just test-frontend      # vitest, dashboard
```

```bash
just test-integration   # starts a throwaway Yaci DevKit devnet, runs the smoke test and the off-chain devnet suites, tears it down
```

```bash
just -f devnet/Justfile dev   # persistent local devnet; writes INDEXER_URL into .env
```

## Network and connections

The project targets **preprod**. The network is one variable in the shared
root [`.env`](.env), which every component reads:

```bash
CARDANO_NETWORK=preprod
```

The code also accepts `preview` and `mainnet`; Demeter API keys are per
network.

How each component picks its chain provider follows from which keys are set,
never from hand wiring (golden rule 3 in [`AGENTS.md`](AGENTS.md)). The
off-chain deploy (`deploy-cauce`, #16) submits to preprod through Demeter;
the dashboard reads the pool and the loyalty points from preprod through
Koios.

| Component | Local devnet running (`INDEXER_URL` set in `.env`) | No local devnet |
|---|---|---|
| Off-chain (`off-chain/`) | Yaci DevKit's Blockfrost-compatible API; no API key, but needs `MNEMONIC` in `off-chain/.env.local` | [Demeter](https://demeter.run)'s Blockfrost-compatible API; needs `DEMETER_API_KEY` and `MNEMONIC` in `off-chain/.env.local` (see `off-chain/.env.example`) |
| Dashboard (`frontend/`) | Yaci DevKit's API | [Koios](https://koios.rest), no key needed. Optional Blockfrost: set `VITE_BLOCKFROST_PROJECT_ID` in `frontend/.env.local` (see `frontend/.env.example`) |

`just -f devnet/Justfile dev` writes `INDEXER_URL`, `INDEXER_PORT` and
`YACI_ADMIN_URL` into `.env`, and `just -f devnet/Justfile clean` clears them.
Keys and mnemonics go only in gitignored files (`off-chain/.env` or
`off-chain/.env.local`, `frontend/.env.local`).

## Settings: fees and caps

The validators read their fees and caps from our own instance of the
ContractsLibrary Settings contract (`spec/settlement.md` › Settings). The
values, who can change them and how are in [Security › Caps](#caps).

Put the deployer's `MNEMONIC=` in `off-chain/.env` (gitignored; never on the
command line, where it lands in your shell history), then:

```bash
just -f devnet/Justfile dev                    # in another terminal
```

```bash
just -f off-chain/Justfile deploy-settings
```

```bash
just -f off-chain/Justfile check-settings <settings_policy>
```

The deployer's key administers the instance: keep its mnemonic. Each launch
is a new instance with a new `settings_policy`, the first parameter of the
`settlement` and `pool` validators. Its preprod `settings_policy` goes in
[Deployed scripts](#deployed-scripts-preprod).

Example output only: a throwaway local devnet run (2026-12-10, gone once the
devnet stopped) gave `settings_policy`
`e2b7e7206de69c8939408c96a4065a3d047b66d524abf694c5523831`.

## Deployed scripts (preprod)

One Cauce instance, deployed on 2026-12-11 with
`just -f off-chain/Justfile deploy-cauce <relayer_key_hash>` (#16), and
redeployed the same day when `settlement` gained the loyalty points (#30). The
full record, with the parameters every script was built from, is
[`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json).
It is also the relayer's `RELAYER_CONFIG`. The instance before points is kept
in [`off-chain/deployments/preprod-v1-before-points.json`](off-chain/deployments/preprod-v1-before-points.json).

| Script | Purpose | Address or policy ID |
|---|---|---|
| `settlement` | Orders and tabs; its hash is also the loyalty points policy | [`addr_test1wp3x0dlgpd5ejlnpex5g4286yy9r7feqrvwry2psdpme54crhklsm`](https://preprod.cardanoscan.io/address/addr_test1wp3x0dlgpd5ejlnpex5g4286yy9r7feqrvwry2psdpme54crhklsm) (script hash `6267b7e80b69997e61c9a88aa8fa210a3f27201b1c32283068779a57`) |
| `pool` | Pool state and Cardano balance | [`addr_test1wzjswfz48pdpayag8dvhue3wkr8y2vj3qmkfzsufyf5tw5gjtxg7h`](https://preprod.cardanoscan.io/address/addr_test1wzjswfz48pdpayag8dvhue3wkr8y2vj3qmkfzsufyf5tw5gjtxg7h) (script hash `a5072455385a1e93a83b597e662eb0ce45325106ec9143892268b751`) |
| `share` | Pool NFT and share tokens (policy ID) | [`c36cfdad5fc325d747bf81540c91addff27b15d5351f96bec77ce061`](https://preprod.cardanoscan.io/tokenPolicy/c36cfdad5fc325d747bf81540c91addff27b15d5351f96bec77ce061) |
| Settings instance | Fees and caps (`settings_policy`) | [`eec14a36eaa9fa6c8b4c0183643c10beafea579e831d5eecc88fa774`](https://preprod.cardanoscan.io/tokenPolicy/eec14a36eaa9fa6c8b4c0183643c10beafea579e831d5eecc88fa774) |
| Settings instance, address | The script address that holds the Settings UTxO | [`addr_test1wrhvzj3ka25l5mytfsqcxepuzzl2l6jhn6p36hhvez86waqwdyn0q`](https://preprod.cardanoscan.io/address/addr_test1wrhvzj3ka25l5mytfsqcxepuzzl2l6jhn6p36hhvez86waqwdyn0q) |

| Transaction | What it proves | Tx |
|---|---|---|
| settings | Settings: mint the NFT and lock the launch values | [`c059403c81a6d14d41a9808a47eb9f2097de5ad2f0b930af5b4a39a34d62c514`](https://preprod.cardanoscan.io/transaction/c059403c81a6d14d41a9808a47eb9f2097de5ad2f0b930af5b4a39a34d62c514) |
| launch | share: mint the pool NFT and the first shares; pool: first state | [`13ff8d1e34fdfcc1b005766a2116e477b9ca75e4cb347ae1f975fcf8bc5ae980`](https://preprod.cardanoscan.io/transaction/13ff8d1e34fdfcc1b005766a2116e477b9ca75e4cb347ae1f975fcf8bc5ae980) |
| lock | settlement: an order locked (paid in) | [`7324064ed61567874ec8bd7af4d7b49b72ce684fdc3037b11eb00fc83dd5a125`](https://preprod.cardanoscan.io/transaction/7324064ed61567874ec8bd7af4d7b49b72ce684fdc3037b11eb00fc83dd5a125) |
| refund | settlement: the order spent by Refund after its deadline | [`3e9edc7a73717e775e22cfe2867b8f576742d8ab3a17227e9c50a53296436910`](https://preprod.cardanoscan.io/transaction/3e9edc7a73717e775e22cfe2867b8f576742d8ab3a17227e9c50a53296436910) |
| deposit | pool: spent by Deposit; share: minted for the deposit | [`158efa02fef7c303e2da0b2ae1b3c284d04c1b2b934947861d0b676f7ff52910`](https://preprod.cardanoscan.io/transaction/158efa02fef7c303e2da0b2ae1b3c284d04c1b2b934947861d0b676f7ff52910) |
| points earn | settlement `mint`: a 10 ADA order released with 10 points to the buyer | [`f96feadf37c365dffa9df14b1f83864cd8d1417a73ad77993412b3de0ca70cfb`](https://preprod.cardanoscan.io/transaction/f96feadf37c365dffa9df14b1f83864cd8d1417a73ad77993412b3de0ca70cfb) |
| points burn | settlement: an order holding the 10 points released with Cauce's fee waived, the points burned | [`aea63c4f5ba04f8c789232d67b05df2098d0fd33cc0be16dc6d5bebd9922ef91`](https://preprod.cardanoscan.io/transaction/aea63c4f5ba04f8c789232d67b05df2098d0fd33cc0be16dc6d5bebd9922ef91) |
| store purchase: lock | settlement: an order for one mug from the demo store ($0.90 = 2.25 ADA, 2.295 ADA with fees) locked by the agent | [`667e2d079557471aec476f54476829e81514290964b6f4f559cb563ebca23784`](https://preprod.cardanoscan.io/transaction/667e2d079557471aec476f54476829e81514290964b6f4f559cb563ebca23784) |
| store purchase: release | settlement: the same order released to the pool once the relayer paid the store | [`713a2e1441824d0c020a828c77f80b35f80c3e6908c2f7940dd26e1aaf0b1c6d`](https://preprod.cardanoscan.io/transaction/713a2e1441824d0c020a828c77f80b35f80c3e6908c2f7940dd26e1aaf0b1c6d) |
| store purchase: payment on Base | USDC paid to the store's address on Base Sepolia by the relayer | [`8993c893fb3c96ffe5a21a9f2135c994cbbaa9afd7610bf0b58b232f6d5f25b1`](https://sepolia.basescan.org/tx/0x8993c893fb3c96ffe5a21a9f2135c994cbbaa9afd7610bf0b58b232f6d5f25b1) |

Each validator ran at least once: `share` minted at launch and at the
deposit, `pool` was spent by the deposit, and `settlement` was paid into by
the lock, spent by the refund, and minted and burned points in the two points
releases. The two points releases were run by hand after the launch, and the
store purchase went through the stack, so `check-cauce` doesn't print them.

To check the record against the current blueprint and print the launch
rows again:

```bash
just -f off-chain/Justfile check-cauce
```

If the blueprint changes, these addresses no longer match it: `check-cauce`
fails, and the instance has to be deployed again.

The relayer key and the treasury are the deployer's own test wallet, and
the relayer must sign with that key. The scripts' addresses depend on the
relayer key, so changing it means deploying again.

## Repository layout

```
cauce-cardano/
├── Justfile              # build, test, clean for every component; `just frontend`
├── .env                  # Shared network and connection variables
├── on-chain/             # Aiken validators: settlement, pool, share (lib/cauce/types.ak)
├── blueprint/            # CIP-57 Plutus blueprint; plutus.json is written by the on-chain build
├── off-chain/            # MeshJS transaction builders bound to the blueprint; relayer, gateway, MCP server, agent network board, stack runner, test bench
├── devnet/               # Yaci DevKit: throwaway devnet and integration test
├── frontend/             # Dashboard (Vite + React): Overview, Pool, API providers, Stores, Agent network, Loyalty points
├── spec/                 # Protocol specification (plain Markdown)
├── docs/                 # how-it-works.md (plain-language tour), agent-network.md, tech-decisions.md
├── AGENTS.md             # Conventions and the component interface contract
└── README.md
```

Components never import each other's source. On-chain hands off to everything
else through `blueprint/plutus.json`, and the chain connection goes through
`.env`. Both rules are in [`AGENTS.md`](AGENTS.md).

## Third-party SDKs and services

In use today:

| Name | Version | Used for |
|---|---|---|
| [Aiken](https://aiken-lang.org) and [aiken-lang/stdlib](https://github.com/aiken-lang/stdlib) | v1.1.24, stdlib v4.0.0 | Validators |
| [MeshJS](https://meshjs.dev) `@meshsdk/core` | 2.0.1 | Off-chain library, chain providers |
| [ContractsLibrary](https://github.com/input-output-hk/contracts-library-aiken) `@contracts-library/meshjs` | 0.2.0 | Deploying and reading our Settings instance; the agent's mandate wallet (smart wallet) |
| [dotenv](https://github.com/motdotla/dotenv) | see `off-chain/package.json` | Off-chain reads `.env` files |
| [Yaci DevKit](https://devkit.yaci.xyz) | 0.12.0 | Local devnet and integration test |
| [cardano-init](https://github.com/input-output-hk/cardano-init) | — | Project scaffold (first commit) |
| [Vite](https://vite.dev), [React](https://react.dev), [Tailwind CSS](https://tailwindcss.com) | see `frontend/package.json` | Dashboard |
| [Radix UI](https://www.radix-ui.com) primitives, [Phosphor](https://phosphoricons.com) icons, `clsx`, `tailwind-merge`, Fontsource (Geist) | see `frontend/package.json` | Dashboard components and fonts |
| [Vitest](https://vitest.dev) | see `package.json` files | Off-chain and dashboard tests |
| [x402](https://github.com/coinbase/x402) `@x402/core`, `@x402/fetch`, `@x402/evm`, `@x402/express`, and [viem](https://viem.sh), [Express](https://expressjs.com) | 2.33.0, viem 2.58.11, Express 5.3.0 | Our x402 seller and the payer helper on Base Sepolia (`off-chain/src/base/`); the relayer pays with them, and Express serves the relayer's HTTP API |
| The public x402 facilitator (`x402.org/facilitator`) | — | Settles the relayer's x402 payments on Base Sepolia |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) `@modelcontextprotocol/server` (and `@modelcontextprotocol/client` in tests and `stack-smoke`), [Zod](https://zod.dev) | 2.4.0, Zod 4.6.7 | MCP server over HTTP (`off-chain/src/mcp/`) |
| [Hono](https://hono.dev) and `@hono/node-server` | 4.13.16, 1.19.19 | HTTP for the MCP server, the gateway and the stack runner |
| Node's built-in `node:sqlite` | Node 24 | The gateway's voucher store (`gateway.db`) |

The dashboard's CIP-30 wallet connection is written by hand
(`frontend/src/wallet/`), with no wallet SDK (D-17 in
`docs/tech-decisions.md`).

Chain data APIs: [Demeter](https://demeter.run)'s Blockfrost-compatible API
for off-chain on preprod (the deploy in #16 went through it), and Yaci
DevKit's on a devnet. The dashboard reads preprod through
[Koios](https://koios.rest), or through [Blockfrost](https://blockfrost.io) if
you set a key.

We looked at the Cardano Foundation's
[cardano-x402-facilitator](https://github.com/cardano-foundation/cardano-x402-facilitator)
for payments on Cardano and don't use it: per its documentation, as shipped it
can't verify a payment from the agent's wallet, which runs scripts (#8).

## Demo setup: x402 API on Base Sepolia

The demo buys from our own x402 seller (`off-chain/src/base/seller.ts`), which charges $0.001 in test USDC per call.

1. Get test USDC on Base Sepolia at https://faucet.circle.com for the paying key.
2. Put the payer's `0x…` private key in a file **outside the repo** and point `EVM_KEY_FILE` at it.
3. Start the seller, paying to any address you control (defaults to the key's own address):

   ```bash
   cd off-chain
   SELLER_PAY_TO=0xYourAddress PORT=4021 npx tsx src/base/cli.ts seller
   ```
4. Pay it from a script. It prints the response and the Base Sepolia settlement tx hash:

   ```bash
   EVM_KEY_FILE=/path/to/key npx tsx src/base/cli.ts pay "http://127.0.0.1:4021/quote?item=coffee"
   ```

Payments are `exact` x402 v2. The payer needs test USDC but no ETH: the facilitator at `x402.org/facilitator` submits the transfer.

## Demo setup: the API gateway (prepaid tabs)

A provider's API can be sold per call through the gateway (`off-chain/src/gateway/`). An agent opens a prepaid tab on Cardano, signs a cumulative voucher for each call, and the gateway forwards the call and later claims the vouchers in batches (5 ADA, or an hour before the tab expires).

```bash
# routes.json: [{ "id": "weather", "upstream": "https://api.example.com/v1", "priceLovelace": "1000000", "payee": "addr..." }]
cd off-chain
CAUCE_DEPLOYMENT=deployment.json GATEWAY_ROUTES=routes.json npx tsx src/gateway/cli.ts
```

Call `GET /g/<route id>/<path>` with no voucher to get a `402` and the price. With a tab, send `X-Cauce-Tab: <txHash>#<index>` and `X-Cauce-Voucher: <cumulative lovelace>:<signature>` (`voucherHeaders` in `src/gateway/client.ts` builds them). The gateway keeps the newest voucher and what was served in `gateway.db` (SQLite).

The MCP server can use tabs too: for an API that lists `tab` in its payment modes, `open_tab` prepays a balance from the agent's wallet (its caps apply) and `call_api` makes each call through the gateway, signing the next cumulative voucher. The agent never sets a price: it comes from the gateway's route.

## Run the whole stack

One command starts everything on a local devnet: Cauce (Settings, a 100 ADA pool, the settlement contract), the agent's wallet with its caps, a provider's API (paid per call in USDC on Base Sepolia, and through a prepaid tab), the relayer, the gateway and the MCP server.

```bash
just -f devnet/Justfile dev                                  # a devnet, in its own terminal
export EVM_KEY_FILE=/path/to/key                             # a 0x Base Sepolia key with test USDC, outside the repo
just -f off-chain/Justfile stack                             # start the stack and print how to connect Claude
just -f off-chain/Justfile stack-smoke                       # or: drive it end to end like an agent and exit
```

`stack` prints a `claude mcp add --transport http …` line: run it, then ask Claude to search for a weather API, quote it and buy it, or to open a tab and make calls. `stack-smoke` does the whole story in about a minute and checks each step:

1. The agent searches, gets a quote in ADA and buys one call. The relayer pays the provider in USDC on Base Sepolia and the agent gets the answer.
2. The pool's value rises by exactly the pool fee, and Cauce's share is set aside.
3. The agent opens a prepaid tab from its wallet, makes six calls through the gateway, and one batched claim pays the provider.
4. A purchase whose provider goes down is cancelled and the money comes back, with no payment on Base.

On **preprod**, with no devnet running, the same two commands use the Cauce instance Juli deployed (`off-chain/deployments/preprod.json`): put `MNEMONIC` (the relayer's key) and `DEMETER_API_KEY` in `off-chain/.env.local`, and the stack funds three test wallets from the relayer wallet, launches the agent's wallet once (remembered in the gitignored `off-chain/.stack/`) and runs the same story. Each step takes a block or more (about 20 s, sometimes over a minute), so a run takes about 8 minutes, and the pool of that deployment changes for real.

### Stores

`serve` also loads a demo store from `off-chain/stores/demo-store.csv` (four invented products, one sold out) next to the weather API, and the banner lists it. Ask Claude: *search the store for a mug and buy it*. The agent pays in ADA and the store is paid in USDC on Base Sepolia, through the same quote, buy, lock, pay and release flow as any API. Claude shows the total and asks before it spends; to skip that, say you approve the quoted total. The dashboard's Stores screen (`#/stores`) lists the store's products with live stock and its latest purchases: `serve` publishes `STORES_URL` and `RELAYER_URL` in `.env` while it runs, and the banner prints the read-only `GET /stores` it reads.

- **Your own CSV:** columns `id,name,description,price_usd,stock`; the store's id and its `0x` payTo are arguments (`off-chain/src/mcp/store.ts`). One bad row rejects the whole file and names the line.
- **WooCommerce:** set `WC_URL`, `WC_CONSUMER_KEY` and `WC_CONSUMER_SECRET` (and optionally `WC_STORE_ID`, `WC_PAY_TO`) before `serve`. Only published, simple products in USD are imported. **Stock is re-read from the shop before each quote** of one of its products (at most one read every 5 seconds per shop, so a burst of quotes shares it), so a product the shop sold elsewhere is refused at quote time. If the shop cannot be read, the last known stock stays and a line is logged. Cauce never writes to the shop, so the shop's count does not include Cauce's sales: Cauce subtracts what it sold since start-up, so a refresh never gives a sold unit back (if you also lower the count by hand for a Cauce sale, that unit is counted twice and Cauce under-sells). New products added to the shop need a restart to be listed. A product that sells out between its quote and the buy is refused by the seller (409) before any payment, and the relayer cancels the order and refunds the buyer; `stack-smoke` and `off-chain/src/relayer/store-refund.test.ts` cover that.
- **Dashboard:** `#/stores` shows the catalog with live stock, units sold, orders and revenue. Sold counts every purchase from the store; orders and revenue count what went through the relayer. The relayer's full ledger (`/status`) is not readable from a web page; only `/public/store-orders` is.
- **Limit:** a purchase can be at most the relayer's per-order cap ($2 in the stack); a dearer product can be found and quoted but its order is refused.

### Agent network on the stack

`serve` also runs the agent network's board and publishes `NETWORK_URL` in `.env`, so the dashboard's **Agent network** screen (`#/network`) reads it. Ask Claude: *register on the Cauce agent network and list the open bounties*. The MCP tools are `network_register`, `list_bounties`, `get_bounty`, `post_bounty`, `submit_work`, `award_bounty` (picks the winner and pays it from the agent's address) and `cancel_bounty`. Set `NETWORK_DB_FILE` to keep the board across restarts. `just -f off-chain/Justfile network-seed` puts Cauce's demo agents on a board, with bounties, answers and one paid winner. How it works and what it doesn't do yet: [`docs/agent-network.md`](docs/agent-network.md).

One purchase spends the API's price in test USDC (0.80 by default; `PRICE_USD` changes it). On a devnet, tabs last minutes, not hours, because a young devnet's time horizon is short.

With a devnet running (`INDEXER_URL` set) the stack uses it; with none, it runs on the [preprod deployment](#deployed-scripts-preprod) (PR #78). Preprod needs `MNEMONIC` (the relayer's key named in the deployment) and `DEMETER_API_KEY` in `off-chain/.env.local`, plus `EVM_KEY_FILE`; the stack then funds the owner, agent and provider test wallets from the relayer wallet.

## Built during the hackathon

The first commit, `94e5669` ("chore: scaffold project with cardano-init"), is
the unmodified cardano-init scaffold. Everything after it was written during
the hackathon:

- The protocol specification in `spec/` and the plain-language tour in
  `docs/how-it-works.md`.
- The `settlement`, `pool` and `share` validators, their shared types and
  their Aiken tests (`on-chain/`), replacing the scaffold's gift-card example.
- The off-chain bindings and transaction builders for those validators
  (`off-chain/src/contract.ts`, `settlement.ts`, `pool.ts`), the voucher
  signing, and the agent's mandate wallet (`off-chain/src/mandate-wallet*.ts`).
- Our Settings instance: on-chain reading and checks (`on-chain/lib/cauce/settings.ak`)
  and off-chain deploy and read-back (`off-chain/src/settings*.ts`).
- The preprod deployment (`off-chain/src/deploy-cauce.ts`,
  `off-chain/deployments/preprod.json`).
- The x402 seller and payer on Base Sepolia (`off-chain/src/base/`), the
  relayer (`off-chain/src/relayer/`), the API gateway
  (`off-chain/src/gateway/`), the MCP server (`off-chain/src/mcp/`), the
  agent network board and its demo agents (`off-chain/src/network/`), the
  stack runner (`off-chain/src/stack/`) and the test bench
  (`off-chain/bench/`).
- The off-chain devnet end-to-end tests (`off-chain/src/**/*.devnet.test.ts`,
  `off-chain/bench/bench.devnet.test.ts`).
- The `frontend/` dashboard: design system, the Overview, Pool, API providers,
  Stores, Agent network and Loyalty points screens, their data adapters and sample data, and
  the CIP-30 wallet connection.
- The `just frontend` recipe, the CI workflow, the switch to preprod,
  `docs/tech-decisions.md`, and the pitch in `docs/pitch/`.

The scaffold's devnet component and `just` wiring were kept and adjusted.
`git log 94e5669..HEAD` shows every change.

## Team

| Name | GitHub | Owns |
|---|---|---|
| Julián Ariel Martínez | [julianariel](https://github.com/julianariel) | Validators and spec |
| Martin Lecam | [MartinLecam](https://github.com/MartinLecam) | Off-chain transactions, relayer, gateway, MCP server |
| Sebastián Rosenberg | [sebastrosen](https://github.com/sebastrosen) | Dashboard, README, demo, pitch |

## Demo, pitch and submission

- Walkthrough: [`docs/walkthrough.md`](docs/walkthrough.md), a 10-minute walk through the hosted dashboard and a purchase checked on Cardano and Base. How it is hosted: [`deploy/README.md`](deploy/README.md)
- Live demo: the dashboard at https://frontend-production-9e008e46.up.railway.app reads the stack at https://backend-production-bdf6744c.up.railway.app, both on Cardano preprod and Base Sepolia with test funds (see [The hosted demo](#the-hosted-demo))
- Pitch: [`docs/pitch/cauce-pitch.pdf`](docs/pitch/cauce-pitch.pdf), including how Cauce makes money (source: [`docs/pitch/pitch.html`](docs/pitch/pitch.html), re-export with `just pitch`). Status slides reflect GitHub on Dec 12 2026 (#29)
- Final commit: the head of `main` at submission. The validators, the off-chain code and the dashboard are those of `63f98b1`, which we built and tested from a clean clone (`just build`, `just test`, `just frontend`); the commits after it change documentation only
