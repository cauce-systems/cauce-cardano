# Tech decisions

The stack for everything the cardano-init scaffold doesn't already decide. Each
row is **Proposed** until the team agrees, and **Decided** after. A spike issue
can flip a row: it then links to the issue that settled it.

The scaffold already fixes Aiken (on-chain), MeshJS 2 (off-chain), Yaci DevKit
(devnet), `just`, and the `blueprint/` and `.env` contract between components.
See `AGENTS.md`.

## Components

| ID | Decision | Choice | Status |
|---|---|---|---|
| D-01 | Where the new code lives | Two new standalone components, each with its own `Justfile` (`build`, `test`, `clean`): **`services/`** (relayer, API gateway, MCP server: one Node package, three entry points) and **`frontend/`** (dashboard) | Proposed |
| D-02 | How services reach chain logic | `services/` and `frontend/` depend on the `off-chain/` library (it's already packaged for import) and never read `on-chain/` directly | Proposed |
| D-03 | `just frontend` | One top-level recipe that delegates to `just -f frontend/Justfile dev`. The rules require it. It runs a single component, so it doesn't aggregate `dev` | Proposed |

## Runtime and tooling

| ID | Decision | Choice | Status |
|---|---|---|---|
| D-04 | Language and tests | TypeScript on Node 24 everywhere off-chain. vitest, which `off-chain/` already uses | Decided |
| D-05 | Cardano provider | Blockfrost on preprod, as the external provider the rules require. Yaci DevKit locally through the `.env` seam | Proposed |
| D-06 | Service state | Derived from the chain where possible. The gateway's latest voucher per tab goes in a local SQLite file | Proposed |
| D-07 | Secrets | One gitignored `.env` per component that needs keys (`off-chain/.env` already exists), each with a committed `.env.example` | Proposed |

## Payments and protocols

| ID | Decision | Choice | Status |
|---|---|---|---|
| D-08 | Paying on Base | `@x402/fetch` plus `@x402/evm` (exact scheme) with a `viem` account, on Base Sepolia (`eip155:84532`), using test USDC | Proposed. Confirm in K-01 (#5) |
| D-09 | Demo x402 API on Base | Our own server with `@x402/express` and the public x402.org facilitator, so the demo doesn't depend on someone else's endpoint | Proposed. Confirm in K-01 (#5) |
| D-10 | x402 on Cardano | The Cardano Foundation's facilitator (`cardano-foundation/cardano-x402-facilitator`), if it can pay a script with an inline datum. If not, our server builds the transaction and the agent signs it | Open. K-04 (#8) |
| D-11 | Stablecoin | None on Cardano: everything on Cardano is ADA. USDCx exists on preprod, but the smart wallet can only cap lovelace | Decided in K-02 (#6) |
| D-12 | Tab voucher | ed25519 signature with the agent's key over a domain prefix plus the CBOR of `(settlement script hash, payee, tab output reference, cumulative amount)`, checked in Aiken with `verify_ed25519_signature`. Byte layout defined in `spec/settlement.md` | Decided in #42 (validated in #10) |
| D-13 | Relayer report | The relayer signs the release transaction (required signer). The Base tx hash rides in the redeemer for audit. The spec states this is trusted, and an oracle or light client is future work | Decided in #42 |
| D-14 | Quote price | ADA/USD comes from a public price API at quote time, off-chain. The contract enforces the locked amount, and the mandate's caps bound the risk | Proposed |
| D-15 | Mandate wallet | ContractsLibrary smart wallet with a lovelace cap and a script allow-list. Works on devnet (#7); the payout into settlement needs a custom inline datum | Decided in K-03 (#7) |

## Agent and frontend

| ID | Decision | Choice | Status |
|---|---|---|---|
| D-16 | MCP server | `@modelcontextprotocol/sdk` (TypeScript), stdio transport for Claude Desktop and Claude Code in the demo | Proposed |
| D-17 | Dashboard | Vite and React. The CIP-30 wallet connection is written by hand (`frontend/src/wallet/cip30.ts`), with no wallet SDK: `@meshsdk/react` is still a beta, and the chain adapter can build transactions with `@meshsdk/core` through the `off-chain/` library (D-02) | Decided in #23 (PR #43) |

## Skills these decisions call for

| Area | Skill | Source |
|---|---|---|
| Validators, transactions, devnet | `write-validator`, `review-contract`, `build-transaction`, `debug-transaction`, `setup-devnet` | `cardano-dev-skills` plugin (enabled in `.claude/settings.json`) |
| MCP server (D-16) | `mcp-builder` | Anthropic's skill, already available in Claude Code |
| Dashboard (D-17) | `frontend-design` | Already available in Claude Code |
| Paying and charging on Base (D-08, D-09) | `x402-base`: package names, network IDs, faucet, facilitator, and the gotchas K-01 finds | **To write after K-01.** Our own skill, short |
| Voucher format (D-12) | None. It belongs in `spec/settlement.md`, so on-chain and off-chain read the same definition | — |
