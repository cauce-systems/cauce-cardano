# Hosting on Railway

Two services in one Railway project (`cauce-cardano`). Each deploys from the repository root with its own
Dockerfile, selected by the service variable `RAILWAY_DOCKERFILE_PATH`.

| Service | Dockerfile | What it runs |
|---|---|---|
| `backend` | `deploy/backend.Dockerfile` | `off-chain/src/stack/cli.ts serve` on preprod: relayer, x402 store, gateway and MCP server, behind one public door (`off-chain/src/stack/public-proxy.ts`) |
| `frontend` | `deploy/frontend.Dockerfile` | The dashboard, built with the backend's addresses and served by Caddy (`deploy/Caddyfile`), which also relays Koios |

Both images build the blueprint with Aiken first: `blueprint/plutus.json` is a build artifact (AGENTS.md, golden rule 1).

## The public door

The stack listens on five ports; a Railway service gets one. With `PUBLIC_PORT` set, the stack opens that port and
forwards only these paths, with CORS open:

| Path | Goes to | Method |
|---|---|---|
| `/health` | the door itself | GET |
| `/stores` | the store's catalog with live stock | GET |
| `/relayer/public/store-orders` | the relayer's narrowed list of orders | GET |
| `/gateway/…` | the API gateway | any |
| `/network/…` | the agent network's board: reads are open, writes must be signed by the agent's address key | any |
| `/mcp` | the MCP server (bearer token required) | any |

The relayer's intake and `/status`, and the seller's paid routes, are not reachable from outside.

## Variables

`backend` (secrets are set with `railway variable set NAME --stdin`, never on the command line):

| Variable | Meaning |
|---|---|
| `CARDANO_NETWORK` | `preprod` |
| `MNEMONIC` | The relayer's key (the one `deployments/preprod.json` names). Secret |
| `DEMETER_API_KEY` | Chain access through Demeter. Secret |
| `EVM_PRIVATE_KEY` | A `0x` Base Sepolia key with test USDC; the entrypoint writes it to a file for `EVM_KEY_FILE`. Secret |
| `MCP_TOKEN` | The MCP server's bearer token, at least 16 characters. Secret |
| `PORT`, `PUBLIC_PORT` | `8080`: the port the public domain targets |
| `DATA_DIR` | `/data`, the mounted volume: the test wallets, the agent's wallet, the ledger, the stock and the agent network survive restarts |
| `NETWORK_DB_FILE`, `GATEWAY_DB_FILE` | `/data/stack/network.db`, `/data/stack/gateway.db`: the agent network's board and the gateway's tabs and paid calls, kept on the volume. Without them they live in memory and a restart empties them |
| `STACK_STATE_GZ_B64`, `STACK_LEDGER_GZ_B64` | Optional. Seeds an empty volume from `.stack/preprod.json` and `ledger-preprod.json` (gzip, then base64). Secret |
| `RAILWAY_DOCKERFILE_PATH` | `deploy/backend.Dockerfile` |

`frontend`: `CARDANO_NETWORK=preprod`, `STORES_URL=<backend>`, `RELAYER_URL=<backend>/relayer`,
`GATEWAY_URL=<backend>/gateway`, `NETWORK_URL=<backend>/network`, `PORT=8080`, `RAILWAY_DOCKERFILE_PATH=deploy/frontend.Dockerfile`. The dashboard reads
them at build time, so a change needs a new deploy.

## Deploying

```bash
railway link -p <project> -e production -s backend
railway up --service backend --detach
railway up --service frontend --detach
```

Then check the whole path with `MCP_TOKEN=… npx tsx src/stack/hosted-e2e.ts <backend-url> mug` from `off-chain/`.

Notes: the agent's wallet is launched once and remembered on the volume; when Cauce is deployed again, the stack
notices the saved wallet pays an older settlement script and launches a new one. The stack prints the MCP token in its
start-up banner unless `PUBLIC_PORT` is set, which hides it: the token is the `MCP_TOKEN` variable. A wallet that is
launched again leaves the old one on chain with what it still holds (test money): its owner can reclaim it.
