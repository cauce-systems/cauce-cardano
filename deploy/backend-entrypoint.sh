#!/bin/sh
# Prepares what the stack reads from files, from the service's variables, then runs it.
set -eu

# The state that survives a restart (the test wallets, the agent's wallet, the relayer's ledger) lives on
# the volume (DATA_DIR). The first time, it is seeded from STACK_STATE_GZ_B64 / STACK_LEDGER_GZ_B64
# (gzip + base64 of .stack/preprod.json and .stack/ledger-preprod.json), when set; after that the volume wins.
DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/stack"
chmod 700 "$DATA_DIR/stack"
if [ ! -f "$DATA_DIR/stack/preprod.json" ] && [ -n "${STACK_STATE_GZ_B64:-}" ]; then
  printf '%s' "$STACK_STATE_GZ_B64" | base64 -d | gunzip > "$DATA_DIR/stack/preprod.json"
  chmod 600 "$DATA_DIR/stack/preprod.json"
fi
if [ ! -f "$DATA_DIR/stack/ledger-preprod.json" ] && [ -n "${STACK_LEDGER_GZ_B64:-}" ]; then
  printf '%s' "$STACK_LEDGER_GZ_B64" | base64 -d | gunzip > "$DATA_DIR/stack/ledger-preprod.json"
fi
rm -rf .stack
ln -s "$DATA_DIR/stack" .stack

# The Base Sepolia key the relayer pays the provider with: a file (EVM_KEY_FILE), written from EVM_PRIVATE_KEY.
if [ -n "${EVM_PRIVATE_KEY:-}" ]; then
  umask 077
  printf '%s' "$EVM_PRIVATE_KEY" > /tmp/evm.key
  export EVM_KEY_FILE=/tmp/evm.key
  unset EVM_PRIVATE_KEY
fi
export STORE_STOCK_FILE="${STORE_STOCK_FILE:-$DATA_DIR/stack/stock.json}"

exec npx tsx src/stack/cli.ts serve
